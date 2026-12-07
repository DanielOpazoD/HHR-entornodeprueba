import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyCiScope, fetchPullRequestFiles } from '../resolve-ci-scope.mjs';

test('runs full CI scope on push events regardless of changed files', () => {
  assert.deepEqual(classifyCiScope({ eventName: 'push', changedFiles: ['docs/README.md'] }), {
    docsOnly: false,
    runDicom: true,
    runPerf: true,
    reason: 'event:push',
  });
});

test('marks pure docs/markdown pull requests as docsOnly', () => {
  assert.deepEqual(
    classifyCiScope({
      eventName: 'pull_request',
      changedFiles: ['docs/RUNBOOK_INDEX.md', 'CONTRIBUTING.md', 'docs/architecture/c4/README.md'],
    }),
    {
      docsOnly: true,
      runDicom: false,
      runPerf: false,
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
    'vite.config.ts',
  ]) {
    const scope = classifyCiScope({ eventName: 'pull_request', changedFiles: [file] });
    assert.equal(scope.runPerf, true, `expected runPerf=true for ${file}`);
  }
});

test('enables both DICOM and perf gates when ci-cd workflow or lockfile changes', () => {
  for (const file of ['.github/workflows/ci-cd.yml', 'package.json', 'package-lock.json']) {
    const scope = classifyCiScope({ eventName: 'pull_request', changedFiles: [file] });
    assert.equal(scope.docsOnly, false, file);
    assert.equal(scope.runDicom, true, file);
    assert.equal(scope.runPerf, true, file);
  }
});

test('fails open to full CI scope when file list is empty or truncated', () => {
  assert.deepEqual(
    classifyCiScope({ eventName: 'pull_request', changedFiles: [], truncated: false }),
    {
      docsOnly: false,
      runDicom: true,
      runPerf: true,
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
