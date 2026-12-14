const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

process.env.JWT_SECRET = randomBytes(32).toString('hex');
const { readAuthConfig } = require('../dist/config/auth');

test('requires an explicit signing key before the server starts', () => {
  const startup = spawnSync(process.execPath, ['dist/index.js'], {
    env: { ...process.env, NODE_ENV: 'production', JWT_SECRET: '' },
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.equal(startup.status, 1);
  assert.match(startup.stderr, /JWT_SECRET must contain at least 32 bytes/);
  assert.throws(() => readAuthConfig({ JWT_SECRET: 'short' }), /JWT_SECRET/);
});

test('demo requires both development mode and explicit opt-in', () => {
  const env = { JWT_SECRET: process.env.JWT_SECRET };
  assert.equal(readAuthConfig(env).demoEnabled, false);
  assert.equal(readAuthConfig({ ...env, NODE_ENV: 'development' }).demoEnabled, false);
  assert.equal(readAuthConfig({ ...env, NODE_ENV: 'development', ENABLE_LOCAL_DEMO: 'true' }).demoEnabled, true);
  assert.equal(readAuthConfig({ ...env, NODE_ENV: 'production', ENABLE_LOCAL_DEMO: 'true' }).demoEnabled, false);
});
