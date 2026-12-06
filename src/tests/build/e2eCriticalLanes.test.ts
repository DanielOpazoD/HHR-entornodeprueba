import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveConfiguredPlaywrightProjects } from '../../../playwright.config';
import { parseWorkflow, jobNeeds } from './workflowYamlTestSupport';

it('runs three isolated lanes and rejects any failed or absent lane before publishing evidence', () => {
  const { jobs } = parseWorkflow(fs.readFileSync('.github/workflows/ci-cd.yml', 'utf8'));
  expect(jobs['e2e-critical-lanes']?.strategy).toEqual({
    'fail-fast': false,
    matrix: { lane: ['1', '2', '3'] },
  });
  const aggregate = jobs['final-confidence-and-readiness'];
  expect(jobNeeds(aggregate)).toContain('e2e-critical-lanes');
  expect(aggregate.if).toContain('!cancelled()');
  const merge = aggregate.steps.find(step =>
    step.run?.includes('node scripts/merge-critical-e2e-lanes.mjs')
  );
  expect(merge?.run).toContain('test "$LANES_RESULT" = success');
  // Merged even when another family already failed, so lane diagnostics are uploaded.
  expect(merge?.if).toBe('${{ !cancelled() }}');
});

import { criticalLaneSpecs, CRITICAL_LANES } from '../../../scripts/criticalE2ELanes.mjs';
import {
  mergeCriticalLaneReports,
  selectLatestLaneArtifacts,
} from '../../../scripts/merge-critical-e2e-lanes.mjs';
import { buildRequiredCiSuites } from '../../../scripts/testExecutionManifestSupport.mjs';

const identity = { gitSha: 'a'.repeat(40), sourceFingerprint: 'synthetic', worktreeDirty: false };
const ci = { runId: '123', runAttempt: '1' };
const expected = buildRequiredCiSuites(process.cwd()).filter(suite => suite.kind === 'playwright');
const records = () =>
  expected.map(suite => ({
    schemaVersion: 1,
    suiteId: suite.suiteId,
    kind: 'playwright',
    mode: 'execution',
    identity,
    sourceUnchanged: true,
    ci: { ...ci, job: suite.job },
    command: ['npm', 'run', suite.script, ...suite.args],
    exitCode: 0,
    report: {
      suites: suite.files.map((file: string) => ({
        file,
        specs: [
          {
            id: file,
            file,
            title: 'synthetic case',
            tests: [
              {
                projectName: 'chromium',
                status: 'expected',
                results: [{ status: 'passed', duration: 10 }],
              },
            ],
          },
        ],
      })),
      errors: [],
      stats: { expected: suite.files.length, unexpected: 0, flaky: 0, skipped: 0, duration: 10 },
    },
  }));

it('preserves the canonical file selection once and retains original case results in the union', () => {
  const files = CRITICAL_LANES.flatMap(lane => criticalLaneSpecs(lane));
  expect(new Set(files).size).toBe(20);
  expect(files).toHaveLength(20);
  const report = mergeCriticalLaneReports({ records: records(), identity, ci, expected });
  expect(report.suites).toHaveLength(20);
  expect(report.stats.expected).toBe(20);
});

it.each([
  {
    case: 'run 43730132130 after re-running only lane 3',
    names: [
      'e2e-critical-emulator-artifacts',
      'e2e-critical-lane-2-3',
      'e2e-critical-lane-1-1',
      'e2e-critical-lane-1-2',
    ],
    current: '2',
    chosen: ['e2e-critical-lane-1-1', 'e2e-critical-lane-1-2', 'e2e-critical-lane-2-3'],
  },
  {
    case: 'a newer attempt of a lane over an older one, in any order',
    names: [
      'e2e-critical-lane-3-2',
      'e2e-critical-lane-1-2',
      'e2e-critical-lane-1-3',
      'e2e-critical-lane-1-1',
      'e2e-critical-lane-2-3',
      'e2e-critical-lane-10-1',
    ],
    current: '10',
    chosen: ['e2e-critical-lane-10-1', 'e2e-critical-lane-3-2', 'e2e-critical-lane-2-3'],
  },
])('takes each lane from its newest attempt: $case', ({ names, current, chosen }) => {
  expect(
    selectLatestLaneArtifacts(names, CRITICAL_LANES, current).map(artifact => artifact.name)
  ).toEqual(chosen);
});

it.each([
  {
    case: 'a lane with no evidence in any attempt',
    names: ['e2e-critical-lane-1-1', 'e2e-critical-lane-2-3', 'e2e-critical-lane-2-1x'],
    current: '2',
    error: 'Lane 2 has no evidence in this run',
  },
  {
    case: 'an artifact newer than the current attempt',
    names: ['e2e-critical-lane-1-1', 'e2e-critical-lane-1-2', 'e2e-critical-lane-3-3'],
    current: '2',
    error: 'e2e-critical-lane-3-3 is newer than the current attempt',
  },
  {
    case: 'an unknown current attempt',
    names: ['e2e-critical-lane-1-1', 'e2e-critical-lane-1-2', 'e2e-critical-lane-1-3'],
    current: undefined,
    error: 'Invalid current run attempt',
  },
])('rejects $case', ({ names, current, error }) => {
  expect(() => selectLatestLaneArtifacts(names, CRITICAL_LANES, current)).toThrow(error);
});

it.each([
  'missing',
  'duplicate',
  'producer',
  'attempt',
  'run',
  'source',
  'arguments',
  'case-failure',
  'file-missing',
])('rejects invalid original lane evidence: %s', kind => {
  const inputs = records();
  const first = inputs[0];
  if (kind === 'missing') inputs.shift();
  if (kind === 'duplicate') inputs.push(first);
  if (kind === 'producer') first.ci.job = 'final-confidence-and-readiness';
  if (kind === 'attempt') first.ci.runAttempt = '2';
  if (kind === 'run') first.ci.runId = '456';
  if (kind === 'source') first.identity = { ...identity, gitSha: 'b'.repeat(40) };
  if (kind === 'arguments') first.command.push('--grep=some');
  if (kind === 'case-failure') first.exitCode = 1;
  if (kind === 'file-missing') first.report.suites.pop();
  expect(() => mergeCriticalLaneReports({ records: inputs, identity, ci, expected })).toThrow();
});

it('preserves execution and performance artifact names and extraction paths for all consumers', () => {
  const { jobs } = parseWorkflow(fs.readFileSync('.github/workflows/ci-cd.yml', 'utf8'));
  const aggregate = jobs['final-confidence-and-readiness'];
  const at = (match: (step: (typeof aggregate.steps)[number]) => boolean) =>
    aggregate.steps.findIndex(match);
  // The merge writes critical, flow and CUDYR evidence where the manifest reads it, in the
  // same job; the E2E diagnostics artifact keeps those merged files.
  const merge = at(step => Boolean(step.run?.includes('merge-critical-e2e-lanes.mjs')));
  const manifest = at(step =>
    Boolean(step.run?.includes('npm run report:test-execution-manifest'))
  );
  expect(merge).toBeGreaterThan(-1);
  expect(manifest).toBeGreaterThan(merge);
  const diagnostics = aggregate.steps.find(
    step => step.with?.name === 'e2e-critical-emulator-artifacts'
  );
  const diagnosticPaths = String(diagnostics?.with?.path).trim().split('\n');
  expect(diagnosticPaths).toEqual([
    'reports/e2e/**',
    '!reports/e2e/preview-blobs/**',
    '!reports/e2e/preview-bootstrap/**',
    'reports/execution/critical.evidence.json',
    'reports/execution/flow.evidence.json',
    'reports/execution/cudyr.evidence.json',
  ]);
  const evidence = aggregate.steps.find(step => step.with?.pattern === 'test-execution-evidence-*');
  expect(evidence?.with).toEqual({
    pattern: 'test-execution-evidence-*',
    path: 'reports/execution',
    'merge-multiple': true,
  });
  expect(aggregate.steps.indexOf(evidence!)).toBeGreaterThan(merge);
  expect(aggregate.steps.indexOf(evidence!)).toBeLessThan(manifest);
  expect(jobs['e2e-critical-lanes'].strategy?.matrix.lane).toEqual([...CRITICAL_LANES]);
  const laneUpload = jobs['e2e-critical-lanes'].steps.find(
    step => step.with?.name === 'e2e-critical-lane-${{ github.run_attempt }}-${{ matrix.lane }}'
  );
  expect(laneUpload?.if).toBe('always()');
  expect(String(laneUpload?.with?.path)).toContain('reports/e2e/**');
  expect(String(laneUpload?.with?.path)).toContain('reports/execution/**');
  // One folder per artifact of every attempt, so the merge can pick each lane's newest.
  const laneDownload = aggregate.steps.find(step => step.with?.pattern === 'e2e-critical-lane-*');
  expect(laneDownload?.uses).toContain('actions/download-artifact@');
  expect(laneDownload?.with).toEqual({
    pattern: 'e2e-critical-lane-*',
    path: 'reports/critical-lanes',
  });
  const performance = aggregate.steps.find(step => step.with?.name === 'flow-performance-evidence');
  expect(String(performance?.with?.path).trim().split('\n')).toEqual([
    'reports/e2e/flow-performance-budget.json',
    'reports/e2e/flow-performance-budget-summary.json',
    'reports/e2e/flow-performance-budget.md',
    'reports/e2e/flow-performance-playwright-report.json',
  ]);
  const postmerge = jobs['postmerge-evidence'];
  expect(jobNeeds(postmerge)).toContain('final-confidence-and-readiness');
  const download = postmerge.steps.find(step => step.with?.name === 'flow-performance-evidence');
  expect(download?.with?.path).toBe('reports/e2e');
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

  const readCriticalWorkflowJob = () =>
    parseWorkflow(fs.readFileSync(path.join(process.cwd(), '.github/workflows/ci-cd.yml'), 'utf8'))
      .jobs['final-confidence-and-readiness'];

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
    expect(script).toContain('--report "\\$E2E_FLOW_PLAYWRIGHT_JSON_OUTPUT"');
    expect(script.indexOf('npm run check:flow-performance-budget')).toBeGreaterThan(performanceRun);
  });

  it('reads operational metrics explicitly from the preserved critical report', () => {
    const { steps } = readCriticalWorkflowJob();
    const lanes = parseWorkflow(fs.readFileSync('.github/workflows/ci-cd.yml', 'utf8')).jobs[
      'e2e-critical-lanes'
    ];
    const critical = lanes.steps.find(step => step.run?.includes('npm run test:e2e:critical:ci'));
    expect(critical?.env).toMatchObject({
      PLAYWRIGHT_JSON_OUTPUT: 'reports/e2e/critical-playwright-report.json',
      E2E_FLOW_PLAYWRIGHT_JSON_OUTPUT: 'reports/e2e/flow-performance-playwright-report.json',
    });
    const metrics = steps.filter(step => step.run?.includes('report-e2e-operational-metrics.mjs'));
    expect(metrics).toHaveLength(1);
    expect(metrics[0]).toMatchObject({
      if: 'always()',
      run: 'node scripts/report-e2e-operational-metrics.mjs reports/e2e/critical-playwright-report.json --enforce',
    });
    expect(metrics[0]).not.toHaveProperty('continue-on-error');
    const artifacts = steps.find(step => step.with?.name === 'e2e-critical-emulator-artifacts');
    expect(artifacts?.if).toBe('always()');
    expect(String(artifacts?.with?.path).split('\n')).toContain('reports/e2e/**');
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
