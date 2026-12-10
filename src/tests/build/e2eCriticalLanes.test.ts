import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveConfiguredPlaywrightProjects } from '../../../playwright.config';
import { CRITICAL_LANES, criticalLaneSpecs } from '../../../scripts/criticalE2ELanes.mjs';

it('partitions all 19 critical E2E specs cleanly across the three lanes without duplicates', () => {
  const files = CRITICAL_LANES.flatMap(lane => criticalLaneSpecs(lane));
  expect(new Set(files).size).toBe(19);
  expect(files).toHaveLength(19);
});

describe('e2e browser policy', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each([
    [undefined, ['chromium']],
    ['chromium,firefox,webkit', ['chromium', 'firefox', 'webkit']],
    ['firefox', ['firefox']],
  ])('uses the selected browsers in the effective config for %s', async (browsers, names) => {
    vi.stubEnv('E2E_BROWSERS', browsers);
    vi.resetModules();
    const { default: config } = await import('../../../playwright.config');

    expect(config.projects?.map(project => project.name)).toEqual(names);
    expect(config.projects?.map(project => project.use?.defaultBrowserType)).toEqual(names);
  });

  it('keeps generic Playwright runs Chromium-first and makes cross-browser opt-in', () => {
    expect(resolveConfiguredPlaywrightProjects().map(project => project.name)).toEqual([
      'chromium',
    ]);
    expect(
      resolveConfiguredPlaywrightProjects('chromium,firefox,webkit').map(project => project.name)
    ).toEqual(['chromium', 'firefox', 'webkit']);
  });

  it('fails fast when E2E_BROWSERS contains an unsupported browser name', () => {
    expect(() => resolveConfiguredPlaywrightProjects('chormium')).toThrow(
      /Unsupported E2E_BROWSERS value: chormium/i
    );
  });
});
