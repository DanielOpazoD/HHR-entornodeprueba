import { defineConfig } from '@playwright/test';
import { buildCriticalE2EEnvironment } from './scripts/config/criticalE2EEnvironment.mjs';
import {
  TEST_DEVICE_TIME_ZONE,
  buildPlaywrightPreviewCommand,
  pinTestTimeZone,
  resolveConfiguredPlaywrightProjects,
} from './scripts/config/playwrightSharedBase';

pinTestTimeZone();

process.env.E2E_FIXED_DATE ||= '2026-02-20';

const usePreviewMode = process.env.PLAYWRIGHT_USE_PREVIEW === '1';
const skipPreviewBuild = process.env.PLAYWRIGHT_SKIP_PREVIEW_BUILD === '1';
const webServerHost = '127.0.0.1';
const webServerPort = Number.parseInt(
  process.env.PLAYWRIGHT_WEB_SERVER_PORT || (usePreviewMode ? '4173' : '3100'),
  10
);
const webServerOrigin = `http://${webServerHost}:${webServerPort}`;
const webServerCommand = usePreviewMode
  ? buildPlaywrightPreviewCommand(webServerHost, webServerPort, skipPreviewBuild)
  : `npm run dev -- --host ${webServerHost} --port ${webServerPort} --strictPort`;
const jsonReporterOutput = process.env.PLAYWRIGHT_JSON_OUTPUT;
const reporter = jsonReporterOutput
  ? [
      ...(process.env.CI ? ([['github']] as const) : []),
      ['html', { open: 'never' }],
      ['json', { outputFile: jsonReporterOutput }],
    ]
  : process.env.CI
    ? [
        ['github'],
        ['html', { open: 'never' }],
        ['json', { outputFile: 'reports/e2e/playwright-report.json' }],
      ]
    : 'html';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  reporter,
  timeout: 45_000,

  use: {
    timezoneId: TEST_DEVICE_TIME_ZONE,
    baseURL: webServerOrigin,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },

  projects: resolveConfiguredPlaywrightProjects(process.env.E2E_CRITICAL_BROWSERS || 'chromium', {
    allowedBrowsers: ['chromium', 'firefox'],
    strict: false,
  }),

  webServer: {
    command: webServerCommand,
    url: webServerOrigin,
    reuseExistingServer: false,
    env: buildCriticalE2EEnvironment(),
    timeout: usePreviewMode && !skipPreviewBuild ? 240_000 : 120_000,
  },
});
