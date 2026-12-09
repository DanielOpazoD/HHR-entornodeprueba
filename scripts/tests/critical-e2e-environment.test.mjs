import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { buildCriticalE2EEnvironment } from '../config/criticalE2EEnvironment.mjs';

const wrapper = 'scripts/config/criticalE2EEnvironment.mjs';

describe('critical E2E environment', () => {
  it('replaces frontend configuration without mutating the parent environment', () => {
    const parent = {
      PATH: '/test/bin',
      FIRESTORE_EMULATOR_HOST: '127.0.0.1:18081',
      VITE_FIREBASE_PROJECT_ID: 'personal-project',
      VITE_FIREBASE_API_KEY_B64: 'personal-encoded-key',
      VITE_GOOGLE_SIGN_IN_CLIENT_ID: 'personal-client',
      VITE_UNEXPECTED_FLAG: 'true',
    };
    const before = { ...parent };
    const env = buildCriticalE2EEnvironment(parent);
    assert.equal(env.PATH, '/test/bin');
    assert.equal(env.VITE_E2E_MODE, 'true');
    assert.equal(env.VITE_FIREBASE_PROJECT_ID, 'demo-hhr-e2e');
    assert.equal(env.VITE_FIRESTORE_EMULATOR_HOST, '127.0.0.1:18081');
    assert.equal(env.VITE_GOOGLE_SIGN_IN_CLIENT_ID, '');
    assert.equal(env.VITE_FIREBASE_API_KEY_B64, '');
    assert.equal(env.VITE_UNEXPECTED_FLAG, '');
    assert.deepEqual(parent, before);
  });

  it('ignores an inherited frontend emulator endpoint without a runner override', () => {
    const env = buildCriticalE2EEnvironment({ VITE_FIRESTORE_EMULATOR_HOST: 'localhost:19999' });
    assert.equal(env.VITE_FIRESTORE_EMULATOR_HOST, '127.0.0.1:8080');
  });

  it('supports the runner-owned Auth emulator and ignores frontend overrides', () => {
    assert.equal(
      buildCriticalE2EEnvironment({
        FIREBASE_AUTH_EMULATOR_HOST: 'localhost:19099',
        VITE_AUTH_EMULATOR_HOST: 'http://localhost:19999',
      }).VITE_AUTH_EMULATOR_HOST,
      'http://localhost:19099'
    );
    assert.equal(
      buildCriticalE2EEnvironment({
        VITE_AUTH_EMULATOR_HOST: 'http://localhost:19999',
      }).VITE_AUTH_EMULATOR_HOST,
      ''
    );
  });

  for (const host of [
    'example.invalid:19099',
    '127.0.0.1:0',
    'localhost:65536',
    'http://localhost:19099',
  ]) {
    it(`rejects an invalid runner-owned Auth endpoint: ${host}`, () => {
      assert.throws(
        () => buildCriticalE2EEnvironment({ FIREBASE_AUTH_EMULATOR_HOST: host }),
        /loopback/
      );
    });
  }

  for (const host of [
    'example.invalid:8080',
    '127.0.0.1:0',
    'localhost:65536',
    'https://localhost:8080',
  ]) {
    it(`rejects a non-local or invalid emulator endpoint: ${host}`, () => {
      assert.throws(
        () => buildCriticalE2EEnvironment({ FIRESTORE_EMULATOR_HOST: host }),
        /loopback/
      );
    });
  }

  it('uses the same isolated environment for commands and preserves their exit status', () => {
    const env = {
      ...process.env,
      FIRESTORE_EMULATOR_HOST: 'localhost:18081',
      VITE_UNEXPECTED_FLAG: 'true',
    };
    const output = execFileSync(
      process.execPath,
      [
        wrapper,
        process.execPath,
        '-e',
        'console.log(JSON.stringify({project:process.env.VITE_FIREBASE_PROJECT_ID,extra:process.env.VITE_UNEXPECTED_FLAG,host:process.env.VITE_FIRESTORE_EMULATOR_HOST}))',
      ],
      { env, encoding: 'utf8' }
    );
    assert.deepEqual(JSON.parse(output), {
      project: 'demo-hhr-e2e',
      host: 'localhost:18081',
      extra: '',
    });
    const failure = spawnSync(
      process.execPath,
      [wrapper, process.execPath, '-e', 'process.exit(7)'],
      { env }
    );
    assert.equal(failure.status, 7);
  });
});
