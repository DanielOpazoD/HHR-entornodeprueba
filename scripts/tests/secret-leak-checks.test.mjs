import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  findForbiddenTrackedPaths,
  findFunctionSourcesMissingLocalSecretIgnore,
  findSecretLeakFailuresForFile,
} from '../lib/secretLeakChecks.mjs';

const buildPrivateKeyFixture = () =>
  ['-----BEGIN ', 'PRIVATE KEY-----\\nabc\\n-----END ', 'PRIVATE KEY-----\\n'].join('');

describe('secretLeakChecks', () => {
  it('requires the local emulator secret to be excluded from Firebase uploads', () => {
    assert.deepEqual(
      findFunctionSourcesMissingLocalSecretIgnore({
        functions: [{ source: 'functions', codebase: 'default', ignore: ['node_modules'] }],
      }),
      ['default']
    );
    assert.deepEqual(findFunctionSourcesMissingLocalSecretIgnore({ functions: { ignore: [] } }), [
      'functions',
    ]);
    assert.deepEqual(
      findFunctionSourcesMissingLocalSecretIgnore({
        functions: [
          { source: 'functions', codebase: 'default', ignore: ['node_modules', '.secret.local'] },
        ],
      }),
      []
    );
  });

  it('flags forbidden tracked credential filenames', () => {
    assert.deepEqual(findForbiddenTrackedPaths(['functions/llave-beta.json']), [
      'functions/llave-beta.json',
    ]);
    assert.deepEqual(findForbiddenTrackedPaths(['functions/firebase-adminsdk-prod.json']), [
      'functions/firebase-adminsdk-prod.json',
    ]);
    assert.deepEqual(findForbiddenTrackedPaths(['functions/.secret.local']), [
      'functions/.secret.local',
    ]);
  });

  it('flags Google Cloud service account JSON payloads', () => {
    const failures = findSecretLeakFailuresForFile({
      file: 'secrets/dev.json',
      content: JSON.stringify(
        {
          type: 'service_account',
          private_key: buildPrivateKeyFixture(),
          client_email: 'firebase-adminsdk@test-project.iam.gserviceaccount.com',
        },
        null,
        2
      ),
    });

    const ids = failures.map(failure => failure.check.id);
    assert.ok(ids.includes('tracked-gcp-service-account-json'));
    assert.ok(ids.includes('tracked-private-key-material'));
  });

  it('flags standalone private key material even outside service account JSON', () => {
    const failures = findSecretLeakFailuresForFile({
      file: 'notes.txt',
      content: `temporary key\\n${buildPrivateKeyFixture()}`,
    });

    assert.ok(failures.map(failure => failure.check.id).includes('tracked-private-key-material'));
  });

  it('does not flag the detector implementation for its own private-key regex literal', () => {
    const failures = findSecretLeakFailuresForFile({
      file: 'scripts/lib/secretLeakChecks.mjs',
      content: 'hasPattern(content, /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/)',
    });

    assert.deepEqual(failures, []);
  });

  it('flags hardcoded Firebase web configuration inside source files', () => {
    const failures = findSecretLeakFailuresForFile({
      file: 'src/config/firebaseConfig.ts',
      content: [
        'const config = {',
        "  apiKey: 'AIzaSyB0MKYu-efNbYEZnyTy7KHqWVQvBVwozwM',",
        "  projectId: 'hospital-hanga-roa',",
        "  appId: '1:955583524000:web:78384874fe6c4a08d82dc5',",
        '};',
      ].join('\n'),
    });

    assert.ok(
      failures.map(failure => failure.check.id).includes('client-hardcoded-firebase-web-config')
    );
  });

  it('flags a developer-only key read outside the files that guard it', () => {
    const read = 'const key = import.meta.env.VITE_LOCAL_GEMINI_API_KEY;';
    const ids = file =>
      findSecretLeakFailuresForFile({ file, content: read }).map(failure => failure.check.id);

    assert.ok(
      ids('src/features/clinical-documents/services/cie10AISearch.ts').includes(
        'client-dev-only-env-outside-guarded-files'
      )
    );
    assert.ok(
      !ids('src/features/clinical-documents/services/aiProviderConfig.ts').includes(
        'client-dev-only-env-outside-guarded-files'
      )
    );
  });

  it('does not flag env-based configuration guidance', () => {
    const failures = findSecretLeakFailuresForFile({
      file: 'docs/RUNBOOK_SECRET_ROTATION.md',
      content: 'Configure service account credentials via environment secrets.',
    });

    assert.deepEqual(failures, []);
  });
});
