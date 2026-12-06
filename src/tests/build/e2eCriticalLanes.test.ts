import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveConfiguredPlaywrightProjects } from '../../../playwright.config';
import { CRITICAL_LANES, criticalLaneSpecs } from '../../../scripts/criticalE2ELanes.mjs';
import { jobNeeds, parseWorkflow } from './workflowYamlTestSupport';

it('runs three isolated critical E2E lanes wired directly into ci-strict-summary', () => {
  const { jobs } = parseWorkflow(fs.readFileSync('.github/workflows/ci-cd.yml', 'utf8'));
  expect(jobs['e2e-critical']?.strategy).toEqual({
    'fail-fast': false,
    matrix: { lane: ['1', '2', '3'] },
  });
  expect(jobNeeds(jobs['ci-strict-summary'])).toContain('e2e-critical');
  const files = CRITICAL_LANES.flatMap(lane => criticalLaneSpecs(lane));
  expect(new Set(files).size).toBe(20);
  expect(files).toHaveLength(20);
});

describe('e2e browser policy', () => {
  const readSource = (relativePath: string): string =>
    fs.readFileSync(path.resolve(process.cwd(), relativePath), 'utf8');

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

  it('keeps the clinical visual release smoke covering refresh/login and Excel export entrypoints', () => {
    const visualSmokeSource = readSource('e2e/clinical-release-visual-smoke.spec.ts');

    expect(visualSmokeSource).toContain('clinical-release-cudyr');
    expect(visualSmokeSource).toContain('clinical-release-census-after-refresh');
    expect(visualSmokeSource).toContain('Más opciones del censo');
    expect(visualSmokeSource).toContain('CUDYR · control diario');
    expect(visualSmokeSource).toContain('verifyCensusExcelDownload');
    expect(visualSmokeSource).toContain('verifyCudyrExcelDownload');
    expect(visualSmokeSource).toContain('__HHR_DOWNLOAD_CAPTURE__');
    expect(visualSmokeSource).toMatch(/page\.reload/);
    expect(visualSmokeSource).toMatch(/excel mensual/i);
  });

  it('keeps the clinical visual release smoke covering authenticated utility and prescription surfaces', () => {
    const visualSmokeSource = readSource('e2e/clinical-release-visual-smoke.spec.ts');

    expect(visualSmokeSource).toContain('verifyUtilityMenuVisualSmoke');
    expect(visualSmokeSource).toContain('verifyAuditVisualSmoke');
    expect(visualSmokeSource).toContain('verifyPrescriptionUploadMobileVisualSmoke');
    expect(visualSmokeSource).toContain('clinical-release-utility-menu');
    expect(visualSmokeSource).toContain('clinical-release-audit');
    expect(visualSmokeSource).toContain('clinical-release-prescription-upload-mobile');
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

  it('passes isolated critical and flow report paths in e2e-critical CI job', () => {
    const lanes = parseWorkflow(fs.readFileSync('.github/workflows/ci-cd.yml', 'utf8')).jobs[
      'e2e-critical'
    ];
    const critical = lanes.steps.find(step => step.run?.includes('npm run test:e2e:critical:ci'));
    expect(critical?.env).toMatchObject({
      PLAYWRIGHT_JSON_OUTPUT: 'reports/e2e/critical-playwright-report.json',
      E2E_FLOW_PLAYWRIGHT_JSON_OUTPUT: 'reports/e2e/flow-performance-playwright-report.json',
    });
  });

  it('keeps a focused clinical stability smoke for high-churn clinical flows', () => {
    const scripts = readPackageScripts();
    const clinicalStability = scripts['test:e2e:clinical-stability'];
    const emulatorCi = readEmulatorCiScript().replace(/\s+/g, ' ');

    expect(clinicalStability).toContain('authenticated-clinical-smoke.spec.ts');
    expect(clinicalStability).toContain('admit-edit-discharge-smoke.spec.ts');
    expect(clinicalStability).toContain('census-persistence-reload.spec.ts');
    expect(clinicalStability).toContain('sync-conflict-resolution.spec.ts');
    expect(clinicalStability).toContain('clinical-document-ai-import.spec.ts');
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
