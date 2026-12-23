import { defineConfig } from '@playwright/test';

const reporters: Array<['list'] | ['junit', { outputFile: string }]> = [['list']];
if (process.env.PLAYWRIGHT_JUNIT_OUTPUT) {
  reporters.push(['junit', { outputFile: process.env.PLAYWRIGHT_JUNIT_OUTPUT }]);
}

export default defineConfig({
  testDir: '../../tests/e2e',
  timeout: 45_000,
  retries: 0,
  reporter: reporters,
  use: {
    headless: true,
    baseURL: process.env.NARRALUME_WEB_URL || 'http://127.0.0.1:4173',
    trace: 'off',
  },
  projects: [
    {
      name: 'chromium',
      use: { browserName: 'chromium' },
    },
  ],
});
