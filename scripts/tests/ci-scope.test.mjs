import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyCiScope,
  fetchPullRequestFiles,
  fetchPushCompareFiles,
} from '../resolve-ci-scope.mjs';

test('scopes push events by changed paths and fails open when file list is truncated or empty', () => {
  assert.deepEqual(classifyCiScope({ eventName: 'push', changedFiles: ['docs/README.md'] }), {
    docsOnly: true,
    runDicom: false,
    runPerf: false,
    reason: 'docs-only-push',
  });
  assert.deepEqual(
    classifyCiScope({
      eventName: 'push',
      changedFiles: ['docs/README.md', 'src/features/handoff/components/HandoffView.tsx'],
    }),
    {
      docsOnly: false,
      runDicom: false,
      runPerf: false,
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
      reason: 'scoped-push',
    }
  );
  assert.deepEqual(
    classifyCiScope({ eventName: 'push', changedFiles: ['docs/README.md'], truncated: true }),
    {
      docsOnly: false,
      runDicom: true,
      runPerf: true,
      reason: 'push-files-truncated',
    }
  );
  assert.deepEqual(classifyCiScope({ eventName: 'push', changedFiles: [] }), {
    docsOnly: false,
    runDicom: true,
    runPerf: true,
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
      reason: 'horas-extras-only-push',
    }
  );
  assert.deepEqual(
    classifyCiScope({
      eventName: 'pull_request',
      changedFiles: [
        'apps/horas-extras/src/App.jsx',
        'src/features/handoff/components/HandoffView.tsx',
      ],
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

test('skips census startup performance gate for changes isolated to lazy census modals', () => {
  for (const file of [
    'src/features/census/components/exam-request/ExamRequestForm.tsx',
    'src/features/census/components/imaging-request/ImagingRequestDialog.tsx',
    'src/features/census/components/global-search/GlobalPatientSearchModal.tsx',
    'src/features/census/components/demographics/DemographicsModal.tsx',
    'src/features/census/components/bed-manager/BedManagerModal.tsx',
  ]) {
    const prScope = classifyCiScope({ eventName: 'pull_request', changedFiles: [file] });
    assert.equal(prScope.runPerf, false, `expected PR runPerf=false for ${file}`);
    const pushScope = classifyCiScope({ eventName: 'push', changedFiles: [file] });
    assert.equal(pushScope.runPerf, false, `expected push runPerf=false for ${file}`);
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
