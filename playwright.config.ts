import { defineConfig, devices } from '@playwright/test';

const isCI = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.CI === 'true' || Boolean((globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.CI);

// End-to-end tests run the web build in a real browser. The browser build uses the
// same React app and canvas engine, with a local browser bridge instead of Tauri IPC.
export default defineConfig({
  testDir: './tests/e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  retries: isCI ? 1 : 0,
  reporter: isCI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: 'http://127.0.0.1:4173',
    trace: 'retain-on-failure',
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'bun run preview',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: !isCI,
    timeout: 60_000,
  },
});
