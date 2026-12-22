import { devices, type PlaywrightTestConfig } from '@playwright/test';
import { TEST_DEVICE_TIME_ZONE, pinTestTimeZone } from './testTimeZone';

const SUPPORTED_E2E_BROWSERS = ['chromium', 'firefox', 'webkit'] as const;

export type SupportedE2eBrowser = (typeof SUPPORTED_E2E_BROWSERS)[number];
export type PlaywrightProject = NonNullable<PlaywrightTestConfig['projects']>[number];

const BROWSER_DEVICE_BY_NAME: Readonly<Record<SupportedE2eBrowser, object>> = {
  chromium: devices['Desktop Chrome'],
  firefox: devices['Desktop Firefox'],
  webkit: devices['Desktop Safari'],
};

const isSupportedE2eBrowser = (browser: string): browser is SupportedE2eBrowser =>
  SUPPORTED_E2E_BROWSERS.includes(browser as SupportedE2eBrowser);

export const resolveConfiguredPlaywrightProjects = (
  browserList = process.env.E2E_BROWSERS || 'chromium',
  options: { allowedBrowsers?: readonly SupportedE2eBrowser[]; strict?: boolean } = {}
): PlaywrightProject[] => {
  const allowed = options.allowedBrowsers ?? SUPPORTED_E2E_BROWSERS;
  const configuredBrowsers = browserList
    .split(',')
    .map(browser => browser.trim().toLowerCase())
    .filter(Boolean);

  if (options.strict !== false) {
    const unsupported = configuredBrowsers.filter(
      browser => !isSupportedE2eBrowser(browser) || !allowed.includes(browser)
    );
    if (unsupported.length > 0) {
      throw new Error(
        `Unsupported E2E_BROWSERS value: ${unsupported.join(', ')}. Supported values: ${allowed.join(', ')}`
      );
    }
  }

  const projects: PlaywrightProject[] = [];
  for (const name of allowed) {
    if (configuredBrowsers.includes(name)) {
      projects.push({
        name,
        use: { ...BROWSER_DEVICE_BY_NAME[name] },
      });
    }
  }

  if (projects.length === 0) {
    projects.push({
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    });
  }

  return projects;
};

export const buildPlaywrightPreviewCommand = (
  host: string,
  port: number,
  skipBuild = process.env.PLAYWRIGHT_SKIP_PREVIEW_BUILD === '1'
): string => {
  const previewServer = `npm run preview -- --host ${host} --port ${port} --strictPort`;
  return skipBuild ? previewServer : `npm run build && ${previewServer}`;
};

export { TEST_DEVICE_TIME_ZONE, pinTestTimeZone };
