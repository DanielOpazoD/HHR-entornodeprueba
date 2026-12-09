import fs from 'node:fs';
import path from 'node:path';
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

describe('E2E critical script governance', () => {
  const readPackageScripts = () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));
    return manifest.scripts as Record<string, string>;
  };

  const readCriticalCiScript = () =>
    fs.readFileSync(path.join(process.cwd(), 'scripts/run-e2e-critical-emulator-ci.sh'), 'utf8');

  const readEmulatorCiScript = () =>
    fs.readFileSync(path.join(process.cwd(), 'scripts/run-emulator-ci.sh'), 'utf8');

  it('keeps release performance budget out of the dev-server critical smoke pack', () => {
    const scripts = readPackageScripts();

    expect(scripts['test:e2e:critical']).not.toContain('startup-performance-budget.spec.ts');
    expect(scripts['test:e2e:flow-performance:built']).toContain(
      'startup-performance-budget.spec.ts'
    );
  });

  it('validates critical evidence before generating an isolated flow performance report', () => {
    const script = readCriticalCiScript().replace(/\s+/g, ' ').replaceAll('\\"', '"');
    const pathGuard = script.indexOf(
      'node scripts/check-playwright-report-clean.mjs --check-isolation'
    );
    const criticalRun = script.indexOf(
      'PLAYWRIGHT_JSON_OUTPUT="\\$E2E_CRITICAL_PLAYWRIGHT_JSON_OUTPUT" npm run test:e2e:critical'
    );
    const criticalGate = script.indexOf(
      'node scripts/check-playwright-report-clean.mjs "\\$E2E_CRITICAL_PLAYWRIGHT_JSON_OUTPUT" --label critical-e2e'
    );
    const performanceEnvironment = script.indexOf(
      'PLAYWRIGHT_JSON_OUTPUT="\\$E2E_FLOW_PLAYWRIGHT_JSON_OUTPUT"'
    );
    const performanceRun = script.indexOf('npm run test:e2e:flow-performance:built');

    expect(script).toContain('reports/e2e/critical-playwright-report.json');
    expect(script).toContain('reports/e2e/flow-performance-playwright-report.json');
    expect(pathGuard).toBeGreaterThanOrEqual(0);
    expect(criticalRun).toBeGreaterThan(pathGuard);
    expect(criticalGate).toBeGreaterThan(criticalRun);
    expect(performanceEnvironment).toBeGreaterThan(criticalGate);
    expect(performanceRun).toBeGreaterThan(performanceEnvironment);
    expect(script.indexOf('npm run check:flow-performance-budget')).toBeGreaterThan(performanceRun);
  });

  it('keeps nightly clinical stability focused on export/restore flows not duplicated in e2e-critical', () => {
    const scripts = readPackageScripts();
    const clinicalStability = scripts['test:e2e:clinical-stability'];
    const emulatorCi = readEmulatorCiScript().replace(/\s+/g, ' ');

    expect(clinicalStability).toContain('handoff-shift-export-smoke.spec.ts');
    expect(clinicalStability).toContain('backup-restore-export-smoke.spec.ts');
    expect(clinicalStability).toContain('reports/e2e/clinical-stability-report.json');
    expect(scripts['test:e2e:clinical-stability:ci']).toContain(
      'scripts/run-emulator-ci.sh e2e-clinical-stability'
    );
    expect(emulatorCi).toContain('npm run test:e2e:clinical-stability');
  });

  it('keeps the remotely confirmed bed and crib lifecycle in the critical gate', () => {
    const scripts = readPackageScripts();

    expect(scripts['test:e2e:critical']).toContain('bed-crib-lifecycle-critical.spec.ts');
  });
});
