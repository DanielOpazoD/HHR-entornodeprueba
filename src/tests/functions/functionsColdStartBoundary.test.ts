import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('Firebase Functions cold-start boundary', () => {
  it('keeps optional Drive, PDF and SheetJS out of the cold-start module graph', () => {
    const root = process.cwd();
    const probe = [
      "require('./functions/index.js');",
      "const loaded = Object.keys(require.cache).map(file => file.replaceAll('\\\\', '/'));",
      'process.stdout.write(JSON.stringify({',
      "  googleapis: loaded.some(file => file.includes('/googleapis/')),",
      "  pdfLib: loaded.some(file => file.includes('/pdf-lib/')),",
      "  xlsx: loaded.some(file => file.includes('/node_modules/xlsx/')),",
      "  firebaseFunctionsV1: loaded.some(file => file.includes('/firebase-functions/lib/v1/'))",
      '}));',
    ].join('\n');

    const output = execFileSync(process.execPath, ['-e', probe], {
      cwd: path.resolve(root),
      encoding: 'utf8',
    });

    expect(JSON.parse(output)).toEqual({
      googleapis: false,
      pdfLib: false,
      xlsx: false,
      firebaseFunctionsV1: false,
    });
  });

  it('loads only the target domain group when FUNCTION_TARGET is set', () => {
    const root = process.cwd();
    const probe = [
      "const mod = require('./functions/index.js');",
      "const loaded = Object.keys(require.cache).map(file => file.replaceAll('\\\\', '/'));",
      'process.stdout.write(JSON.stringify({',
      '  exports: Object.keys(mod),',
      "  libCount: loaded.filter(file => file.includes('/functions/lib/')).length,",
      "  hasV1: loaded.some(file => file.includes('/firebase-functions/lib/v1/')),",
      "  hasSharedContracts: loaded.some(file => file.endsWith('/sharedDailyRecordContracts.cjs')),",
      "  hasCudyrParser: loaded.some(file => file.endsWith('/cudyrSourceParser.cjs')),",
      "  hasCudyrEngine: loaded.some(file => file.endsWith('/cudyrProjectionEngine.cjs')),",
      "  hasDailyRecord: loaded.some(file => file.includes('/functions/lib/daily-record/')),",
      "  hasCudyr: loaded.some(file => file.includes('/functions/lib/cudyr/')),",
      '}));',
    ].join('\n');

    const output = execFileSync(process.execPath, ['-e', probe], {
      cwd: path.resolve(root),
      encoding: 'utf8',
      env: { ...process.env, FUNCTION_TARGET: 'mmradSearchSantiago' },
    });

    const result = JSON.parse(output);
    expect(result.exports).toEqual(['mmradSearchSantiago']);
    expect(result.libCount).toBeLessThan(20);
    expect(result.hasV1).toBe(false);
    expect(result.hasSharedContracts).toBe(false);
    expect(result.hasCudyrParser).toBe(false);
    expect(result.hasCudyrEngine).toBe(false);
    expect(result.hasDailyRecord).toBe(false);
    expect(result.hasCudyr).toBe(false);
  });

  it('defers unused firebase-admin SDKs and v1 runtime on targeted cold starts', () => {
    const root = process.cwd();
    const runProbe = (target: string) => {
      const probe = [
        "const mod = require('./functions/index.js');",
        "const loaded = Object.keys(require.cache).map(file => file.replaceAll('\\\\', '/'));",
        'process.stdout.write(JSON.stringify({',
        '  exports: Object.keys(mod),',
        '  totalModules: loaded.length,',
        "  hasFirestore: loaded.some(file => file.includes('/@google-cloud/firestore/') || file.includes('/firebase-admin/lib/firestore/')),",
        "  hasStorage: loaded.some(file => file.includes('/@google-cloud/storage/') || file.includes('/firebase-admin/lib/storage/')),",
        "  hasV1: loaded.some(file => file.includes('/firebase-functions/lib/v1/')),",
        '}));',
      ].join('\n');
      return JSON.parse(
        execFileSync(process.execPath, ['-e', probe], {
          cwd: path.resolve(root),
          encoding: 'utf8',
          env: { ...process.env, FUNCTION_TARGET: target },
        })
      );
    };

    for (const target of [
      'mmradSearchSantiago',
      'sendCensusEmailSantiago',
      'checkUserRoleSantiago',
      'signInWithRutSantiago',
    ]) {
      const result = runProbe(target);
      expect(result.exports).toEqual([target]);
      expect(result.totalModules).toBeLessThan(320);
      expect(result.hasFirestore).toBe(false);
      expect(result.hasStorage).toBe(false);
      expect(result.hasV1).toBe(false);
    }

    const dailyWrite = runProbe('saveDailyRecordWithClinicalAuthoritySantiago');
    expect(dailyWrite.exports).toEqual([
      'saveDailyRecordWithClinicalAuthoritySantiago',
      'patchDailyRecordWithClinicalAuthoritySantiago',
    ]);
    expect(dailyWrite.hasFirestore).toBe(true);
    expect(dailyWrite.hasStorage).toBe(false);
    expect(dailyWrite.hasV1).toBe(false);
  });

  it.each(['', '127.0.0.1:8080'])(
    'selects the RUT sign-in transport with emulator host "%s"',
    host => {
      const probe = `
        import assert from 'node:assert/strict';
        import { createRequire } from 'node:module';
        const load = createRequire(process.cwd() + '/functions/index.js');
        const { signInWithRutSantiago } = load('./index.js');
        // The policy can be the first consumer, before the handler's own initialization.
        const context = load('./lib/appContext');
        const policyClient = context.firestore;
        // An invalid RUT initializes the services without any database or Auth requests.
        await assert.rejects(signInWithRutSantiago.run({ data: {} }), { code: 'permission-denied' });

        const { app } = load('./lib/appContext');
        const { getFirestore, initializeFirestore } = load('firebase-admin/firestore');
        const expected = process.env.FIRESTORE_EMULATOR_HOST ? {} : { preferRest: true };
        // The Admin SDK rejects reinitialization with different settings.
        assert.equal(getFirestore(app), initializeFirestore(app, expected));
        assert.equal(policyClient, getFirestore(app));
      `;
      execFileSync(process.execPath, ['--input-type=module', '-e', probe], {
        env: {
          ...process.env,
          GCLOUD_PROJECT: 'demo-hhr-login',
          FUNCTION_TARGET: 'signInWithRutSantiago',
          FIRESTORE_EMULATOR_HOST: host,
        },
      });
    }
  );

  it.each(['', 'https://pilot.example.test'])(
    'binds the optional device secret only for a configured origin "%s"',
    origin => {
      const probe = `
        const { deviceAccessSantiago } = require('./functions/index.js');
        const secrets = deviceAccessSantiago.__endpoint.secretEnvironmentVariables ?? [];
        process.stdout.write(JSON.stringify(secrets.map(entry => entry.key)));
      `;
      const output = execFileSync(process.execPath, ['-e', probe], {
        env: {
          ...process.env,
          GCLOUD_PROJECT: 'demo-hhr-login',
          FUNCTION_TARGET: 'deviceAccessSantiago',
          HHR_DEVICE_ORIGIN: origin,
        },
        encoding: 'utf8',
      });
      expect(JSON.parse(output)).toEqual(origin ? ['HHR_DEVICE_BRIDGE_SECRET'] : []);
    }
  );

  it('resolves every discovered Cloud Function export individually via FUNCTION_TARGET', () => {
    const root = process.cwd();
    const probe = [
      "const indexPath = require.resolve('./functions/index.js');",
      'delete process.env.FUNCTION_TARGET;',
      'const allExports = Object.keys(require(indexPath)).sort();',
      'const missing = [];',
      'for (const name of allExports) {',
      '  delete require.cache[indexPath];',
      '  process.env.FUNCTION_TARGET = name;',
      '  const scoped = require(indexPath);',
      '  if (!Object.prototype.hasOwnProperty.call(scoped, name)) missing.push(name);',
      '}',
      'process.stdout.write(JSON.stringify({ count: allExports.length, missing }));',
    ].join('\n');

    const output = execFileSync(process.execPath, ['-e', probe], {
      cwd: path.resolve(root),
      encoding: 'utf8',
    });

    const result = JSON.parse(output);
    expect(result.count).toBeGreaterThanOrEqual(42);
    expect(result.missing).toEqual([]);
  });
});

it('discovers the Gen 2 history schedule with the real Firebase SDK', () => {
  const probe = `
    const f = require('./functions/index.js').pruneDailyRecordHistoryV2;
    process.stdout.write(JSON.stringify({ endpoint: f.__endpoint }));
  `;
  const output = execFileSync(process.execPath, ['-e', probe], {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: { ...process.env, GCLOUD_PROJECT: 'demo-history-prune' },
  });
  const { endpoint } = JSON.parse(output);
  expect(endpoint.platform).toBe('gcfv2');
  expect(endpoint.region).toEqual(['southamerica-east1']);
  expect(endpoint.serviceAccountEmail).toBe('demo-history-prune@appspot.gserviceaccount.com');
  expect(endpoint.availableMemoryMb).toBe(512);
  expect(endpoint.timeoutSeconds).toBe(540);
  expect(endpoint.scheduleTrigger).toMatchObject({
    schedule: '30 4 * * *',
    timeZone: 'Pacific/Easter',
  });
});
