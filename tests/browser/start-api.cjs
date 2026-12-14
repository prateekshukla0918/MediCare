const { spawn, execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { createConnection } = require('node:net');
const { setTimeout: delay } = require('node:timers/promises');
const { DatabaseSync } = require('node:sqlite');

async function main() {
  const serverDir = resolve(__dirname, '../../server');
  const prismaModule = require(join(serverDir, 'node_modules/@prisma/client'));
  const bcrypt = require(join(serverDir, 'node_modules/bcryptjs'));
  const dir = await mkdtemp(join(tmpdir(), 'mediconnect-browser-'));
  const database = join(dir, 'browser.db');
  const env = {
    ...process.env,
    DATABASE_URL: `file:${database}`,
    JWT_SECRET: randomBytes(32).toString('hex'),
    NODE_ENV: 'test',
    ENABLE_LOCAL_DEMO: 'false',
    APP_ORIGINS: 'http://localhost:13100',
    HOST: process.env.MEDICONNECT_FIXTURE_HOST ?? 'localhost',
    PORT: process.env.MEDICONNECT_FIXTURE_PORT ?? '15101',
    TZ: 'UTC',
  };
  const prisma = new prismaModule.PrismaClient({ datasourceUrl: env.DATABASE_URL });
  let child;
  let turn;
  let turnExit;
  try {
    const ddl = execFileSync(process.execPath, [
      'node_modules/prisma/build/index.js', 'migrate', 'diff', '--from-empty',
      '--to-schema-datamodel', 'prisma/schema.prisma', '--script',
    ], { cwd: serverDir, env, encoding: 'utf8' });
    const fixture = new DatabaseSync(database);
    try {
      fixture.exec(ddl);
    } finally {
      fixture.close();
    }

    const passwordHash = await bcrypt.hash('synthetic-browser-fixture', 4);
    for (const role of ['PATIENT', 'DOCTOR', 'ADMIN']) {
      await prisma.user.create({ data: {
        email: `${role.toLowerCase()}@example.test`, name: `Fixture ${role}`, role, passwordHash,
        ...(role === 'PATIENT' && { patientProfile: { create: {} } }),
        ...(role === 'DOCTOR' && { doctorProfile: { create: {
          specialization: 'General Medicine', qualifications: 'Synthetic', regNumber: 'FIXTURE',
          bio: 'Browser fixture', verificationStatus: 'VERIFIED',
        } } }),
      } });
    }
    const doctor = await prisma.doctorProfile.findFirstOrThrow();
    await prisma.doctorAvailability.createMany({
      data: Array.from({ length: 7 }, (_, dayOfWeek) => ({
        doctorId: doctor.id, dayOfWeek, startTime: '09:00', endTime: '11:00', slotDuration: 30,
      })),
    });
    if (process.env.MEDICONNECT_FIXTURE_APPOINTMENTS === '20') {
      const patient = await prisma.patientProfile.findFirstOrThrow();
      const first = Date.now() + 2 * 86400000;
      await prisma.appointment.createMany({ data: Array.from({ length: 20 }, (_, index) => ({
        patientId: patient.id, doctorId: doctor.id, referenceId: `LOAD-FIXTURE-${index}`,
        dateTime: new Date(first + index * 86400000), endTime: new Date(first + index * 86400000 + 1800000),
      })) });
    }
    await prisma.$disconnect();

    if (process.env.TURN_SERVER_BIN) {
      const key = randomBytes(32).toString('hex');
      const config = join(dir, 'turnserver.conf');
      await writeFile(config, [
        'listening-port=13478', 'listening-ip=127.0.0.1', 'relay-ip=127.0.0.1',
        'min-port=14916', 'max-port=14944', 'realm=fixture.local', 'use-auth-secret',
        `static-auth-secret=${key}`, 'allow-loopback-peers', 'no-multicast-peers',
        'no-cli', 'no-tls', 'no-dtls', `pidfile=${join(dir, 'turn.pid')}`, `log-file=${join(dir, 'turn.log')}`,
      ].join('\n'), { mode: 0o600 });
      turn = spawn(process.env.TURN_SERVER_BIN, ['-c', config], { stdio: 'ignore' });
      turnExit = new Promise((resolve, reject) => { turn.once('exit', resolve); turn.once('error', reject); });
      let ready = false;
      for (let attempt = 0; attempt < 50 && !ready; attempt++) {
        ready = await new Promise((resolve) => {
          const probe = createConnection({ port: 13478, host: '127.0.0.1' });
          probe.once('connect', () => { probe.end(); resolve(true); });
          probe.once('error', () => resolve(false));
        });
        if (!ready) await delay(100);
      }
      if (!ready) throw new Error('Disposable coturn listener did not start');
      env.TURN_SECRET = key;
      env.TURN_URLS = 'turn:127.0.0.1:13478?transport=udp';
      env.TURN_RELAY_ONLY = 'true';
    }
    child = spawn(process.execPath, ['dist/index.js'], { cwd: serverDir, env, stdio: 'inherit' });
    const stop = () => child.kill();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', resolve);
    });
    process.exitCode = code ?? 0;
  } finally {
    turn?.kill();
    await turnExit;
    await prisma.$disconnect();
    await rm(dir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
