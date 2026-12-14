const { test, expect } = require('@playwright/test');
const { mkdir } = require('node:fs/promises');
const { resolve } = require('node:path');

test('two independent browsers exchange live media and recover consultation chat', async ({ browser }, testInfo) => {
  test.setTimeout(60000);
  const [patientContext, doctorContext] = await Promise.all([
    browser.newContext({ permissions: ['camera', 'microphone'] }),
    browser.newContext({ permissions: ['camera', 'microphone'] }),
  ]);
  for (const context of [patientContext, doctorContext]) {
    await context.addInitScript(() => {
      const Original = window.RTCPeerConnection;
      window.fixturePeers = [];
      window.RTCPeerConnection = class extends Original {
        constructor(config) { super(config); window.fixturePeers.push(this); }
      };
    });
  }
  const [patient, doctor] = await Promise.all([patientContext.newPage(), doctorContext.newPage()]);

  try {
    async function login(page, role) {
      await page.goto('http://localhost:13100/auth?mode=login');
      await page.locator('input[type=email]').fill(`${role}@example.test`);
      await page.locator('input[type=password]').fill('synthetic-browser-fixture');
      await page.locator('form').getByRole('button', { name: 'Sign In' }).click();
      await expect(page).toHaveURL('http://localhost:13100/');
    }
    await Promise.all([login(patient, 'patient'), login(doctor, 'doctor')]);
    const appointmentId = await patient.evaluate(async (repeatIndex) => {
      const response = await fetch('/api/doctors');
      const { doctors } = await response.json();
      const date = new Date(Date.now() + (8 + repeatIndex) * 86400000).toISOString().slice(0, 10);
      const booking = await fetch('/api/appointments', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ doctorId: doctors[0].id, dateTime: `${date}T09:00:00Z` }),
      });
      if (!booking.ok) throw new Error('Could not arrange fixture appointment');
      return (await booking.json()).appointment.id;
    }, testInfo.repeatEachIndex);
    const room = `http://localhost:13100/consultation/${appointmentId}`;
    await patient.goto(room);
    await expect(patient.getByText('Waiting for participant', { exact: true }).first()).toBeVisible();
    await doctor.goto(room);

    async function verifyMedia(page) {
      try {
      await expect.poll(() => page.getByTestId('remote-media').evaluate((video) => ({
        video: video.videoWidth > 0 && video.currentTime > 0,
        audio: video.srcObject?.getAudioTracks().some((track) => track.readyState === 'live') ?? false,
       })), { timeout: 10000 }).toEqual({ video: true, audio: true });
      } catch (error) {
        const evidence = await page.evaluate(async () => {
          const video = document.querySelector('[data-testid=remote-media]');
          const peer = window.fixturePeers.at(-1);
          const report = peer && await peer.getStats();
          return {
            videoWidth: video?.videoWidth, currentTime: video?.currentTime, paused: video?.paused,
            tracks: video?.srcObject?.getTracks().map(({ kind, muted }) => ({ kind, muted })),
            state: peer?.connectionState,
            media: [...(report?.values() ?? [])].filter((stat) => /^(inbound|outbound)-rtp$/.test(stat.type))
              .map(({ type, kind, packetsReceived, packetsSent, framesDecoded }) => ({ type, kind, packetsReceived, packetsSent, framesDecoded })),
          };
        });
        throw new Error(`Media evidence ${JSON.stringify(evidence)}`, { cause: error });
      }
    }

    await Promise.all([verifyMedia(patient), verifyMedia(doctor)]);
    if (process.env.TURN_SERVER_BIN) {
      for (const page of [patient, doctor]) {
        await expect.poll(() => page.evaluate(async () => {
          const report = await window.fixturePeers.at(-1).getStats();
          const pair = [...report.values()].find((entry) => entry.type === 'candidate-pair' && entry.nominated && entry.state === 'succeeded');
          return pair && report.get(pair.localCandidateId)?.candidateType;
        })).toBe('relay');
      }
    }

    await doctor.evaluate(() => {
      navigator.mediaDevices.getDisplayMedia = async () => {
        const canvas = document.createElement('canvas');
        canvas.width = 640;
        canvas.height = 480;
        const context = canvas.getContext('2d');
        context.fillStyle = 'purple';
        context.fillRect(0, 0, 640, 480);
        const stream = canvas.captureStream(1);
        window.fixtureScreen = stream.getVideoTracks()[0];
        return stream;
      };
    });
    await doctor.getByTitle('Share Screen').click();
    await expect(doctor.getByTitle('Stop Sharing Screen')).toBeVisible();
    await expect.poll(() => doctor.evaluate(() =>
      window.fixturePeers.at(-1).getSenders().some((sender) => sender.track === window.fixtureScreen)
    )).toBe(true);
    await doctor.getByTitle('Stop Sharing Screen').click();
    await expect.poll(() => doctor.evaluate(() => window.fixtureScreen.readyState)).toBe('ended');

    if (process.env.WEBRTC_IMPAIRMENT_TEST === 'true') {
      await doctor.evaluate(() => {
        const peer = window.fixturePeers.at(-1);
        const sample = peer.getStats.bind(peer);
        let loss = 0;
        window.fixtureImpairment = true;
        peer.getStats = async (...args) => {
          const original = await sample(...args);
          if (window.fixtureImpairment) loss += 400;
          return new Map([...original].map(([id, row]) => [id, row.type === 'inbound-rtp'
            ? { ...row, packetsLost: (row.packetsLost ?? 0) + loss } : row]));
        };
      });
      await expect(doctor.getByText('Audio only', { exact: true })).toBeVisible({ timeout: 15000 });
      await expect.poll(() => doctor.evaluate(() =>
        window.fixturePeers.at(-1).getTransceivers().some((item) => item.receiver.track.kind === 'video' && item.sender.track === null)
      )).toBe(true);
      await doctor.evaluate(() => { window.fixtureImpairment = false; });
      await expect(doctor.getByText('Good', { exact: true })).toBeVisible({ timeout: 20000 });
      await verifyMedia(patient);

      await doctor.evaluate(() => {
        const peer = window.fixturePeers.at(-1);
        const restart = peer.restartIce.bind(peer);
        window.fixtureIceRestarts = 0;
        peer.restartIce = () => {
          window.fixtureIceRestarts++;
          delete peer.connectionState;
          restart();
        };
        Object.defineProperty(peer, 'connectionState', { configurable: true, value: 'disconnected' });
        peer.dispatchEvent(new Event('connectionstatechange'));
      });
      await expect.poll(() => doctor.evaluate(() => window.fixtureIceRestarts)).toBeGreaterThan(0);
      await Promise.all([verifyMedia(patient), verifyMedia(doctor)]);
    }

    await Promise.all([patient, doctor].map((page) => page.getByRole('button', { name: 'In-Call Chat' }).click()));
    await patient.getByRole('textbox', { name: 'Consultation message' }).fill('Synthetic reconnect message');
    await patient.getByRole('button', { name: 'Send message' }).click();
    await expect(doctor.getByText('Synthetic reconnect message')).toBeVisible();

    await doctor.reload();
    await doctor.getByRole('button', { name: 'In-Call Chat' }).click();
    await expect(doctor.getByText('Synthetic reconnect message')).toHaveCount(1);
    await Promise.all([verifyMedia(patient), verifyMedia(doctor)]);
    if (process.env.MEDICONNECT_SCREENSHOTS) {
      const directory = resolve(process.env.MEDICONNECT_SCREENSHOTS);
      await mkdir(directory, { recursive: true });
      await doctor.screenshot({ path: resolve(directory, 'consultation.png'), animations: 'disabled' });
    }
    await doctor.getByRole('button', { name: 'End & Finalize' }).click();
    const completion = doctor.getByRole('dialog', { name: 'Complete consultation' });
    await expect(completion).toBeVisible();
    await doctor.keyboard.press('Escape');
    await expect(completion).not.toBeVisible();
    await doctor.getByRole('button', { name: 'End & Finalize' }).click();
    await completion.getByRole('button', { name: 'Complete visit' }).click();
    await expect(doctor.getByRole('button', { name: 'Back to Calendar' })).toBeVisible();
  } finally {
    await Promise.all([patientContext.close(), doctorContext.close()]);
  }
});
