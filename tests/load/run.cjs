const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');

async function main() {
  const port = '15102';
  const base = `http://127.0.0.1:${port}`;
  const api = spawn(process.execPath, ['tests/browser/start-api.cjs'], {
    env: { ...process.env, LOG_LEVEL: 'warn', MEDICONNECT_FIXTURE_HOST: '127.0.0.1', MEDICONNECT_FIXTURE_PORT: port,
      MEDICONNECT_FIXTURE_APPOINTMENTS: '20' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let started = false;
  api.stdout.on('data', (chunk) => { if (String(chunk).includes(`listening on port ${port}`)) started = true; });
  const apiExit = once(api, 'exit');
  try {
    let ready = false;
    for (let attempt = 0; attempt < 50 && !ready && api.exitCode === null; attempt++) {
      ready = started && await fetch(`${base}/api/ready`).then((r) => r.ok).catch(() => false);
      if (!ready) await delay(150);
    }
    if (!ready) throw new Error('Isolated load test API did not become ready');
    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'patient@example.test', password: 'synthetic-browser-fixture' }),
    });
    if (!login.ok) throw new Error('Synthetic patient could not sign in');
    const { token } = await login.json();
    const benchmark = spawn(process.env.K6_BIN ?? 'k6', ['run', '--no-usage-report', 'tests/load/appointments.k6.js'], {
      env: { ...process.env, MEDICONNECT_FIXTURE_URL: base, MEDICONNECT_FIXTURE_TOKEN: token },
      stdio: 'inherit',
    });
    process.exitCode = (await once(benchmark, 'exit'))[0] ?? 1;
  } finally {
    api.kill();
    await apiExit;
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
