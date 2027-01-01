import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { parse as parseYaml } from 'yaml';
import {
  classifyCiScope,
  fetchPullRequestFiles,
  fetchPushCompareFiles,
  findReusablePullRequestRun,
  testedPullRequestStepName,
} from '../resolve-ci-scope.mjs';

test('scopes push events by changed paths and fails open when file list is truncated or empty', () => {
  assert.deepEqual(classifyCiScope({ eventName: 'push', changedFiles: ['docs/README.md'] }), {
    docsOnly: true,
    runDicom: false,
    runPerf: false,
    runAccounts: false,
    runExtension: false,
    runCudyr: false,
    reason: 'docs-only-push',
  });
  assert.deepEqual(
    classifyCiScope({
      eventName: 'push',
      changedFiles: ['docs/README.md', 'src/features/clinical-library/components/Library.tsx'],
    }),
    {
      docsOnly: false,
      runDicom: false,
      runPerf: false,
      runAccounts: false,
      runExtension: false,
      runCudyr: false,
      reason: 'scoped-push',
    }
  );
  assert.deepEqual(
    classifyCiScope({
      eventName: 'push',
      changedFiles: ['src/features/radiology/components/DicomViewer.tsx'],
    }),
    {
      docsOnly: false,
      runDicom: true,
      runPerf: false,
      runAccounts: false,
      runExtension: false,
      runCudyr: false,
      reason: 'scoped-push',
    }
  );
  assert.deepEqual(
    classifyCiScope({
      eventName: 'push',
      changedFiles: ['src/features/census/components/PatientRow.tsx'],
    }),
    {
      docsOnly: false,
      runDicom: false,
      runPerf: true,
      runAccounts: false,
      runExtension: false,
      runCudyr: false,
      reason: 'scoped-push',
    }
  );
  assert.deepEqual(
    classifyCiScope({ eventName: 'push', changedFiles: ['docs/README.md'], truncated: true }),
    {
      docsOnly: false,
      runDicom: true,
      runPerf: true,
      runAccounts: true,
      runExtension: true,
      runCudyr: true,
      reason: 'push-files-truncated',
    }
  );
  assert.deepEqual(classifyCiScope({ eventName: 'push', changedFiles: [] }), {
    docsOnly: false,
    runDicom: true,
    runPerf: true,
    runAccounts: true,
    runExtension: true,
    runCudyr: true,
    reason: 'push-files-unavailable',
  });
});

test('marks pure docs/markdown pull requests as docsOnly', () => {
  assert.deepEqual(
    classifyCiScope({
      eventName: 'pull_request',
      changedFiles: ['docs/RUNBOOK_INDEX.md', 'CONTRIBUTING.md', 'docs/FIREBASE_POLICY.md'],
    }),
    {
      docsOnly: true,
      runDicom: false,
      runPerf: false,
      runAccounts: false,
      runExtension: false,
      runCudyr: false,
      reason: 'docs-only-pr',
    }
  );
});

test('does not mark PR as docsOnly when any script or source file changes alongside docs', () => {
  assert.deepEqual(
    classifyCiScope({
      eventName: 'pull_request',
      changedFiles: ['docs/RUNBOOK_INDEX.md', 'scripts/check-operational-runbooks.mjs'],
    }),
    {
      docsOnly: false,
      runDicom: false,
      runPerf: false,
      runAccounts: false,
      runExtension: false,
      runCudyr: false,
      reason: 'scoped-pr',
    }
  );
});

test('scopes standalone apps/horas-extras changes out of the 15 clinical CI jobs', () => {
  assert.deepEqual(
    classifyCiScope({
      eventName: 'pull_request',
      changedFiles: [
        'apps/horas-extras/server/firestore.mjs',
        '.github/workflows/overtime-prototype.yml',
        'apps/horas-extras/README.md',
      ],
    }),
    {
      docsOnly: true,
      runDicom: false,
      runPerf: false,
      runAccounts: false,
      runExtension: false,
      runCudyr: false,
      reason: 'horas-extras-only-pr',
    }
  );
  assert.deepEqual(
    classifyCiScope({
      eventName: 'push',
      changedFiles: ['apps/horas-extras/src/App.jsx'],
    }),
    {
      docsOnly: true,
      runDicom: false,
      runPerf: false,
      runAccounts: false,
      runExtension: false,
      runCudyr: false,
      reason: 'horas-extras-only-push',
    }
  );
  assert.deepEqual(
    classifyCiScope({
      eventName: 'pull_request',
      changedFiles: [
        'apps/horas-extras/src/App.jsx',
        'src/features/clinical-library/components/Library.tsx',
      ],
    }),
    {
      docsOnly: false,
      runDicom: false,
      runPerf: false,
      runAccounts: false,
      runExtension: false,
      runCudyr: false,
      reason: 'scoped-pr',
    }
  );
});

test('enables DICOM lanes only when radiology, preview smoke, or build/workflow files change', () => {
  const radiologyScope = classifyCiScope({
    eventName: 'pull_request',
    changedFiles: ['src/features/radiology/components/DicomViewer.tsx'],
  });
  assert.equal(radiologyScope.runDicom, true);
  assert.equal(radiologyScope.runPerf, false);

  const unrelatedScope = classifyCiScope({
    eventName: 'pull_request',
    changedFiles: ['src/features/handoff/components/HandoffView.tsx'],
  });
  assert.equal(unrelatedScope.runDicom, false);
  assert.equal(unrelatedScope.runPerf, false);
});

test('enables census startup performance gate when census, shell, storage, or bundle config changes', () => {
  for (const file of [
    'src/features/census/components/PatientRow.tsx',
    'src/app-shell/bootstrap/AppContent.tsx',
    'src/services/storage/indexeddb/indexedDbCore.ts',
    'scripts/config/bundle-budget.json',
    'scripts/feature-dependency-matrix.json',
    'vite.config.ts',
  ]) {
    const scope = classifyCiScope({ eventName: 'pull_request', changedFiles: [file] });
    assert.equal(scope.runPerf, true, `expected runPerf=true for ${file}`);
  }
});

test('skips census startup performance gate for changes isolated to lazy census modals', () => {
  for (const file of [
    'src/features/census/components/exam-request/ExamRequestForm.tsx',
    'src/features/census/components/imaging-request/ImagingRequestDialog.tsx',
    'src/features/census/components/global-search/GlobalPatientSearchModal.tsx',
    'src/features/census/components/demographics/DemographicsModal.tsx',
  ]) {
    const prScope = classifyCiScope({ eventName: 'pull_request', changedFiles: [file] });
    assert.equal(prScope.runPerf, false, `expected PR runPerf=false for ${file}`);
    const pushScope = classifyCiScope({ eventName: 'push', changedFiles: [file] });
    assert.equal(pushScope.runPerf, false, `expected push runPerf=false for ${file}`);
  }
});

test('enables all scoped lanes when ci-cd workflow, scope classifier, or lockfile changes', () => {
  for (const file of [
    '.github/workflows/ci-cd.yml',
    'scripts/resolve-ci-scope.mjs',
    'package.json',
    'package-lock.json',
  ]) {
    const scope = classifyCiScope({ eventName: 'pull_request', changedFiles: [file] });
    assert.equal(scope.docsOnly, false, file);
    assert.equal(scope.runDicom, true, file);
    assert.equal(scope.runPerf, true, file);
    assert.equal(scope.runAccounts, true, file);
    assert.equal(scope.runExtension, true, file);
    assert.equal(scope.runCudyr, true, file);
  }
});

test('scopes accounts-emulator, extension smokes, and cudyr-flow independently by changed surface', () => {
  const accounts = classifyCiScope({
    eventName: 'pull_request',
    changedFiles: ['src/features/admin/components/NursingAccountsPanel.tsx'],
  });
  assert.equal(accounts.runAccounts, true);
  assert.equal(accounts.runExtension, false);
  assert.equal(accounts.runCudyr, false);

  const ext = classifyCiScope({
    eventName: 'pull_request',
    changedFiles: ['scripts/smoke-urgency-dau-login.mjs'],
  });
  assert.equal(ext.runExtension, true);
  assert.equal(ext.runAccounts, false);
  assert.equal(ext.runCudyr, false);

  const cudyr = classifyCiScope({
    eventName: 'pull_request',
    changedFiles: ['src/features/cudyr/components/CudyrView.tsx'],
  });
  assert.equal(cudyr.runCudyr, true);
  assert.equal(cudyr.runAccounts, false);
  assert.equal(cudyr.runExtension, false);

  const unrelated = classifyCiScope({
    eventName: 'pull_request',
    changedFiles: ['src/features/clinical-library/domain/libraryDocuments.ts'],
  });
  assert.equal(unrelated.runAccounts, false);
  assert.equal(unrelated.runExtension, false);
  assert.equal(unrelated.runCudyr, false);
});

test('triggers accounts, cudyr, and extension lanes on single-file shared dependency edits', () => {
  for (const file of [
    'src/hooks/useNursingSessionMonitor.ts',
    'src/hooks/controllers/authBootstrapController.ts',
    'src/config/queryCacheClearRegistry.ts',
    'src/components/layout/UserMenu.tsx',
    'src/services/storage/indexeddb/indexedDbCore.ts',
  ]) {
    const scope = classifyCiScope({ eventName: 'pull_request', changedFiles: [file] });
    assert.equal(scope.runAccounts, true, `expected runAccounts=true for ${file}`);
  }

  for (const file of [
    'functions/lib/daily-record/dailyRecordWriteAuthorityFunctions.js',
    'functions/lib/hospitalCalendarDay.js',
    'scripts/config/playwrightSharedBase.ts',
    'e2e/fixtures/auth.ts',
    'src/domain/evaluationScales/importedCudyr.ts',
    'src/services/exporters/excelUtils.ts',
  ]) {
    const scope = classifyCiScope({ eventName: 'pull_request', changedFiles: [file] });
    assert.equal(scope.runCudyr, true, `expected runCudyr=true for ${file}`);
  }

  const simScope = classifyCiScope({
    eventName: 'pull_request',
    changedFiles: ['src/tests/support/clinicalSyncSimulator/eloisaReaderPrototype.ts'],
  });
  assert.equal(simScope.runExtension, true);
});

test('fails open to full CI scope when file list is empty or truncated', () => {
  assert.deepEqual(
    classifyCiScope({ eventName: 'pull_request', changedFiles: [], truncated: false }),
    {
      docsOnly: false,
      runDicom: true,
      runPerf: true,
      runAccounts: true,
      runExtension: true,
      runCudyr: true,
      reason: 'pr-files-unavailable',
    }
  );
  assert.deepEqual(
    classifyCiScope({
      eventName: 'pull_request',
      changedFiles: ['docs/README.md'],
      truncated: true,
    }),
    {
      docsOnly: false,
      runDicom: true,
      runPerf: true,
      runAccounts: true,
      runExtension: true,
      runCudyr: true,
      reason: 'pr-files-truncated',
    }
  );
});

test('fetchPullRequestFiles collects filenames including rename previous_filename', async () => {
  const fetchImpl = async () => ({
    ok: true,
    json: async () => [
      { filename: 'docs/NEW.md', previous_filename: 'src/features/radiology/old.ts' },
    ],
  });
  const result = await fetchPullRequestFiles({
    repository: 'owner/repo',
    prNumber: '42',
    token: 'synthetic',
    fetchImpl,
  });
  assert.equal(result.truncated, false);
  assert.deepEqual(result.files, ['docs/NEW.md', 'src/features/radiology/old.ts']);
  const scope = classifyCiScope({
    eventName: 'pull_request',
    changedFiles: result.files,
    truncated: result.truncated,
  });
  assert.equal(scope.docsOnly, false);
  assert.equal(scope.runDicom, true);
});

test('fetchPushCompareFiles collects files and fails closed on zero SHA or truncated compare', async () => {
  const before = 'a'.repeat(40);
  const after = 'b'.repeat(40);
  const zero = '0'.repeat(40);

  const zeroResult = await fetchPushCompareFiles({
    repository: 'owner/repo',
    before: zero,
    after,
    token: 'synthetic',
    fetchImpl: async () => {
      throw new Error('should not fetch for zero SHA');
    },
  });
  assert.deepEqual(zeroResult, { files: [], truncated: true });

  const docsResult = await fetchPushCompareFiles({
    repository: 'owner/repo',
    before,
    after,
    token: 'synthetic',
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        files: [{ filename: 'docs/FIREBASE_POLICY.md', previous_filename: 'docs/OLD.md' }],
      }),
    }),
  });
  assert.equal(docsResult.truncated, false);
  assert.deepEqual(docsResult.files, ['docs/FIREBASE_POLICY.md', 'docs/OLD.md']);
  assert.equal(
    classifyCiScope({
      eventName: 'push',
      changedFiles: docsResult.files,
      truncated: docsResult.truncated,
    }).docsOnly,
    true
  );
});

// --- main pushes that inherit the merged pull request's green run ---------------------------

const MAIN = 'refs/heads/main';
const BEFORE = 'a'.repeat(40);
const MERGE = 'b'.repeat(40);
const HEAD = 'c'.repeat(40);
const TREE = 'd'.repeat(40);
const CI_PATH = '.github/workflows/ci-cd.yml';
const JOBS_ROUTE = '/actions/runs/900/attempts/2/jobs?per_page=100';

const greenJobs = ({ tested = 'Pull request #42 into main', summary = 'success' } = {}) => [
  {
    name: 'ci-scope',
    steps: [
      { name: 'Set up job', conclusion: 'success' },
      ...(tested ? [{ name: tested, conclusion: 'success' }] : []),
    ],
  },
  { name: 'ci-summary', conclusion: summary },
];

/** A GitHub API double: every route a merged, up-to-date, green pull request would answer. */
const mergedPullRequestApi = (overrides = {}) => {
  const routes = {
    [`/commits/${MERGE}/pulls?per_page=100`]: [
      {
        number: 42,
        merged_at: '2026-12-31T20:00:00Z',
        merge_commit_sha: MERGE,
        base: { ref: 'main' },
        head: { sha: HEAD },
      },
    ],
    [`/git/commits/${MERGE}`]: { tree: { sha: TREE } },
    [`/git/commits/${HEAD}`]: { tree: { sha: TREE } },
    [`/compare/${BEFORE}...${HEAD}`]: { behind_by: 0 },
    [`/actions/workflows/ci-cd.yml/runs?head_sha=${HEAD}&event=pull_request&per_page=100`]: {
      workflow_runs: [
        {
          id: 900,
          run_attempt: 2,
          head_sha: HEAD,
          event: 'pull_request',
          path: CI_PATH,
          status: 'completed',
          conclusion: 'success',
        },
      ],
    },
    '/actions/runs/900/attempts/2/jobs?per_page=100': { jobs: greenJobs() },
    ...overrides,
  };
  const requested = [];
  const fetchImpl = async url => {
    const route = url.replace('https://api.github.com/repos/owner/repo', '');
    requested.push(route);
    if (!(route in routes)) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => routes[route] };
  };
  return { fetchImpl, requested };
};

const decide = (overrides, input = {}) =>
  findReusablePullRequestRun({
    repository: 'owner/repo',
    ref: MAIN,
    before: BEFORE,
    sha: MERGE,
    token: 'synthetic',
    changedFiles: ['src/features/handoff/components/HandoffView.tsx'],
    fetchImpl: mergedPullRequestApi(overrides).fetchImpl,
    ...input,
  });

test('a main push inherits the green run of the pull request that tested its exact tree', async () => {
  assert.deepEqual(await decide(), {
    reuse: true,
    reason: 'pull-request-run-reused',
    pullRequest: 42,
    runId: 900,
    runAttempt: 2,
    tree: TREE,
  });
});

test('main runs in full whenever the pull request run did not test this tree or is not green', async () => {
  const runsRoute = `/actions/workflows/ci-cd.yml/runs?head_sha=${HEAD}&event=pull_request&per_page=100`;
  const run = extra => ({
    id: 900,
    run_attempt: 2,
    head_sha: HEAD,
    event: 'pull_request',
    path: CI_PATH,
    status: 'completed',
    conclusion: 'success',
    ...extra,
  });
  const cases = [
    ['no-single-merged-pull-request', { [`/commits/${MERGE}/pulls?per_page=100`]: [] }],
    [
      'no-single-merged-pull-request',
      {
        [`/commits/${MERGE}/pulls?per_page=100`]: [
          {
            number: 42,
            merged_at: null,
            merge_commit_sha: MERGE,
            base: { ref: 'main' },
            head: { sha: HEAD },
          },
        ],
      },
    ],
    [
      'no-single-merged-pull-request',
      {
        [`/commits/${MERGE}/pulls?per_page=100`]: [
          {
            number: 42,
            merged_at: '2026-12-31T20:00:00Z',
            merge_commit_sha: MERGE,
            base: { ref: 'develop' },
            head: { sha: HEAD },
          },
        ],
      },
    ],
    // The merge changed the content the pull request tested.
    ['tree-differs', { [`/git/commits/${HEAD}`]: { tree: { sha: 'e'.repeat(40) } } }],
    // The head did not contain the previous main tip, so GitHub tested a merge, not the head.
    ['pull-request-behind-main', { [`/compare/${BEFORE}...${HEAD}`]: { behind_by: 1 } }],
    ['pull-request-run-not-green', { [runsRoute]: { workflow_runs: [] } }],
    [
      'pull-request-run-not-green',
      { [runsRoute]: { workflow_runs: [run({ conclusion: 'failure' })] } },
    ],
    [
      'pull-request-run-not-green',
      { [runsRoute]: { workflow_runs: [run({ status: 'in_progress', conclusion: null })] } },
    ],
    // An older green run does not count once a newer run of the same head failed.
    [
      'pull-request-run-not-green',
      { [runsRoute]: { workflow_runs: [run(), run({ id: 901, conclusion: 'failure' })] } },
    ],
    // A green run of another workflow is not the CI gate.
    [
      'pull-request-run-not-green',
      { [runsRoute]: { workflow_runs: [run({ path: '.github/workflows/other.yml' })] } },
    ],
    [
      'pull-request-summary-not-green',
      { [JOBS_ROUTE]: { jobs: greenJobs({ summary: 'failure' }) } },
    ],
    ['pull-request-summary-not-green', { [JOBS_ROUTE]: { jobs: [greenJobs()[0]] } }],
    // The same head had a run for another target or pull request: it tested a different merge.
    [
      'pull-request-run-not-bound',
      { [JOBS_ROUTE]: { jobs: greenJobs({ tested: 'Pull request #42 into develop' }) } },
    ],
    [
      'pull-request-run-not-bound',
      { [JOBS_ROUTE]: { jobs: greenJobs({ tested: 'Pull request #43 into main' }) } },
    ],
    // A run from before the step existed cannot prove what it tested.
    ['pull-request-run-not-bound', { [JOBS_ROUTE]: { jobs: greenJobs({ tested: '' }) } }],
    ['pull-request-run-not-bound', { [JOBS_ROUTE]: { jobs: [] } }],
  ];
  for (const [reason, overrides] of cases) {
    assert.deepEqual(await decide(overrides), { reuse: false, reason }, reason);
  }
});

test('main runs in full without asking GitHub when the push cannot qualify', async () => {
  const neverFetch = async () => {
    throw new Error('must not call GitHub');
  };
  const cases = [
    ['not-main', { ref: 'refs/heads/develop' }],
    ['context-incomplete', { before: '0'.repeat(40) }],
    ['context-incomplete', { token: '' }],
    ['files-unavailable', { changedFiles: [] }],
    ['files-unavailable', { truncated: true }],
    // These change what CI installs or runs; main must rerun and republish its caches.
    ['ci-inputs-changed', { changedFiles: ['src/App.tsx', 'package-lock.json'] }],
    ['ci-inputs-changed', { changedFiles: ['package.json'] }],
    ['ci-inputs-changed', { changedFiles: ['.github/workflows/ci-cd.yml'] }],
    ['ci-inputs-changed', { changedFiles: ['.github/actions/setup-ci-chromium/action.yml'] }],
  ];
  for (const [reason, input] of cases) {
    assert.deepEqual(
      await decide({}, { ...input, fetchImpl: neverFetch }),
      { reuse: false, reason },
      reason
    );
  }
});

test('a GitHub lookup error is raised to the caller, which then runs main in full', async () => {
  await assert.rejects(
    decide({}, { fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }) }),
    /HTTP 503/
  );
});

// --- ci-summary accepts inherited gates only where the classifier allows them -----------------

const summaryScript = () => {
  const workflow = fs.readFileSync(
    new URL('../../.github/workflows/ci-cd.yml', import.meta.url),
    'utf8'
  );
  const start = workflow.indexOf("node -e '", workflow.indexOf('ci-strict-summary:'));
  const end = workflow.indexOf("\n          '\n", start);
  assert.ok(start > 0 && end > start, 'ci-summary script not found');
  return workflow.slice(start + "node -e '".length, end);
};

const HEAVY_JOBS = [
  'quality-static',
  'unit',
  'clinical-sync',
  'rules-emulator',
  'emulator-ui',
  'accounts-emulator',
  'e2e-critical',
  'build',
  'preview-smoke',
  'preview-smoke-dicom',
];

const runSummary = ({ results = {}, env = {} }) => {
  const needs = Object.fromEntries(
    ['scope', 'quality-checks', ...HEAVY_JOBS, 'census-startup-performance'].map(job => [
      job,
      { result: results[job] ?? 'success' },
    ])
  );
  return spawnSync(process.execPath, ['-e', summaryScript()], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      NEEDS_JSON: JSON.stringify(needs),
      DOCS_ONLY: 'false',
      RUN_DICOM: 'true',
      RUN_PERF: 'true',
      RUN_ACCOUNTS: 'true',
      REUSE_PR_RUN: 'false',
      REUSED_RUN: '',
      EVENT_NAME: 'push',
      REF: MAIN,
      ...env,
    },
  });
};

const skippedHeavy = Object.fromEntries(HEAVY_JOBS.map(job => [job, 'skipped']));
const inherited = { REUSE_PR_RUN: 'true', REUSED_RUN: `pr-42/run-900/attempt-2/tree-${TREE}` };

test('ci-summary passes a main push whose test gates were inherited', () => {
  const summary = runSummary({ results: skippedHeavy, env: inherited });
  assert.equal(summary.status, 0, summary.stderr);
  assert.match(summary.stdout, new RegExp(`inherited from pr-42/run-900/attempt-2/tree-${TREE}`));
});

test('ci-summary still fails when inherited gates are not legitimate', () => {
  const cases = [
    ['skipped gates without the classifier decision', { results: skippedHeavy, env: {} }],
    [
      'a pull request can never inherit',
      { results: skippedHeavy, env: { ...inherited, EVENT_NAME: 'pull_request' } },
    ],
    [
      'another branch can never inherit',
      { results: skippedHeavy, env: { ...inherited, REF: 'refs/heads/develop' } },
    ],
    [
      'the inherited run must be identified',
      { results: skippedHeavy, env: { ...inherited, REUSED_RUN: '' } },
    ],
    [
      'the main-only performance measurement must run when it is in scope',
      {
        results: { ...skippedHeavy, 'census-startup-performance': 'skipped' },
        env: inherited,
      },
    ],
    [
      'a gate that ran and failed is never forgiven',
      { results: { ...skippedHeavy, 'quality-checks': 'failure' }, env: inherited },
    ],
    [
      'a heavy gate that ran and failed is never forgiven',
      { results: { ...skippedHeavy, unit: 'failure' }, env: inherited },
    ],
  ];
  for (const [name, input] of cases) {
    const summary = runSummary(input);
    assert.equal(summary.status, 1, name);
    assert.match(summary.stderr, /Failed CI gate/, name);
  }
});

test('ci-summary keeps its ordinary behaviour for a full run', () => {
  assert.equal(runSummary({}).status, 0);
  assert.equal(runSummary({ results: { unit: 'failure' } }).status, 1);
  assert.equal(
    runSummary({
      results: { 'census-startup-performance': 'skipped' },
      env: { RUN_PERF: 'false' },
    }).status,
    0
  );
  assert.equal(
    runSummary({
      results: { 'accounts-emulator': 'skipped' },
      env: { RUN_ACCOUNTS: 'false' },
    }).status,
    0
  );
  assert.equal(
    runSummary({
      results: { 'accounts-emulator': 'skipped' },
      env: { RUN_ACCOUNTS: 'true' },
    }).status,
    1
  );
});

test('the workflow skips exactly the gates ci-summary may inherit', () => {
  const workflow = parseYaml(
    fs.readFileSync(new URL('../../.github/workflows/ci-cd.yml', import.meta.url), 'utf8')
  );
  const jobs = workflow.jobs;
  const idByNeed = {
    'quality-static': 'quality-static',
    unit: 'unit',
    'clinical-sync': 'clinical-sync',
    'rules-emulator': 'rules-emulator',
    'emulator-ui': 'emulator-ui',
    'accounts-emulator': 'accounts-emulator',
    'e2e-critical': 'e2e-critical',
    build: 'build',
    'preview-smoke': 'preview-smoke',
    'preview-smoke-dicom': 'preview-smoke-dicom',
  };
  for (const job of HEAVY_JOBS) {
    assert.match(
      String(jobs[idByNeed[job]].if),
      /needs\.scope\.outputs\.reuse_pr_run != 'true'/,
      `${job} must be skipped when main inherits the pull request run`
    );
  }
  for (const job of ['scope', 'quality-checks', 'census-startup-performance']) {
    assert.doesNotMatch(String(jobs[job].if ?? ''), /reuse_pr_run/, `${job} must always run`);
  }
  assert.deepEqual(
    [...jobs['ci-strict-summary'].needs].sort(),
    ['scope', 'quality-checks', ...HEAVY_JOBS, 'census-startup-performance'].sort()
  );
  assert.equal(jobs.scope.permissions.actions, 'read');
  // The step a later main push reads to know what this run tested.
  const tested = jobs.scope.steps[0];
  assert.equal(
    tested.name,
    testedPullRequestStepName('${{ github.event.pull_request.number }}', '${{ github.base_ref }}')
  );
  assert.equal(tested.if, "github.event_name == 'pull_request'");
  assert.equal(jobs.scope.name, 'ci-scope');
  assert.match(
    String(jobs['accounts-emulator'].if),
    /needs\.scope\.outputs\.run_accounts == 'true'/
  );
  const e2eSteps = jobs['e2e-critical'].steps;
  for (const name of [
    'Fetch pinned previous extension release',
    'Validate the packaged Rayen extension in Chromium',
    'Validate inline DAU login with synthetic API and production CSP',
    'Validate shared offscreen lifecycle in Chromium',
    'Validate extension upgrade with open tabs',
  ]) {
    const step = e2eSteps.find(entry => entry.name === name);
    assert.ok(step, `missing e2e-critical step: ${name}`);
    assert.match(String(step.if), /needs\.scope\.outputs\.run_extension == 'true'/, name);
  }
  const cudyrStep = e2eSteps.find(
    entry => entry.name === 'Run integrated CUDYR flow with a fresh Firestore emulator'
  );
  assert.ok(cudyrStep, 'missing CUDYR flow step');
  assert.match(String(cudyrStep.if), /needs\.scope\.outputs\.run_cudyr == 'true'/);
});
