const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: './tests/browser',
  workers: 1,
  use: {
    baseURL: 'http://localhost:13100', browserName: 'chromium',
    launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] },
  },
  webServer: [
    {
      command: 'node tests/browser/start-api.cjs',
      url: 'http://localhost:15101/api/health',
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
    },
    {
      command: 'npm --prefix client run dev -- --port 13100 --strictPort',
      env: { VITE_API_TARGET: 'http://localhost:15101' },
      url: 'http://localhost:13100',
    },
  ],
});
