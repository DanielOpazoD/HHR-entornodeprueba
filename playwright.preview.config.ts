import { defineConfig, devices } from '@playwright/test';

import { TEST_DEVICE_TIME_ZONE, pinTestTimeZone } from './scripts/config/testTimeZone';

pinTestTimeZone();

const previewPort = Number.parseInt(process.env.PLAYWRIGHT_WEB_SERVER_PORT || '4173', 10);
const previewOrigin = `http://127.0.0.1:${previewPort}`;
const previewServer = `npm run preview -- --host 127.0.0.1 --port ${previewPort} --strictPort`;
const previewCommand =
  process.env.PLAYWRIGHT_SKIP_PREVIEW_BUILD === '1'
    ? previewServer
    : `npm run build && ${previewServer}`;
const previewLane = process.env.PLAYWRIGHT_PREVIEW_LANE;
const previewArtifactsDir =
  process.env.PLAYWRIGHT_PREVIEW_ARTIFACTS_DIR ||
  (previewLane ? `reports/e2e/preview-${previewLane}` : 'reports/e2e/preview-bootstrap');

const reporters: Array<[string] | [string, Record<string, unknown>]> = [
  ['list'],
  ['json', { outputFile: `${previewArtifactsDir}/report.json` }],
  ['junit', { outputFile: `${previewArtifactsDir}/report.junit.xml` }],
];

if (process.env.CI) {
  reporters.unshift(['github']);
  reporters.push(['html', { open: 'never', outputFolder: `${previewArtifactsDir}/html` }]);
}

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: process.env.CI ? (previewLane?.startsWith('dicom') ? 1 : 2) : 1,
  reporter: reporters,
  use: {
    timezoneId: TEST_DEVICE_TIME_ZONE,
    launchOptions: { args: ['--enable-unsafe-swiftshader'] },
    baseURL: previewOrigin,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: previewCommand,
    url: previewOrigin,
    reuseExistingServer: false,
    timeout: 180000,
  },
});
