import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const {
  GENERAL_LOGIN_ROLES,
  MANAGED_ASSIGNABLE_ROLES,
} = require('../../../functions/lib/auth/authConfig.js');
const { extractTrustedClientIp } = require('../../../functions/lib/http/trustedClientIp.js') as {
  extractTrustedClientIp: (req: unknown) => string;
};
const { resolveRequestClientKey } =
  require('../../../functions/lib/http/santiagoHttpBoundary.js') as {
    resolveRequestClientKey: (req: unknown, uid?: string | null) => string;
  };
const {
  resolveStorageDownloadUrl,
} = require('../../../functions/lib/runtime/storageDownloadUrl.js');

const readProjectFile = (relativePath: string): string =>
  readFileSync(path.join(process.cwd(), relativePath), 'utf8');

const declaredMemory = (script: string) =>
  JSON.parse(
    execFileSync(process.execPath, ['-e', script], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: { ...process.env, GCLOUD_PROJECT: 'demo-hhr-function-memory' },
    })
  );

describe('functions authConfig', () => {
  it('keeps doctor_specialist inside general login roles', () => {
    expect(GENERAL_LOGIN_ROLES.has('doctor_specialist')).toBe(true);
  });

  it('keeps viewer as a supported general login role', () => {
    expect(GENERAL_LOGIN_ROLES.has('viewer')).toBe(true);
  });

  it('allows only managed web roles in assignable roles set', () => {
    expect(MANAGED_ASSIGNABLE_ROLES.has('viewer')).toBe(true);
    expect(MANAGED_ASSIGNABLE_ROLES.has('doctor_specialist')).toBe(true);
    expect(MANAGED_ASSIGNABLE_ROLES.has('editor')).toBe(false);
  });
});

describe('firebase testing project isolation', () => {
  it('deploys Firebase Functions only to the old testing Firebase project and never re-exports retired targets', () => {
    const deployWorkflow = readProjectFile('.github/workflows/deploy-functions.yml');

    expect(deployWorkflow).toContain('--project hhr-pruebas');
    expect(deployWorkflow).not.toContain('--project hhr-serviciohospitalizados');
    expect(deployWorkflow).toContain('functions:delete');

    const retired = (deployWorkflow.match(/RETIRED_FUNCTIONS=\(([^)]*)\)/)?.[1] ?? '')
      .split(/\s+/)
      .filter(Boolean);
    const exported = new Set(
      execFileSync(process.execPath, ['scripts/list-firebase-function-targets.mjs'], {
        cwd: process.cwd(),
        encoding: 'utf8',
      })
        .trim()
        .split(',')
        .filter(Boolean)
        .map(target => target.replace(/^functions:/, ''))
    );

    expect(retired.length).toBeGreaterThan(0);
    for (const name of retired) {
      expect(exported.has(name), name).toBe(false);
    }
  });
});

describe('trustedClientIp', () => {
  it('uses the rightmost valid proxy hop and ignores client-spoofed leftmost entries', () => {
    const req = {
      headers: { 'x-forwarded-for': '198.51.100.77, not-an-ip, ::ffff:203.0.113.9' },
      ip: '10.0.0.1',
    };
    expect(extractTrustedClientIp(req)).toBe('203.0.113.9');
    expect(resolveRequestClientKey(req)).toBe('ip:203.0.113.9');
    expect(resolveRequestClientKey(req, 'uid-123')).toBe('uid:uid-123');
  });

  it('falls back to req.ips rightmost hop, socket remoteAddress, then req.ip', () => {
    expect(extractTrustedClientIp({ ips: ['198.51.100.1', '203.0.113.42'] })).toBe('203.0.113.42');
    expect(extractTrustedClientIp({ socket: { remoteAddress: '::ffff:192.0.2.5' } })).toBe(
      '192.0.2.5'
    );
    expect(extractTrustedClientIp({ ip: '192.0.2.99' })).toBe('192.0.2.99');
    expect(extractTrustedClientIp({})).toBe('');
  });
});

// At the default 256 MB, these took over 3 s in about 1 of 5 calls during real syncs (2026-11-01).
describe('functions someone waits for, declared with the real Firebase SDK', () => {
  it('gives the CUDYR archive and its reader the memory of the other save functions', () => {
    const memory = declaredMemory(`
      const { createCudyrHistoryFunctions } = require('./functions/lib/cudyr/cudyrHistoryFunctions');
      const doc = { collection: () => ({ doc: () => doc }) };
      const made = createCudyrHistoryFunctions({
        firestore: { collection: () => ({ doc: () => doc }) },
      });
      console.log(JSON.stringify({
        archive: made.archiveCudyrHistorySantiago.__endpoint.availableMemoryMb,
        read: made.readCudyrHistorySantiago.__endpoint.availableMemoryMb,
      }));
    `);
    expect(memory).toEqual({ archive: 1024, read: 1024 });
  });

  it('gives Santiago role check and RUT sign-in dedicated 512MiB/1CPU concurrency and preserves Wave 4 management memory', () => {
    const memory = declaredMemory(`
      const { createAccountFunctions } = require('./functions/lib/accounts/accountFunctions');
      const { createAuthFunctions } = require('./functions/lib/auth/authFunctionsFactory');
      const accounts = createAccountFunctions({});
      const auth = createAuthFunctions({ auth: {}, helpers: {} });
      console.log(JSON.stringify({
        role: auth.checkUserRoleSantiago.__endpoint.availableMemoryMb,
        roleConcurrency: auth.checkUserRoleSantiago.__endpoint.concurrency,
        santiago: accounts.signInWithRutSantiago.__endpoint.availableMemoryMb,
        santiagoConcurrency: accounts.signInWithRutSantiago.__endpoint.concurrency,
        activate: accounts.activateNursingAccountSantiago.__endpoint.availableMemoryMb,
      }));
    `);
    expect(memory).toEqual({
      role: 512,
      roleConcurrency: 20,
      santiago: 512,
      santiagoConcurrency: 10,
      activate: 256,
    });
  });
});

describe('storageDownloadUrl', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('uses the local Storage emulator host when FUNCTIONS_EMULATOR or FIREBASE_STORAGE_EMULATOR_HOST is set', async () => {
    vi.stubEnv('FIREBASE_STORAGE_EMULATOR_HOST', '127.0.0.1:9199');
    const storage = {
      bucket: () => ({
        name: 'hhr-test.appspot.com',
        file: () => ({
          getMetadata: vi.fn().mockResolvedValue([
            {
              metadata: { firebaseStorageDownloadTokens: 'tok-abc' },
            },
          ]),
        }),
      }),
    };

    const url = await resolveStorageDownloadUrl(storage, 'prescriptions/hhr/day/photo.jpg', {
      ensureEmulatorToken: true,
    });

    expect(url).toBe(
      'http://127.0.0.1:9199/v0/b/hhr-test.appspot.com/o/prescriptions%2Fhhr%2Fday%2Fphoto.jpg?alt=media&token=tok-abc'
    );
  });

  it('mints a short-lived signed URL in production when getSignedUrl is available', async () => {
    vi.stubEnv('FUNCTIONS_EMULATOR', '');
    vi.stubEnv('FIREBASE_STORAGE_EMULATOR_HOST', '');
    const getSignedUrl = vi.fn().mockResolvedValue(['https://signed.example/item']);
    const storage = {
      bucket: () => ({
        name: 'hhr-prod.appspot.com',
        file: () => ({ getSignedUrl }),
      }),
    };

    const url = await resolveStorageDownloadUrl(storage, 'prescriptions/hhr/day/photo.jpg');

    expect(url).toBe('https://signed.example/item');
    expect(getSignedUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'read',
        expires: expect.any(Number),
      })
    );
  });
});
