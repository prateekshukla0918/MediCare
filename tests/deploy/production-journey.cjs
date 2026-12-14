const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { createConnection } = require('node:net');
const { setTimeout: delay } = require('node:timers/promises');
const { CreateBucketCommand, S3Client } = require('../../server/node_modules/@aws-sdk/client-s3');

async function waitFor(check, label) {
  for (let attempt = 0; attempt < 90; attempt++) {
    if (await check().catch(() => false)) return;
    await delay(1000);
  }
  throw new Error(`${label} did not become ready`);
}

function portOpen(port) {
  return new Promise((resolve) => {
    const socket = createConnection(port, '127.0.0.1');
    socket.setTimeout(1500, () => socket.destroy());
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => resolve(false));
    socket.once('close', () => resolve(false));
  });
}

async function run() {
  const site = 'https://localhost:58443';
  const bucket = process.env.APP_DOCUMENT_BUCKET;
  await waitFor(async () => (await fetch('http://127.0.0.1:59000/minio/health/ready')).ok, 'MinIO');
  await waitFor(() => portOpen(53310), 'ClamAV');
  await waitFor(() => portOpen(3478), 'coturn');
  const storage = new S3Client({ endpoint: 'http://127.0.0.1:59000', region: 'us-east-1', forcePathStyle: true,
    credentials: { accessKeyId: process.env.APP_S3_ACCESS_KEY_ID, secretAccessKey: process.env.APP_S3_SECRET_ACCESS_KEY } });
  try { await storage.send(new CreateBucketCommand({ Bucket: bucket })); } finally { storage.destroy(); }

  const register = await fetch(`${site}/api/auth/register`, { method: 'POST',
    headers: { Origin: site, 'Content-Type': 'application/json', 'X-MediConnect-Session': 'cookie' },
    body: JSON.stringify({ name: 'Synthetic Documents Patient', role: 'PATIENT',
      email: `fixture-${randomBytes(5).toString('hex')}@example.test`, password: 'synthetic-smoke-only' }),
  });
  assert.equal(register.status, 201);
  const session = register.headers.getSetCookie().find((value) => value.startsWith('mediconnect_session='));
  assert.ok(session?.includes('Secure') && session.includes('HttpOnly'));
  const headers = { Origin: site, 'Content-Type': 'application/json', Cookie: session.split(';')[0] };
  const pdf = Buffer.from('%PDF-1.4\nSynthetic staging document\n%%EOF');
  const upload = await fetch(`${site}/api/medical-records/upload`, { method: 'POST', headers,
    body: JSON.stringify({ title: 'Synthetic staging document', category: 'LAB_REPORT', fileName: 'fixture.pdf',
      base64Preview: `data:application/pdf;base64,${pdf.toString('base64')}` }) });
  assert.equal(upload.status, 201);
  const { record } = await upload.json();
  const download = await fetch(new URL(record.fileUrl, site), { headers });
  assert.equal(download.status, 200);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), pdf);
  assert.equal((await fetch(new URL(record.fileUrl, site))).status, 401);
}

run().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
