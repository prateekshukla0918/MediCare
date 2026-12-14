const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const supertest = require('supertest');
const clinicalFixture = require('./fixtures/clinical-eval-v1.json');
const { cases: evaluationCases } = require('./fixtures/clinical-eval-v2.json');
const { score } = require('./clinical-scoring.cjs');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { randomBytes, randomUUID } = require('node:crypto');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcryptjs');
const { io } = require('../../client/node_modules/socket.io-client');

async function withApi(env, run) {
  const child = spawn(process.execPath, ['dist/index.js'], {
    env: { ...process.env, ...env, PORT: '0', HOST: 'localhost' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exit = once(child, 'exit');
  try {
    const port = await Promise.race([
      new Promise((resolve) => {
        let output = '';
        child.stdout.on('data', (chunk) => {
          output = (output + chunk).slice(-4096);
          const match = output.match(/listening on port (\d+)/);
          if (match) resolve(Number(match[1]));
        });
      }),
      exit.then(() => { throw new Error('API exited before listening'); }),
    ]);
    const base = `http://localhost:${port}`;
    await run(async (path, body, token, origin, method, extraHeaders) => {
      const headers = { ...extraHeaders };
      if (body) headers['Content-Type'] = 'application/json';
      if (token) headers.Authorization = `Bearer ${token}`;
      if (origin) headers.Origin = origin;
      return fetch(`${base}/api${path}`, {
        method: method ?? (body ? 'POST' : 'GET'),
        headers,
        body: body && JSON.stringify(body),
      });
    }, base);
  } finally {
    child.kill();
    await exit;
  }
}

function assertPrivateFieldsAbsent(value) {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    assert.ok(!['passwordHash', 'password', 'email', 'phone', 'address', 'emergencyContact'].includes(key), key);
    assertPrivateFieldsAbsent(child);
  }
}

const live = process.env.TEST_LIVE_AI === 'true';
const caseId = process.env.TEST_CLINICAL_CASE;
const evaluatedCase = evaluationCases.find(({ id }) => id === caseId);
if (caseId) assert.ok(live && evaluatedCase, 'Choose a known case and enable live models');

test('auth rollout and clinical response contracts on isolated SQLite', { timeout: live ? 150000 : 20000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mediconnect-auth-'));
  const env = {
    DATABASE_URL: `file:${join(dir, 'test.db')}`,
    JWT_SECRET: randomBytes(32).toString('hex'),
    DOCUMENT_BUCKET: '',
    CLAMAV_HOST: '',
    PRIVATE_DOCUMENT_DIR: join(dir, 'documents'),
    TRANSCRIPTION_PROVIDER: live ? 'whisper' : 'synthetic',
    SOAP_PROVIDER: live ? 'openai-compatible' : 'synthetic',
    ...(live ? {
      TRANSCRIPTION_ENDPOINT: process.env.TEST_WHISPER_ENDPOINT,
      SOAP_ENDPOINT: process.env.TEST_SOAP_ENDPOINT,
      SOAP_MODEL: process.env.TEST_SOAP_MODEL ?? 'mediconnect-soap',
    } : {}),
    ENABLE_LOCAL_DEMO: 'true',
  };
  if (live) {
    for (const endpoint of [env.TRANSCRIPTION_ENDPOINT, env.SOAP_ENDPOINT]) {
      assert.match(endpoint ?? '', /^http:\/\/127\.0\.0\.1:\d+\//, 'Use private local model endpoints');
    }
  }
  const audioFixture = live ? readFileSync(process.env.TEST_AUDIO_WEBM) : Buffer.from('1a45dfa30000', 'hex');
  const db = new PrismaClient({ datasourceUrl: env.DATABASE_URL });
  try {
    const ddl = execFileSync(process.execPath, [
      'node_modules/prisma/build/index.js', 'migrate', 'diff', '--from-empty',
      '--to-schema-datamodel', 'prisma/schema.prisma', '--script',
    ], { env: { ...process.env, ...env }, encoding: 'utf8' });
    const fixture = new DatabaseSync(join(dir, 'test.db'));
    try {
      fixture.exec(ddl);
    } finally {
      fixture.close();
    }
    const password = randomBytes(16).toString('hex');
    const passwordHash = await bcrypt.hash(password, 4);
    const doctor = await db.doctorProfile.create({ data: {
      specialization: 'Test specialty', qualifications: 'Test credential', regNumber: 'TEST', bio: 'Fixture',
      verificationStatus: 'VERIFIED',
      user: { create: { email: 'doctor@example.test', name: 'Fixture Doctor', role: 'DOCTOR', passwordHash } },
    } });
    const patient = await db.patientProfile.create({ data: {
      user: { create: { email: 'patient@mediconnect.com', name: 'Fixture Patient', role: 'PATIENT', passwordHash } },
    } });
    await db.doctorAvailability.createMany({ data: Array.from({ length: 7 }, (_, dayOfWeek) => ({
      dayOfWeek, doctorId: doctor.id, startTime: '09:00', endTime: '12:00', slotDuration: 30, bufferTime: 10,
    })) });
    const appointment = await db.appointment.create({ data: {
      referenceId: 'TEST', doctorId: doctor.id, patientId: patient.id,
      dateTime: new Date(Date.now() + 3600000), endTime: new Date(Date.now() + 5400000),
    } });

    await db.user.create({ data: {
      email: 'admin@example.test', name: 'Fixture Admin', role: 'ADMIN', passwordHash,
    } });
    const unverified = await db.doctorProfile.create({ data: {
      specialization: 'Test', qualifications: 'Test', regNumber: 'PENDING-TEST', bio: 'Fixture',
      user: { create: { email: 'pending@example.test', name: 'Fixture Pending', role: 'DOCTOR', passwordHash } },
    } });
    await db.appointment.create({ data: {
      referenceId: 'PENDING-TEST', doctorId: unverified.id, patientId: patient.id,
      dateTime: appointment.dateTime, endTime: appointment.endTime,
    } });
    for (const doctorAccess of [true, false]) {
      await db.medicalRecord.create({ data: {
        patientId: patient.id, doctorAccess, title: 'Fixture', category: 'OTHER',
        fileUrl: 'fixture', fileName: 'fixture.pdf', fileSize: '0', uploadedBy: 'Fixture',
      } });
    }

    await withApi({ ...env, NODE_ENV: 'production' }, async (api) => {
      assert.equal((await api('/auth/switch-demo', { role: 'ADMIN' })).status, 404);
      const login = await api('/auth/login', { email: 'doctor@example.test', password });
      assert.equal(login.status, 200);
      const { token } = await login.json();
      assert.equal((await api('/auth/me', undefined, token)).status, 200);

      const start = await api(`/consultations/${appointment.id}/start`, {}, token);
      assert.equal(start.status, 200);
      const started = await start.json();
      assert.equal(started.appointment.patient.user.name, 'Fixture Patient');
      assertPrivateFieldsAbsent(started);

      const issued = await api('/prescriptions', {
        patientId: patient.id, consultationId: started.consultation.id,
        items: [{ medicationName: 'Synthetic fixture', dosage: 'Test', frequency: 'Test', duration: 'Test', instructions: 'Test' }],
      }, token);
      assert.equal(issued.status, 201);
      const result = await issued.json();
      assert.equal(result.prescription.doctor.user.name, 'Fixture Doctor');
      assertPrivateFieldsAbsent(result);
    });

    await withApi({ ...env, NODE_ENV: 'development' }, async (api, base) => {
      await supertest(base).get('/api/ready').expect('X-Request-Id', /[a-f0-9-]+/).expect(200);
      await supertest(base).get('/internal/metrics').expect(200).expect(/mediconnect_outbox_oldest_due_seconds/);
      assert.equal((await api('/auth/switch-demo', { role: 'PATIENT' }, undefined, 'http://example.test')).status, 403);
      assert.equal((await api('/auth/switch-demo', { role: 'UNKNOWN' })).status, 400);
      const demo = await api('/auth/switch-demo', { role: 'PATIENT' }, undefined, 'http://localhost:3000');
      assert.equal(demo.status, 200);
      const { token } = await demo.json();
      assert.equal((await api('/auth/me', undefined, token)).status, 200);

      const login = await api('/auth/login', { email: 'doctor@example.test', password });
      const doctorToken = (await login.json()).token;
      const outsider = await api('/auth/register', {
        name: 'Unrelated fixture', email: 'unrelated@example.test', password, role: 'PATIENT',
      });
      assert.equal(outsider.status, 201);
      const outsiderToken = (await outsider.json()).token;
      const loginToken = async (email) => {
        const response = await api('/auth/login', { email, password });
        assert.equal(response.status, 200);
        return (await response.json()).token;
      };
      const adminToken = await loginToken('admin@example.test');
      const pendingToken = await loginToken('pending@example.test');
      const recordPath = `/medical-records?patientId=${patient.id}`;
      const patientRecords = await (await api(recordPath, undefined, token)).json();
      const doctorRecords = await (await api(recordPath, undefined, doctorToken)).json();
      assert.equal(patientRecords.records.length, 2);
      assert.equal(doctorRecords.records.length, 1);
      assert.equal(doctorRecords.records[0].doctorAccess, true);
      assert.equal((await api(recordPath, undefined, pendingToken)).status, 403);
      assert.equal((await api(recordPath, undefined, adminToken)).status, 403);
      const deletePath = `/medical-records/${patientRecords.records[0].id}`;
      assert.equal((await api(deletePath, undefined, doctorToken, undefined, 'DELETE')).status, 403);
      assert.equal((await api(deletePath, undefined, outsiderToken, undefined, 'DELETE')).status, 404);
      assert.equal((await api(deletePath, undefined, token, undefined, 'DELETE')).status, 200);

      const pdf = Buffer.from('%PDF-1.4\nSynthetic file fixture\n%%EOF');
      const controlled = { title: 'Document fixture', category: 'OTHER', fileName: 'fixture.pdf',
        base64Preview: `data:application/pdf;base64,${pdf.toString('base64')}` };
      assert.equal((await api('/medical-records/upload', { ...controlled, fileName: 'fixture.png' }, token)).status, 400);
      const upload = await api('/medical-records/upload', controlled, token);
      assert.equal(upload.status, 201);
      const uploaded = (await upload.json()).record;
      assert.match(uploaded.fileUrl, /^\/api\/medical-records\//);
      const downloadPath = uploaded.fileUrl.slice('/api'.length);
      const downloaded = await api(downloadPath, undefined, doctorToken);
      assert.equal(downloaded.status, 200);
      assert.match(downloaded.headers.get('content-disposition'), /^attachment/);
      assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), pdf);
      assert.equal((await api(downloadPath, undefined, outsiderToken)).status, 404);
      const signedPath = new URL(downloaded.url).pathname.slice('/api'.length) + new URL(downloaded.url).search;
      assert.equal((await api(signedPath, undefined, token)).status, 403);
      await db.medicalRecord.update({ where: { id: uploaded.id }, data: { doctorAccess: false } });
      assert.equal((await api(signedPath, undefined, doctorToken)).status, 404);
      assert.equal((await api(downloadPath, undefined, token)).status, 200);

      const followUpBody = { patientId: patient.id, recommendedDate: '2030-01-01', instructions: 'Fixture follow-up' };
      assert.equal((await api('/follow-ups', followUpBody, pendingToken)).status, 403);
      assert.equal((await api('/follow-ups', { ...followUpBody, consultationId: 'unrelated' }, doctorToken)).status, 403);
      const created = await api('/follow-ups', followUpBody, doctorToken);
      assert.equal(created.status, 201);
      const followUpPath = `/follow-ups/${(await created.json()).followUp.id}/status`;
      const patchStatus = (actor, status) => api(followUpPath, { status }, actor, undefined, 'PATCH');
      assert.equal((await patchStatus(outsiderToken, 'SCHEDULED')).status, 404);
      assert.equal((await patchStatus(adminToken, 'SCHEDULED')).status, 404);
      assert.equal((await patchStatus(token, 'COMPLETED')).status, 409);
      assert.equal((await patchStatus(token, 'SCHEDULED')).status, 200);
      assert.equal((await patchStatus(doctorToken, 'COMPLETED')).status, 200);
      assert.equal((await patchStatus(doctorToken, 'SCHEDULED')).status, 409);

      const prescription = await db.prescription.findFirstOrThrow();
      const rxPath = `/prescriptions/${prescription.id}`;
      assert.equal((await api(rxPath, undefined, token)).status, 200);
      assert.equal((await api(rxPath, undefined, pendingToken)).status, 404);
      assert.equal((await api(rxPath, undefined, adminToken)).status, 404);
      assert.equal((await api(`/consultations/${appointment.id}/end`, {}, pendingToken)).status, 404);

      const future = new Date(Date.now() + 48 * 3600000).toISOString().slice(0, 10) + 'T09:00:00Z';
      const booking = { doctorId: doctor.id, dateTime: future };
      const contract = await (await api('/openapi.json')).json();
      assert.ok(contract.paths['/api/appointments'].post.responses['409']);
      assert.equal((await api('/appointments', { ...booking, dateTime: 'bad-date' }, token)).status, 400);
      assert.equal((await api('/appointments', { ...booking, dateTime: future.replace('09:00', '09:30') }, token)).status, 400);
      assert.equal((await api('/appointments', { ...booking, dateTime: future.replace('09:00', '20:00') }, token)).status, 400);
      const confirmed = await api('/appointments', booking, token);
      assert.equal(confirmed.status, 201);
      const booked = (await confirmed.json()).appointment;
      assert.equal(booked.status, 'CONFIRMED');
      assert.ok(await db.consultation.findUnique({ where: { appointmentId: booked.id } }));
      assert.equal((await api('/appointments', booking, token)).status, 409);

      const idempotentInput = { ...booking, dateTime: future.replace('09:00', '09:40') };
      const sameKey = { 'Idempotency-Key': 'fixture-retry' };
      const makeBooking = (input) => api('/appointments', input, token, undefined, 'POST', sameKey);
      const first = await makeBooking(idempotentInput);
      assert.equal(first.status, 201);
      const firstBody = (await first.json()).appointment;
      const replay = await makeBooking(idempotentInput);
      assert.equal(replay.status, 201);
      assert.deepEqual((await replay.json()).appointment, firstBody);
      assert.equal((await makeBooking({ ...idempotentInput, symptoms: 'changed' })).status, 409);
      const cancelPath = `/appointments/${firstBody.id}/cancel`;
      assert.equal((await api(cancelPath, {}, token, undefined, 'PATCH')).status, 200);
      const cancelled = await api(cancelPath, {}, token, undefined, 'PATCH');
      assert.equal(cancelled.status, 200);
      assertPrivateFieldsAbsent(await cancelled.json());
      assert.equal((await db.consultation.findUniqueOrThrow({ where: { appointmentId: firstBody.id } })).status, 'CANCELLED');
      assert.equal((await api(`/appointments/${firstBody.id}/reschedule`, { newDateTime: idempotentInput.dateTime }, token, undefined, 'PATCH')).status, 409);
      assert.equal((await api(`/consultations/${firstBody.id}/start`, {}, token)).status, 409);
      assert.equal((await api(`/consultations/${booked.id}/end`, {}, doctorToken)).status, 409);

      const profile = { name: 'Updated Fixture', phone: '+1 555 0100', dob: '1994-02-14' };
      assert.equal((await api('/auth/me/profile', profile, doctorToken, undefined, 'PATCH')).status, 403);
      assert.equal((await api('/auth/me/profile', { ...profile, role: 'ADMIN' }, token, undefined, 'PATCH')).status, 400);
      assert.equal((await api('/auth/me/profile', { ...profile, dob: '1994-02-30' }, token, undefined, 'PATCH')).status, 400);
      assert.equal((await api('/auth/me/profile', profile, token, undefined, 'PATCH')).status, 200);
      const updatedProfile = (await (await api('/auth/me', undefined, token)).json()).user;
      assert.equal(updatedProfile.name, profile.name);
      assert.equal(updatedProfile.phone, profile.phone);
      assert.equal(updatedProfile.patientProfile.dob, profile.dob);

      const timelineIds = new Set();
      let timelineCursor;
      do {
        const query = timelineCursor ? `&cursor=${encodeURIComponent(timelineCursor)}` : '';
        const page = await api(`/timeline?limit=2${query}`, undefined, token);
        assert.equal(page.status, 200);
        const data = await page.json();
        for (const item of data.entries) {
          const key = `${item.kind}:${item.id}`;
          assert.ok(!timelineIds.has(key));
          timelineIds.add(key);
        }
        timelineCursor = data.nextCursor;
        assert.ok(timelineIds.size < 100);
      } while (timelineCursor);
      assert.ok(timelineIds.has(`PRESCRIPTION:${prescription.id}`));
      assert.ok(timelineIds.has(`RECORD:${uploaded.id}`));
      const doctorTimeline = await api(`/timeline?patientId=${patient.id}`, undefined, doctorToken);
      assert.equal(doctorTimeline.status, 200);
      assert.ok(!(await doctorTimeline.json()).entries.some((item) => item.id === uploaded.id));
      assert.equal((await api(`/timeline?patientId=${patient.id}`, undefined, adminToken)).status, 404);
      const browser = { 'X-MediConnect-Session': 'cookie' };
      const browserLogin = await api('/auth/login', { email: 'admin@example.test', password }, undefined, 'http://localhost:3000', 'POST', browser);
      assert.equal(browserLogin.status, 200);
      assert.equal((await browserLogin.json()).token, undefined);
      const setCookie = browserLogin.headers.get('set-cookie');
      assert.match(setCookie, /HttpOnly/i);
      assert.match(setCookie, /SameSite=Lax/i);
      const cookie = { Cookie: setCookie.split(';')[0] };
      const overview = await api('/admin/analytics/overview?days=30', undefined, adminToken);
      assert.equal(overview.status, 200);
      assert.equal((await overview.json()).kpis.totalAppointments, await db.appointment.count());
      for (const chart of ['trends', 'status-distribution', 'specializations', 'doctor-workload', 'registrations']) {
        assert.equal((await api(`/admin/analytics/${chart}?days=7`, undefined, adminToken)).status, 200);
      }
      assert.equal((await api('/admin/analytics/overview?days=366', undefined, adminToken)).status, 400);
      assert.equal((await api('/admin/analytics/overview', undefined, token)).status, 403);
      const csv = await api('/admin/analytics/export', undefined, undefined, undefined, 'GET', cookie);
      assert.equal(csv.status, 200);
      assert.match(csv.headers.get('content-type'), /text\/csv/);
      const crossOrigin = await api('/auth/logout', {}, undefined, 'https://example.test', 'POST', cookie);
      assert.equal(crossOrigin.status, 403);
      const rotated = await api('/auth/login', { email: 'admin@example.test', password }, undefined, 'http://localhost:3000', 'POST', { ...browser, ...cookie });
      assert.equal(rotated.status, 200);
      const replacement = { Cookie: rotated.headers.get('set-cookie').split(';')[0] };
      assert.equal((await api('/auth/me', undefined, undefined, undefined, 'GET', cookie)).status, 403);
      assert.equal((await api('/auth/me', undefined, undefined, undefined, 'GET', replacement)).status, 200);
      const logout = await api('/auth/logout', {}, undefined, 'http://localhost:3000', 'POST', replacement);
      assert.equal(logout.status, 204);
      assert.equal((await api('/auth/me', undefined, undefined, undefined, 'GET', replacement)).status, 403);

      const sockets = [undefined, token, doctorToken, outsiderToken].map((credential) => io(base, {
        auth: { token: credential }, autoConnect: false, reconnection: false,
      }));
      const [anonymous, patientSocket, doctorSocket, unrelated] = sockets;
      try {
        const denied = once(anonymous, 'connect_error');
        anonymous.connect();
        assert.match((await denied)[0].message, /Unauthorized/);

        await Promise.all([patientSocket, doctorSocket, unrelated].map((socket) => {
          const connected = once(socket, 'connect');
          socket.connect();
          return connected;
        }));
        const room = { consultationId: appointment.id };
        assert.equal(await patientSocket.timeout(1000).emitWithAck('join_consultation', room), true);
        assert.equal(await doctorSocket.timeout(1000).emitWithAck('join_consultation', room), true);
        await assert.rejects(unrelated.timeout(200).emitWithAck('join_consultation', room));

        const message = once(doctorSocket, 'consultation_chat');
        const payload = { ...room, message: { clientId: randomUUID(), text: 'Fixture message', sender: 'Spoofed' } };
        assert.equal(await patientSocket.timeout(2000).emitWithAck('consultation_chat', payload), true);
        const delivered = (await message)[0];
        assert.equal(delivered.sender, 'Updated Fixture');
        assert.equal(await patientSocket.timeout(2000).emitWithAck('consultation_chat', payload), true);
        const historyPath = `/consultations/${appointment.id}/messages`;
        const history = await (await api(historyPath, undefined, doctorToken)).json();
        assert.deepEqual(history.messages.map((message) => message.id), [delivered.id]);
        assert.equal((await api(historyPath, undefined, outsiderToken)).status, 404);
        const replay = await (await api(`${historyPath}?after=${delivered.id}`, undefined, token)).json();
        assert.deepEqual(replay.messages, []);
        await db.user.update({ where: { id: patient.userId }, data: { status: 'SUSPENDED' } });
        const suspended = io(base, { auth: { token }, autoConnect: false, reconnection: false });
        try {
          const error = once(suspended, 'connect_error');
          suspended.connect();
          assert.match((await error)[0].message, /Unauthorized/);
        } finally {
          suspended.disconnect();
        }
      } finally {
        sockets.forEach((socket) => socket.disconnect());
      }
      // Restore the test patient after the suspended-session test.
      await db.user.update({ where: { id: patient.userId }, data: { status: 'ACTIVE' } });
      const capturePath = `/consultations/${appointment.id}/capture`;
      const changeConsent = (actorToken, allowed) => api(capturePath, { allowed }, actorToken, undefined, 'PATCH');
      const captureState = await (await api(capturePath, undefined, token)).json();
      assert.equal(captureState.provider, env.TRANSCRIPTION_PROVIDER);
      const declarePatient = await changeConsent(token, true);
      const oneConsent = await declarePatient.json();
      const sendAudio = (actorToken, revision) => fetch(`${base}/api${capturePath}/segments`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${actorToken}`, 'Content-Type': 'audio/webm',
          'Capture-Id': randomUUID(), 'Consent-Revision': String(revision) },
        body: audioFixture,
      });
      assert.equal((await sendAudio(token, oneConsent.revision)).status, 409);
      const both = await (await changeConsent(doctorToken, true)).json();
      assert.equal((await sendAudio(outsiderToken, both.revision)).status, 404);
      assert.equal((await sendAudio(token, both.revision)).status, 202);
      const firstAudio = await db.captureSegment.findFirstOrThrow({ where: { revision: both.revision } });
      assert.equal((await changeConsent(token, false)).status, 200);
      assert.equal((await sendAudio(token, both.revision)).status, 409);

      function processFixtureEvent(module, handler, eventId) {
        execFileSync(process.execPath, ['-e',
          `require('./dist/modules/copilot/${module}').${handler}(process.argv[1]).then(ok => { if (!ok) process.exitCode = 1; }).catch(error => { console.error(error.constructor.name); process.exitCode = 1; });`,
          eventId,
        ], { env: { ...process.env, ...env, NODE_ENV: 'development' }, stdio: 'pipe' });
      }

      const firstEvent = await db.outboxEvent.findFirstOrThrow({ where: { kind: 'AUDIO_TRANSCRIBE', resourceId: firstAudio.id } });
      processFixtureEvent('transcription', 'processAudioEvent', firstEvent.id);
      const discarded = await db.captureSegment.findUniqueOrThrow({ where: { id: firstAudio.id } });
      assert.equal(discarded.state, 'DISCARDED');
      assert.equal(discarded.rawKey, null);

      const renewed = await (await changeConsent(token, true)).json();
      assert.equal((await sendAudio(doctorToken, renewed.revision)).status, 202);
      const audio = await db.captureSegment.findFirstOrThrow({ where: { revision: renewed.revision } });
      const event = await db.outboxEvent.findFirstOrThrow({ where: { kind: 'AUDIO_TRANSCRIBE', resourceId: audio.id } });
      processFixtureEvent('transcription', 'processAudioEvent', event.id);
      const transcript = await db.captureSegment.findUniqueOrThrow({ where: { id: audio.id } });
      assert.equal(transcript.state, 'TRANSCRIBED');
      assert.equal(transcript.provider, env.TRANSCRIPTION_PROVIDER);
      if (live && !evaluatedCase) assert.match(transcript.transcript, new RegExp(clinicalFixture.transcriptPattern, 'i'));
      assert.equal(transcript.rawKey, null);

      const closePath = `/consultations/${appointment.id}/end`;
      const initialClose = await api(closePath, { diagnosis: 'Synthetic fixture' }, doctorToken);
      assert.equal(initialClose.status, 200);
      const repeatedClose = await api(closePath, { diagnosis: 'Changed synthetic fixture' }, doctorToken);
      assert.equal(repeatedClose.status, 200);
      const closeBody = await repeatedClose.json();
      assert.equal(closeBody.appointment.status, 'COMPLETED');
      assert.equal(closeBody.consultation.diagnosis, 'Synthetic fixture');
      assert.equal(await db.auditLog.count({ where: { action: 'COMPLETE_CONSULTATION' } }), 1);

      const soap = `/consultations/${appointment.id}/soap`;
      assert.equal((await api(soap, undefined, token)).status, 403);
      const draftResponse = await api(soap, {}, doctorToken);
      assert.equal(draftResponse.status, 202);
      const { draft } = await draftResponse.json();
      const draftEvent = await db.outboxEvent.findFirstOrThrow({ where: { kind: 'SOAP_DRAFT', resourceId: draft.id } });
      processFixtureEvent('soap', 'processSoapEvent', draftEvent.id);
      const ready = await db.soapDraft.findUniqueOrThrow({ where: { id: draft.id } });
      assert.equal(ready.status, 'READY');
      const note = JSON.parse(ready.content);
      const claims = Object.values(note).flat();
      if (!evaluatedCase) assert.ok(claims.length);
      assert.ok(claims.every((claim) => claim.sourceIds.length && claim.sourceIds.every((id) => id === audio.id)));
      let reviewedDraft = ready;
      if (live) {
        if (evaluatedCase) {
          const metrics = score(evaluatedCase, transcript.transcript, note, audio.id);
          console.log(`Clinical evaluation ${evaluatedCase.id} ${JSON.stringify(metrics)}`);
        } else {
          assert.match(claims.map(({ text }) => text).join(' '), new RegExp(clinicalFixture.requiredDraftFact, 'i'));
          assert.ok(!claims.some(({ text }) => new RegExp(clinicalFixture.unsupportedDraftPattern, 'i').test(text)));
        }
        assert.equal(await db.signedClinicalNote.count(), 0);
        console.log(`Live AI backed claims: ${claims.length}; unknown citations: 0; approved before review: 0.`);
      } else {
        assert.equal((await api(`${soap}/${draft.id}/approve`, note, doctorToken)).status, 409);
        reviewedDraft = await db.soapDraft.create({ data: {
          appointmentId: appointment.id, sourceRevision: renewed.revision, provider: 'openai-compatible',
          status: 'READY', content: ready.content, sourceIds: ready.sourceIds,
        } });
      }
      const reviewPath = `${soap}/${reviewedDraft.id}/approve`;
      assert.equal((await api(reviewPath, note, token)).status, 403);
      const invalidNote = { ...note, subjective: [{ text: 'Fixture', sourceIds: ['unrelated'] }] };
      assert.equal((await api(reviewPath, invalidNote, doctorToken)).status, 400);
      const signed = await api(reviewPath, note, doctorToken);
      assert.equal(signed.status, 201);
      assert.equal((await signed.json()).signed.version, 1);
      assert.equal((await api(reviewPath, note, doctorToken)).status, 409);
      assert.equal(await db.signedClinicalNote.count(), 1);

      let limited;
      for (let attempt = 0; attempt <= 30; attempt++) {
        const response = await api('/auth/login', { email: 'absent@example.test', password });
        if (response.status === 429) {
          limited = response;
          break;
        }
        assert.equal(response.status, 401);
      }
      assert.ok(limited?.headers.get('retry-after'));

    });
  } finally {
    await db.$disconnect();
    await rm(dir, { recursive: true, force: true });
  }
});
