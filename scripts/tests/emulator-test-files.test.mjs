import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { emulatorTestCommand, prepareFirestoreRules } from '../lib/emulatorTestFiles.mjs';

const sync = 'src/tests/emulator/cudyr-legacy-official.emulator.test.ts';
const ui = 'src/tests/emulator-ui/missingRemoteDay.emulator-ui.test.ts';

describe('focused emulator command', () => {
  it('selects each configuration and forwards options to both groups', () => {
    assert.equal(
      emulatorTestCommand([ui, sync, '--', '--maxWorkers=2']),
      `RUN_FIRESTORE_EMULATOR_TESTS=1 ./node_modules/.bin/vitest run -c vitest.emulator-ui.config.ts '${ui}' '--maxWorkers=2' && RUN_FIRESTORE_EMULATOR_TESTS=1 ./node_modules/.bin/vitest run -c vitest.emulator.config.ts '${sync}' '--maxWorkers=2'`
    );
  });

  it('normalizes absolute paths and groups files in one invocation per suite', () => {
    assert.equal(
      emulatorTestCommand([`${process.cwd()}/${sync}`, `./${sync}`]),
      `RUN_FIRESTORE_EMULATOR_TESTS=1 ./node_modules/.bin/vitest run -c vitest.emulator.config.ts '${sync}' '${sync}'`
    );
  });

  for (const files of [
    [],
    ['src/tests/hooks/no.test.ts'],
    ['src/tests/emulator/no.test.ts'],
    ['src/tests/emulator/../setup.ts'],
  ]) {
    it(`rejects missing or out-of-scope files: ${JSON.stringify(files)}`, () => {
      assert.throws(
        () => emulatorTestCommand(files),
        /src\/tests\/emulator\/ o src\/tests\/emulator-ui\//
      );
    });
  }

  it('preserves configured CI ports and isolates every listener in file mode', () => {
    const config = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), 'hhr-file-config-')),
      'firebase.json'
    );
    try {
      const generate = mode => {
        execFileSync('bash', [
          '-c',
          'source scripts/lib/firebase-emulator-ci.sh; write_firestore_emulator_config "$1" 127.0.0.1:18081 "$2"',
          '_',
          config,
          mode,
        ]);
        return JSON.parse(fs.readFileSync(config, 'utf8'));
      };
      const original = JSON.parse(fs.readFileSync('firebase.json', 'utf8'));
      assert.deepEqual(generate('').emulators, {
        ...original.emulators,
        firestore: { ...original.emulators.firestore, host: '127.0.0.1', port: 18081 },
      });
      const isolated = generate('isolated');
      assert.deepEqual(isolated.emulators.ui, { enabled: false });
      const ports = ['firestore', 'hub', 'logging'].map(name => isolated.emulators[name].port);
      assert.equal(new Set(ports).size, 3);
      for (const port of ports) {
        assert.ok(port >= 20000 && port <= 29999);
      }
      assert.equal(isolated.firestore.rules, path.resolve('firestore.rules'));
    } finally {
      fs.unlinkSync(config);
      fs.rmdirSync(path.dirname(config));
    }
  });

  it('runs the unchanged CI command under nounset and cleans up after child failure', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hhr-file-exec-'));
    const runner = path.join(dir, 'firebase');
    fs.writeFileSync(runner, '#!/bin/sh\nprintf "%s\\n" "$@"\nexit 7\n', { mode: 0o755 });
    try {
      const result = spawnSync(
        'bash',
        [
          '-euc',
          'source scripts/lib/firebase-emulator-ci.sh; runner="$1"; resolve_local_firebasetools() { printf "%s" "$runner"; }; run_firestore_emulator_exec "npm run test:emulator:sync && npm run test:emulator:ui"',
          '_',
          runner,
        ],
        { encoding: 'utf8', env: { ...process.env, FIRESTORE_EMULATOR_HOST: '127.0.0.1:18081' } }
      );
      assert.equal(result.status, 7);
      const args = result.stdout.trim().split('\n');
      assert.equal(args.length, 6);
      assert.equal(args[0], 'emulators:exec');
      assert.equal(args[1], '--config');
      assert.equal(typeof args[2], 'string');
      assert.equal(args[3], '--only');
      assert.equal(args[4], 'firestore');
      assert.equal(args[5], 'npm run test:emulator:sync && npm run test:emulator:ui');
      assert.equal(fs.existsSync(args[2]), false);
    } finally {
      fs.unlinkSync(runner);
      fs.rmdirSync(dir);
    }
  });

  it('passes shell metacharacters as literal Vitest arguments', () => {
    const option = "--testNamePattern=it's $(exit 7); `exit 9`";
    const command = emulatorTestCommand([sync, '--', option]);
    const output = execFileSync(
      'bash',
      [
        '-c',
        `capture() { printf '%s\\n' "$@"; }; ${command.replace('./node_modules/.bin/vitest', 'capture')}`,
      ],
      { encoding: 'utf8' }
    );
    assert.deepEqual(output.trim().split('\n'), [
      'run',
      '-c',
      'vitest.emulator.config.ts',
      sync,
      option,
    ]);
  });
});

describe('emulator rule readiness', () => {
  const originalFetch = globalThis.fetch;
  const originalHost = process.env.FIRESTORE_EMULATOR_HOST;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalHost === undefined) delete process.env.FIRESTORE_EMULATOR_HOST;
    else process.env.FIRESTORE_EMULATOR_HOST = originalHost;
  });

  it('waits for the rules request to complete before admitting tests', async () => {
    process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:23456';
    let complete;
    const calls = [];
    globalThis.fetch = (url, init) => {
      calls.push([url, init]);
      return new Promise(resolve => {
        complete = resolve;
      });
    };
    let ready = false;
    const preparation = prepareFirestoreRules().then(() => {
      ready = true;
    });
    await Promise.resolve();
    assert.equal(ready, false);
    assert.equal(calls.length, 1);
    assert.equal(
      calls[0][0],
      'http://127.0.0.1:23456/emulator/v1/projects/demo-hhr-emulator-file:securityRules'
    );
    assert.equal(calls[0][1]?.method, 'PUT');
    complete({ ok: true });
    await preparation;
    assert.equal(ready, true);
  });

  it('rejects rule preparation failures and non-local endpoints', async () => {
    process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:23456';
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      return { ok: false, status: 500 };
    };
    await assert.rejects(prepareFirestoreRules(), /HTTP 500/);
    process.env.FIRESTORE_EMULATOR_HOST = 'example.invalid:8080';
    await assert.rejects(prepareFirestoreRules(), /local/);
    assert.equal(calls, 1);
  });
});
