const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { randomBytes, randomUUID } = require('node:crypto');
const { mkdtemp, rm } = require('node:fs/promises');
const { createServer } = require('node:net');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const bcrypt = require('bcryptjs');
const { PrismaClient } = require('@prisma/client');
const { Queue, Worker } = require('bullmq');
const Redis = require('ioredis');
const { io } = require('../../client/node_modules/socket.io-client');
const { consumeOutboxEvent, publishOutboxBatch } = require('../dist/modules/events/outbox');

async function freePort() {
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  return port;
}

function launch(command, args, env = process.env) {
  const child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'inherit'] });
  const exited = once(child, 'exit');
  let output = '';
  child.stdout.on('data', (chunk) => { output = (output + chunk).slice(-4096); });
  return {
    exited,
    ready: (pattern) => until(() => pattern.test(output)),
    stop: async () => {
      child.kill();
      return (await exited)[0];
    },
  };
}

async function until(check) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await check()) return;
    await delay(50);
  }
  throw new Error('Fixture did not reach expected state');
}

test('Redis relay recovery, worker crash replay and socket fanout across API instances', { timeout: 30000 }, async () => {
  assert.ok(process.env.REDIS_SERVER_BIN, 'Set REDIS_SERVER_BIN to the redis-server executable');
  const dir = await mkdtemp(join(tmpdir(), 'mediconnect-outbox-'));
  const path = join(dir, 'events.db');
  const port = await freePort();
  const url = `redis://127.0.0.1:${port}`;
  const env = {
    ...process.env, DATABASE_URL: `file:${path}`, REDIS_URL: url, HOST: '127.0.0.1',
    NODE_ENV: 'test', JWT_SECRET: randomBytes(32).toString('hex'),
  };
  const db = new PrismaClient({ datasourceUrl: env.DATABASE_URL });
  const sockets = [];
  const children = [];
  let worker;
  let queue;
  let connection;
  let workerConnection;

  try {
    const ddl = execFileSync(process.execPath, [
      'node_modules/prisma/build/index.js', 'migrate', 'diff', '--from-empty',
      '--to-schema-datamodel', 'prisma/schema.prisma', '--script',
    ], { env, encoding: 'utf8' });
    const sqlite = new DatabaseSync(path);
    try {
      sqlite.exec(ddl);
    } finally {
      sqlite.close();
    }
    const password = randomBytes(16).toString('hex');
    const passwordHash = await bcrypt.hash(password, 4);
    const patient = await db.patientProfile.create({ data: {
      user: { create: { name: 'Fixture Patient', email: 'patient@example.test', role: 'PATIENT', passwordHash } },
    } });
    const doctor = await db.doctorProfile.create({ data: {
      verificationStatus: 'VERIFIED', specialization: 'Fixture', qualifications: 'Fixture', regNumber: 'TEST', bio: 'Synthetic',
      user: { create: { name: 'Fixture Doctor', email: 'doctor@example.test', role: 'DOCTOR', passwordHash } },
    } });
    const appointment = await db.appointment.create({ data: {
      patientId: patient.id, doctorId: doctor.id, referenceId: 'EVENT-FIXTURE',
      dateTime: new Date(Date.now() + 30 * 60000), endTime: new Date(Date.now() + 60 * 60000),
    } });
    const event = await db.outboxEvent.create({
      data: { kind: 'APPOINTMENT_REMINDER', resourceId: appointment.id, revision: 0, dueAt: new Date() },
    });

    const unavailable = new Redis(url, { lazyConnect: true, retryStrategy: () => null, connectTimeout: 500 });
    unavailable.on('error', () => {});
    try {
      await assert.rejects(publishOutboxBatch(() => unavailable.connect(), db));
    } finally {
      unavailable.disconnect();
    }
    assert.equal((await db.outboxEvent.findUniqueOrThrow({ where: { id: event.id } })).publishedAt, null);

    const redis = launch(process.env.REDIS_SERVER_BIN, ['--bind', '127.0.0.1', '--port', String(port), '--dir', dir,
      '--save', '', '--appendonly', 'yes']);
    children.push(redis);
    await redis.ready(/Ready to accept connections/);
    connection = new Redis(url, { maxRetriesPerRequest: 1 });
    workerConnection = new Redis(url, { maxRetriesPerRequest: null });
    queue = new Queue('mediconnect-outbox', { connection });
    const enqueue = (eventId) => queue.add('deliver', { eventId }, { jobId: eventId });
    assert.equal(await publishOutboxBatch(enqueue, db), 1);

    // Crash after the database commit and before BullMQ acknowledges the active job.
    const crash = launch(process.execPath, ['-e', `
      const Redis = require('ioredis');
      const { Worker } = require('bullmq');
      const { consumeOutboxEvent } = require('./dist/modules/events/outbox');
      new Worker('mediconnect-outbox', async job => {
        await consumeOutboxEvent(job.data.eventId);
        process.exit(91);
      }, { connection: new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: null }), lockDuration: 500, stalledInterval: 500 });
    `], env);
    children.push(crash);
    assert.equal((await crash.exited)[0], 91);
    assert.equal(await db.notification.count(), 1);

    worker = new Worker('mediconnect-outbox', ({ data }) => consumeOutboxEvent(data.eventId, db), {
      connection: workerConnection, lockDuration: 500, stalledInterval: 500,
    });
    await until(async () => await (await queue.getJob(event.id))?.getState() === 'completed');
    assert.equal(await db.processedEvent.count(), 1);
    assert.equal(await db.notification.count(), 1);

    const replicas = [];
    async function startApi() {
      const port = await freePort();
      const api = launch(process.execPath, ['dist/index.js'], { ...env, PORT: String(port) });
      children.push(api);
      replicas.push(api);
      await api.ready(/Redis Socket.IO adapter active/);
      await api.ready(/listening on port/);
      return `http://127.0.0.1:${port}`;
    }

    const urls = await Promise.all([startApi(), startApi()]);
    for (const [index, email] of ['patient@example.test', 'doctor@example.test'].entries()) {
      const result = await fetch(`${urls[index]}/api/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
      });
      assert.equal(result.status, 200);
      const socket = io(urls[index], { auth: { token: (await result.json()).token }, transports: ['websocket'] });
      sockets.push(socket);
      await once(socket, 'connect');
      assert.equal(await socket.timeout(2000).emitWithAck('join_consultation', { consultationId: appointment.id }), true);
    }
    const patientApi = urls[0];
    const doctorApi = urls[1];
    const signIn = async (base, email) => {
      const login = await fetch(`${base}/api/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
      });
      return (await login.json()).token;
    };
    const actorToken = await signIn(patientApi, 'patient@example.test');
    const doctorToken = await signIn(doctorApi, 'doctor@example.test');
    const request = (base, path, credential, body, method = 'POST') => fetch(`${base}/api${path}`, {
      method, headers: { Authorization: `Bearer ${credential}`, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    for (const id of ['admin', 'admin2']) {
      await db.user.create({ data: { email: `${id}@example.test`, name: 'Admin Fixture', role: 'ADMIN', passwordHash } });
    }
    const [adminToken, admin2Token] = await Promise.all([
      signIn(patientApi, 'admin@example.test'), signIn(doctorApi, 'admin2@example.test'),
    ]);
    const chart = (base, token, days) => request(base, `/admin/analytics/overview?days=${days}`, token, undefined, 'GET');
    const version = await connection.get('mediconnect:analytics:version') ?? '0';
    for (const [base, token, days] of [[patientApi, adminToken, 30], [patientApi, adminToken, 7], [doctorApi, admin2Token, 30]]) {
      const response = await chart(base, token, days);
      assert.equal(response.status, 200);
      assert.equal((await response.json()).kpis.totalAppointments, 1);
    }
    assert.equal((await connection.keys(`mediconnect:analytics:${version}:*`)).length, 3);
    for (let i = 0; i < 20; i++) assert.equal((await chart(patientApi, adminToken, 30)).status, 200);
    const cacheMetrics = () => fetch(`${patientApi}/internal/metrics`).then((response) => response.text());
    assert.match(await cacheMetrics(), /mediconnect_analytics_cache_total\{result="hit"\} 20(?:\s|$)/);
    const fixtureSlot = await db.appointment.create({ data: {
      patientId: patient.id, doctorId: doctor.id, referenceId: 'WAITLIST-FIXTURE',
      dateTime: new Date(Date.now() + 120 * 60000), endTime: new Date(Date.now() + 150 * 60000),
    } });
    const earliest = new Date(fixtureSlot.dateTime.getTime() - 60_000);
    const latest = new Date(fixtureSlot.dateTime.getTime() + 60_000);
    const joinResult = await request(patientApi, '/waitlist', actorToken, { doctorId: doctor.id, earliest, latest });
    assert.equal(joinResult.status, 201);
    const requested = (await joinResult.json()).entry;
    const nextPatient = await db.patientProfile.create({ data: {
      user: { create: { name: 'Second Fixture', email: 'second@example.test', role: 'PATIENT', passwordHash } },
    } });
    const next = await db.waitlistEntry.create({ data: { doctorId: doctor.id, patientId: nextPatient.id, earliest, latest } });
    const cancelled = await request(patientApi, `/appointments/${fixtureSlot.id}/cancel`, actorToken, {}, 'PATCH');
    assert.equal(cancelled.status, 200);
    await publishOutboxBatch(enqueue, db);
    await until(async () => await db.waitlistOffer.count() === 1);
    const initial = await db.waitlistOffer.findFirstOrThrow({ where: { entryId: requested.id } });
    const denied = await request(doctorApi, `/waitlist/offers/${initial.id}/claim`, doctorToken);
    assert.equal(denied.status, 403);
    await db.waitlistOffer.update({ where: { id: initial.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await until(async () => (await request(patientApi, `/waitlist/offers/${initial.id}/claim`, actorToken)).status === 409);
    await publishOutboxBatch(enqueue, db);
    await until(async () => (await db.waitlistOffer.findUnique({ where: { id: initial.id } }))?.status === 'EXPIRED');
    await publishOutboxBatch(enqueue, db);
    await until(async () => await db.waitlistOffer.count() === 2);
    await until(async () => (await connection.get('mediconnect:analytics:version')) !== version);
    assert.equal((await (await chart(patientApi, adminToken, 30)).json()).kpis.totalAppointments, 2);
    const selected = await db.waitlistOffer.findFirstOrThrow({ where: { entryId: next.id } });
    const nextToken = await signIn(patientApi, 'second@example.test');
    assert.equal((await request(patientApi, `/waitlist/offers/${selected.id}/claim`, actorToken)).status, 404);
    assert.equal((await request(patientApi, `/waitlist/offers/${selected.id}/claim`, nextToken)).status, 200);
    assert.equal((await db.appointment.findUniqueOrThrow({ where: { id: selected.appointmentId } })).status, 'CONFIRMED');
    assert.equal(await db.appointment.count({ where: {
      doctorId: doctor.id, dateTime: fixtureSlot.dateTime, status: { in: ['CONFIRMED', 'HELD'] },
    } }), 1);

    await db.appointment.update({ where: { id: appointment.id }, data: { status: 'IN_PROGRESS' } });
    const [patientSocket, doctorSocket] = sockets;
    const message = once(doctorSocket, 'consultation_chat');
    patientSocket.emit('consultation_chat', {
      consultationId: appointment.id, message: { clientId: randomUUID(), text: 'Cross-instance fixture' },
    });
    assert.equal((await message)[0].text, 'Cross-instance fixture');

    const live = once(patientSocket, 'new_notification');
    const notification = await db.notification.findFirstOrThrow();
    await connection.publish('mediconnect:notification-ready', JSON.stringify({
      userId: patient.userId, notificationId: notification.id,
    }));
    assert.equal((await live)[0].id, notification.id);
    // Unauthenticated attempts share one threshold across replicas.
    let limitedBySharedWindow = false;
    for (let i = 0; i < 31; i++) {
      const response = await fetch(`${urls[i % 2]}/api/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'absent@example.test', password }),
      });
      if (response.status === 429) {
        assert.ok(response.headers.get('retry-after'));
        limitedBySharedWindow = true;
        break;
      }
      assert.equal(response.status, 401);
    }
    assert.ok(limitedBySharedWindow);
    await worker.close();
    await queue.close();
    worker = undefined;
    queue = undefined;
    connection.disconnect();
    workerConnection.disconnect();
    await redis.stop();
    const fallback = await chart(patientApi, adminToken, 30);
    assert.equal(fallback.status, 200);
    assert.equal((await fallback.json()).kpis.totalAppointments, 3);
    assert.match(await cacheMetrics(), /mediconnect_analytics_cache_total\{result="fallback"\} 1(?:\s|$)/);
    console.log('Analytics fixture: 20/20 warm reads were cache hits; Redis outage fell back to SQL.');
    for (const replica of replicas) assert.equal(await replica.stop(), 0);

  } finally {
    sockets.forEach((socket) => socket.disconnect());
    await worker?.close();
    await queue?.close();
    connection?.disconnect();
    workerConnection?.disconnect();
    for (const child of children.reverse()) await child.stop();
    await db.$disconnect();
    await rm(dir, { recursive: true, force: true });
  }
});
