import fs from 'node:fs';
import { expect, it } from 'vitest';
import { parse } from 'yaml';
import { parseWorkflow, type WorkflowJob } from './workflowYamlTestSupport';

const workflow = fs.readFileSync('.github/workflows/ci-cd.yml', 'utf8');
const nightlyWorkflowFiles = [
  '.github/workflows/nightly-test-runtime.yml',
  '.github/workflows/nightly-census-visual.yml',
];
const setupActionRef = './.github/actions/setup-ci-dependencies';
const actionPath = '.github/actions/setup-ci-dependencies/action.yml';
const action = parse(fs.readFileSync(actionPath, 'utf8'));

const isExplicitlyDisabledSaveCache = (value: unknown): boolean =>
  value === undefined || value === false || value === 'false';

const isContinueOnErrorDisabled = (value: unknown): boolean =>
  value === undefined || value === false;

const saveCacheEntries = (stepWith?: Record<string, unknown>) =>
  Object.entries(stepWith ?? {}).filter(([key]) => key.toLowerCase() === 'save-cache');

const hasOnlyDisabledSaveCache = (stepWith?: Record<string, unknown>): boolean =>
  saveCacheEntries(stepWith).every(([, value]) => isExplicitlyDisabledSaveCache(value));

const runsNpmCi = (script?: string): boolean => {
  if (!script) return false;
  const unwrapped = script.replace(/\\\r?\n/g, ' ');
  return unwrapped.split(/[\n;&|()]+/).some(segment => {
    const trimmed = segment.trim();
    if (!trimmed || trimmed.startsWith('#')) return false;
    return /^(?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)*npm(?:\.cmd)?\s+(?:-[\w-]+(?:=\S+)?\s+)*(?:ci|clean-install|cleanInstall|ic|cit|sit|install-clean|isntall-clean|install-ci-test)(?:\s|$)/.test(
      trimmed
    );
  });
};

const setupDependencySteps = (job: WorkflowJob) =>
  job.steps.filter(step => step.uses === setupActionRef);

const mayWriteCache = (job: WorkflowJob): boolean =>
  setupDependencySteps(job).some(step => !hasOnlyDisabledSaveCache(step.with));

type Step = {
  name?: string;
  id?: string;
  uses?: string;
  run?: string;
  if?: string;
  'continue-on-error'?: boolean;
  with?: Record<string, string>;
};
const steps: Step[] = action.runs.steps;

it('only skips a clean install after an exact, successful dependency restore', () => {
  const restore = steps.find(step => step.id === 'dependencies')!;
  const install = steps.find(step => step.run === 'npm ci')!;
  const image = steps.find(step => step.id === 'image')!;
  expect(image.run).toContain('${ImageOS:?}');
  expect(image.run).toContain('${ImageVersion:?}');
  expect(image.if).toBeUndefined();
  expect(isContinueOnErrorDisabled(image['continue-on-error'])).toBe(true);
  expect(steps.indexOf(image)).toBeLessThan(steps.indexOf(restore));
  expect(restore.if).toBeUndefined();
  expect(restore.uses).toMatch(/^actions\/cache\/restore@/);
  expect(restore.with?.path).toBe('node_modules');
  expect(restore.with).not.toHaveProperty('restore-keys');
  for (const input of [
    'steps.image.outputs.version',
    'runner.os',
    'runner.arch',
    'steps.node.outputs.node-version',
    'package.json',
    'package-lock.json',
    '.npmrc',
    actionPath,
  ]) {
    expect(restore.with?.key).toContain(input);
  }
  expect(install.if).toBe(
    "steps.dependencies.outputs.cache-hit != 'true' || steps.dependencies.outcome != 'success'"
  );
  expect(isContinueOnErrorDisabled(install['continue-on-error'])).toBe(true);
  // Cache outages may fall back, but installation errors must still fail the job.
  expect(restore['continue-on-error']).toBe(true);
  expect(steps.indexOf(restore)).toBeLessThan(steps.indexOf(install));
});

it('publishes only the pristine installation, before the calling job runs checks', () => {
  const save = steps.find(step => step.uses?.startsWith('actions/cache/save@'))!;
  expect(save.if).toBe(
    "inputs.save-cache == 'true' && steps.dependencies.outputs.cache-hit != 'true'"
  );
  expect(action.inputs['save-cache'].default).toBe('false');
  expect(save.with).toEqual({
    path: 'node_modules',
    key: '${{ steps.dependencies.outputs.cache-primary-key }}',
  });
  expect(save['continue-on-error']).toBe(true);
  expect(steps.indexOf(save)).toBeGreaterThan(steps.findIndex(step => step.run === 'npm ci'));
});

it('reuses exact dependencies across compatible jobs with one cache writer per runner image', () => {
  const { jobs } = parseWorkflow(workflow);
  const reusable = Object.entries(jobs).filter(([, job]) => setupDependencySteps(job).length > 0);
  expect(reusable.length).toBeGreaterThan(0);
  const writers = reusable.filter(([, job]) => mayWriteCache(job));
  const imageOf = (job: WorkflowJob) => String(job['runs-on']);
  const consumerImages = new Set(reusable.map(([, job]) => imageOf(job)));
  expect([...consumerImages].sort()).toEqual(['ubuntu-24.04', 'ubuntu-latest']);
  for (const image of consumerImages) {
    expect(
      writers.filter(([, job]) => imageOf(job) === image).map(([name]) => name),
      `pristine writers for ${image}`
    ).toHaveLength(1);
  }
  expect(writers.map(([name]) => name).sort()).toEqual(['quality-static', 'rules-emulator']);
  const qualitySetup = setupDependencySteps(jobs['quality-static'])[0];
  expect(qualitySetup?.if).toBeUndefined();
  expect(qualitySetup?.with).toEqual({
    'save-cache': "${{ matrix.check == 'lint' && 'true' || 'false' }}",
  });
  const rulesEmulatorSetup = setupDependencySteps(jobs['rules-emulator'])[0];
  expect(rulesEmulatorSetup?.if).toBeUndefined();
  expect(rulesEmulatorSetup?.with).toEqual({
    'save-cache': 'true',
  });
  for (const [jobName, job] of reusable) {
    expect(isContinueOnErrorDisabled(Reflect.get(job, 'continue-on-error')), jobName).toBe(true);
    expect(setupDependencySteps(job), jobName).toHaveLength(1);
    const setupIndex = job.steps.findIndex(step => step.uses === setupActionRef);
    expect(isContinueOnErrorDisabled(job.steps[setupIndex]['continue-on-error']), jobName).toBe(
      true
    );
    const checkoutIndex = job.steps.findIndex(step => /^actions\/checkout@/i.test(step.uses ?? ''));
    const firstCommandIndex = job.steps.findIndex(step =>
      /\b(?:npm|npx|node)\b/.test(step.run ?? '')
    );
    expect(checkoutIndex, jobName).toBeGreaterThanOrEqual(0);
    expect(setupIndex, jobName).toBeGreaterThan(checkoutIndex);
    expect(firstCommandIndex, jobName).toBeGreaterThan(setupIndex);
    expect(
      job.steps.some(step => runsNpmCi(step.run)),
      jobName
    ).toBe(false);
  }
});

it('publishes and reuses the exact ubuntu-24.04 dependency cache across nightly main workflows', () => {
  const nightlyJobs = nightlyWorkflowFiles.flatMap(file => {
    const text = fs.readFileSync(file, 'utf8');
    const raw = parse(text) as { on?: { schedule?: Array<{ cron?: string }> } };
    const schedule = raw.on?.schedule;
    expect(Array.isArray(schedule) && schedule.length > 0, `${file} schedule trigger`).toBe(true);
    for (const entry of schedule ?? []) {
      expect(typeof entry.cron === 'string' && entry.cron.trim().length > 0, `${file} cron`).toBe(
        true
      );
    }
    return Object.entries(parseWorkflow(text).jobs).map(([jobName, job]) => ({
      file,
      jobName,
      job,
    }));
  });

  expect(nightlyJobs.map(entry => entry.jobName).sort()).toEqual([
    'nightly-census-visual',
    'nightly-runtime-governance',
    'nightly-sync-model',
  ]);

  const writers = nightlyJobs.filter(({ job }) => mayWriteCache(job));
  expect(writers.map(entry => entry.jobName)).toEqual(['nightly-sync-model']);
  const nightlyPublisherSetup = setupDependencySteps(writers[0].job)[0];
  expect(nightlyPublisherSetup?.if).toBeUndefined();
  expect(nightlyPublisherSetup?.with).toEqual({
    'save-cache': 'true',
  });

  for (const { file, jobName, job } of nightlyJobs) {
    const label = `${file}#${jobName}`;
    expect(String(job['runs-on']), label).toBe('ubuntu-24.04');
    // Every nightly job must stay active on scheduled runs, never gated off to workflow_dispatch.
    expect(job.if, label).toBeUndefined();
    expect(isContinueOnErrorDisabled(Reflect.get(job, 'continue-on-error')), label).toBe(true);
    expect(setupDependencySteps(job), label).toHaveLength(1);
    const setupIndex = job.steps.findIndex(step => step.uses === setupActionRef);
    expect(setupIndex, label).toBeGreaterThanOrEqual(0);
    expect(job.steps[setupIndex].if, label).toBeUndefined();
    expect(isContinueOnErrorDisabled(job.steps[setupIndex]['continue-on-error']), label).toBe(true);
    if (jobName !== 'nightly-sync-model') {
      expect(
        hasOnlyDisabledSaveCache(job.steps[setupIndex].with),
        `${label} must not save cache`
      ).toBe(true);
    }
    const checkoutIndex = job.steps.findIndex(step => /^actions\/checkout@/i.test(step.uses ?? ''));
    expect(checkoutIndex, label).toBeGreaterThanOrEqual(0);
    expect(setupIndex, label).toBeGreaterThan(checkoutIndex);
    const firstDependentIndex = job.steps.findIndex(
      step =>
        /\b(?:npm|npx|node)\b/.test(step.run ?? '') ||
        step.uses === './.github/actions/setup-ci-chromium' ||
        step.uses === './.github/actions/setup-ci-firestore-emulator'
    );
    expect(firstDependentIndex, label).toBeGreaterThan(setupIndex);
    expect(
      job.steps.some(step => runsNpmCi(step.run)),
      label
    ).toBe(false);
    expect(
      job.steps.some(step => /^actions\/setup-node@/i.test(step.uses ?? '')),
      label
    ).toBe(false);
  }
});

it('runs independent validation jobs directly in parallel without a producer barrier', () => {
  const { jobs } = parseWorkflow(workflow);
  const independent = [
    'quality-static',
    'quality-checks',
    'unit',
    'clinical-sync',
    'rules-emulator',
    'emulator-ui',
    'accounts-emulator',
    'e2e-critical',
    'build',
    'census-startup-performance',
  ];
  for (const name of independent) {
    expect(jobs[name].needs, name).toBeUndefined();
  }
  expect(steps.find(step => step.id === 'node')?.with?.['node-version']).toBe('22');
});

it('restores npm downloads only when an exact installed dependency restore cannot be used', () => {
  const activate = steps.find(step => step.id === 'node')!;
  const restore = steps.find(step => step.id === 'dependencies')!;
  const downloads = steps.find(
    step => step.name === 'Restore npm downloads for a clean installation'
  )!;
  const install = steps.find(step => step.run === 'npm ci')!;
  expect(activate.if).toBeUndefined();
  expect(activate.with).not.toHaveProperty('cache');
  expect(isContinueOnErrorDisabled(activate['continue-on-error'])).toBe(true);
  expect(downloads.if).toBe(install.if);
  expect(downloads.with).toEqual({
    'node-version': '${{ steps.node.outputs.node-version }}',
    cache: 'npm',
  });
  expect(downloads['continue-on-error']).toBe(true);
  expect(steps.indexOf(downloads)).toBeGreaterThan(steps.indexOf(restore));
  expect(steps.indexOf(downloads)).toBeLessThan(steps.indexOf(install));
  expect(isContinueOnErrorDisabled(install['continue-on-error'])).toBe(true);
});

it('detects npm ci variants without rejecting npm run scripts containing ci', () => {
  for (const script of [
    'npm ci',
    'npm ci --no-audit --no-fund',
    'set -e\n  npm ci\n',
    'npm \\\n  ci',
    'npm clean-install',
    'npm ic',
    'npm install-clean',
    'npm cleanInstall',
    'CI=true npm --no-audit --no-fund ci',
  ]) {
    expect(runsNpmCi(script), script).toBe(true);
  }

  for (const script of [
    'npm --silent run ci:preview-smoke:built',
    'npm run ci:verify',
    'npm run test:e2e:census-visual:ci',
    'echo "npm ci"',
    '# npm ci\nnpm run build',
  ]) {
    expect(runsNpmCi(script), script).toBe(false);
  }
});
