const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { mkdtemp, rm, mkdir, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { once } = require('node:events');
const { createServer } = require('node:net');
const { test } = require('node:test');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { S3Client, CreateBucketCommand } = require('@aws-sdk/client-s3');

async function startStorage(directory, bucket) {
  if (!process.env.MINIO_BIN) {
    assert.ok(process.env.S3_FIXTURE_MODULE, 'Set MINIO_BIN or S3_FIXTURE_MODULE');
    const S3rver = require(process.env.S3_FIXTURE_MODULE);
    const server = new S3rver({ address: '127.0.0.1', port: 0, silent: true, directory, configureBuckets: [{ name: bucket }] });
    const address = await server.run();
    return { endpoint: `http://127.0.0.1:${address.port}`, accessKeyId: 'S3RVER', secretAccessKey: 'S3RVER', close: () => server.close() };
  }
  const allocation = createServer().listen(0, '127.0.0.1');
  await once(allocation, 'listening');
  const port = allocation.address().port;
  await new Promise((resolve) => allocation.close(resolve));
  const address = `127.0.0.1:${port}`;
  const endpoint = `http://${address}`;
  const accessKeyId = randomBytes(12).toString('hex');
  const secretAccessKey = randomBytes(24).toString('hex');
  const minio = spawn(process.env.MINIO_BIN, ['server', directory, '--address', address, '--console-address', '127.0.0.1:0', '--quiet'], {
    env: { ...process.env, MINIO_ROOT_USER: accessKeyId, MINIO_ROOT_PASSWORD: secretAccessKey, MINIO_BROWSER: 'off' },
    stdio: 'ignore',
  });
  const quit = once(minio, 'exit');
  const close = async () => { minio.kill(); await quit; };
  try {
    for (let i = 0; i < 80; i++) {
      if (minio.exitCode !== null) break;
      if (await fetch(`${endpoint}/minio/health/ready`).then((r) => r.ok).catch(() => false)) {
        const setup = new S3Client({ endpoint, forcePathStyle: true, region: 'us-east-1', credentials: { accessKeyId, secretAccessKey } });
        try { await setup.send(new CreateBucketCommand({ Bucket: bucket })); } finally { setup.destroy(); }
        return { endpoint, accessKeyId, secretAccessKey, close };
      }
      await delay(100);
    }
    throw new Error('Disposable MinIO did not become ready');
  } catch (error) {
    await close();
    throw error;
  }
}

async function startClamd(directory, rejected) {
  const reserve = createServer().listen(0, '127.0.0.1');
  await once(reserve, 'listening');
  const port = reserve.address().port;
  await new Promise((resolve) => reserve.close(resolve));
  const signatures = join(directory, 'signatures');
  await mkdir(signatures);
  const digest = createHash('sha256').update(rejected).digest('hex');
  await writeFile(join(signatures, 'fixture.hsb'), `${digest}:${rejected.length}:MediConnect.Harmless.QA.Fixture\n`);
  const configuration = join(directory, 'clamd.conf');
  await writeFile(configuration, [
    'Foreground yes', 'TCPSocket ' + port, 'TCPAddr 127.0.0.1', 'DatabaseDirectory ' + signatures,
    'SelfCheck 0', 'LogFile ' + join(directory, 'clamd.log'),
  ].join('\n'));
  const child = spawn(process.env.CLAMD_BIN, ['--config-file', configuration], { stdio: 'ignore' });
  const quit = once(child, 'exit');
  const close = async () => { child.kill(); await quit; };
  for (let i = 0; i < 60 && child.exitCode === null; i++) {
    const ready = await new Promise((resolve) => {
      const stream = require('node:net').connect(port, '127.0.0.1');
      stream.once('connect', () => { stream.end(); resolve(true); });
      stream.once('error', () => resolve(false));
    });
    if (ready) return { port, close };
    await delay(100);
  }
  await close();
  throw new Error('Disposable ClamAV did not become ready');
}

test('private S3 storage and scanner quarantine contracts', { timeout: 15000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mediconnect-s3-'));
  const bucket = 'fixture-medical-documents';
  let storage;
  const document = Buffer.from('%PDF-1.4\\nSynthetic QA fixture\\n%%EOF');
  let rejectFixture = true;
  const rejected = Buffer.concat([document, Buffer.from('Harmless marker')]);
  let nativeScanner;
  const scanner = createServer((socket) => {
    socket.on('error', () => {});
    let request = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      request = Buffer.concat([request, chunk]);
      if (request.length < 14 + document.length) return;
      if (!request.subarray(0, 10).equals(Buffer.from('zINSTREAM\0')) ||
          request.readUInt32BE(10) !== document.length ||
          !request.subarray(14, 14 + document.length).equals(document)) {
        socket.end('stream: FAILED\0');
        return;
      }
      socket.end(rejectFixture ? 'stream: Synthetic Scanner Fixture FOUND\0' : 'stream: OK\0');
    });
  }).listen(0, '127.0.0.1');
  try {
    await once(scanner, 'listening');
    storage = await startStorage(directory, bucket);
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = randomBytes(32).toString('hex');
    process.env.DOCUMENT_BUCKET = bucket;
    process.env.S3_ENDPOINT = storage.endpoint;
    process.env.AWS_ACCESS_KEY_ID = storage.accessKeyId;
    process.env.AWS_SECRET_ACCESS_KEY = storage.secretAccessKey;
    process.env.CLAMAV_HOST = '127.0.0.1';
    if (process.env.CLAMD_BIN) nativeScanner = await startClamd(directory, rejected);
    process.env.CLAMAV_PORT = String(nativeScanner?.port ?? scanner.address().port);
    const documents = require('../dist/modules/records/documents');
    const decode = (bytes, fileName) => documents.decodeDocument(`data:application/pdf;base64,${bytes.toString('base64')}`, fileName);
    assert.throws(() => decode(document, 'fixture.png'), { status: 400 });
    assert.throws(() => decode(Buffer.alloc(documents.maxDocumentBytes + 1), 'fixture.pdf'), { status: 400 });
    const validated = decode(document, 'fixture.pdf');
    const key = documents.documentKey();
    await assert.rejects(documents.scanDocument(nativeScanner ? rejected : validated.bytes), { status: 422 });
    await assert.rejects(documents.readDocument(key));
    rejectFixture = false;
    await documents.scanDocument(validated.bytes);
    await documents.putDocument(key, validated.bytes, validated.mime);
    assert.deepEqual(await documents.readDocument(key), document);
    if (process.env.MINIO_BIN) {
      const anonymous = await fetch(`${storage.endpoint}/${bucket}/${key}`);
      assert.equal(anonymous.status, 403);
    }
    await documents.removeDocument(key);
    await assert.rejects(documents.readDocument(key));
    delete process.env.CLAMAV_HOST;
    await assert.rejects(documents.scanDocument(validated.bytes), { status: 503 });
  } finally {
    await nativeScanner?.close();
    await storage?.close();
    await new Promise((resolve) => scanner.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
