import { defineConfig } from '@playwright/test';
import {
  TEST_DEVICE_TIME_ZONE,
  pinTestTimeZone,
  resolveConfiguredPlaywrightProjects,
} from './scripts/config/playwrightSharedBase';

export { resolveConfiguredPlaywrightProjects };

pinTestTimeZone();

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : 4,
  reporter: 'html',

  use: {
    timezoneId: TEST_DEVICE_TIME_ZONE,
    baseURL: 'http://localhost:3000',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },

  projects: resolveConfiguredPlaywrightProjects(),

  webServer: {
    command: 'VITE_E2E_MODE=true npm run dev',
    url: 'http://localhost:3000',
    reuseExistingServer: false,
    env: {
      VITE_E2E_MODE: 'true',
    },
  },
});
