import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 180_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: { trace: 'retain-on-failure' },
  webServer: {
    command: 'node tools/test-station/server.mjs',
    url: 'http://127.0.0.1:8686/health',
    reuseExistingServer: !process.env.CI,
    env: { PORT: '8686' },
    timeout: 30_000,
  },
});
