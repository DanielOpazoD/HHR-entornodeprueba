// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { resolveConfig } from 'vite';
import { describe, expect, it } from 'vitest';
import { resolveFirestoreRulesEmulatorConfig } from './firestoreRulesEmulatorConfig';

const ROOT = path.resolve(__dirname, '../../../');

const readProjectFile = (relativePath: string): string =>
  readFileSync(path.resolve(ROOT, relativePath), 'utf8');

describe('Eloísa read-only static boundary', () => {
  it('keeps extension dispatch in one place and direct Eloísa API calls out of HHR', () => {
    const violations: string[] = [];
    for (const dir of ['src', 'functions', 'netlify/functions']) {
      for (const relPath of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
        if (
          !/\.[cm]?[jt]sx?$/.test(relPath) ||
          /(^|\/)(tests?|node_modules|lib\/generated|dist)\//.test(relPath)
        )
          continue;
        const file = dir + '/' + relPath;
        const code = readFileSync(file, 'utf8').replace(/^\s*(?:\/\/|\*).*$/gm, '');
        if (
          file !== 'src/services/transport/postExtensionMessage.ts' &&
          !file.endsWith('.worker.ts') &&
          /\b(?:window|globalThis|self)\s*\.\s*postMessage\s*\(/.test(code)
        )
          violations.push(file);
        if (/fichamedicoback\.rayensalud|rayensalud\.cl\/api\//i.test(code)) violations.push(file);
        if (
          /rayensalud\.cl/i.test(code) &&
          ![
            'src/features/census/components/EloisaLinksButton.tsx',
            'src/features/census/components/patient-row/PatientClinicalAccess.tsx',
            'src/features/rayen-import/components/eloisaPageLinks.ts',
          ].includes(file)
        )
          violations.push(file);
      }
    }
    expect(violations).toEqual([]);
  });

  it('does not allow a direct connection from the HHR page to Eloísa', () => {
    const policies = readFileSync('netlify.toml', 'utf8').match(/connect-src [^;"]+/g);
    expect(policies?.length).toBeGreaterThan(0);
    for (const policy of policies ?? []) {
      expect(policy.split(/\s+/)).not.toContain('*');
      expect(policy.split(/\s+/)).not.toContain('https:');
      expect(policy).not.toMatch(/rayensalud/i);
    }
  });
});

describe('firestore rules emulator config', () => {
  it('uses the default local emulator when FIRESTORE_EMULATOR_HOST is absent', () => {
    expect(resolveFirestoreRulesEmulatorConfig(undefined)).toEqual({
      host: '127.0.0.1',
      port: 8080,
    });
  });

  it('uses FIRESTORE_EMULATOR_HOST when the rules CI runs on a non-default port', () => {
    expect(resolveFirestoreRulesEmulatorConfig('127.0.0.1:18080')).toEqual({
      host: '127.0.0.1',
      port: 18080,
    });
  });

  it('falls back to the default local emulator when FIRESTORE_EMULATOR_HOST is malformed', () => {
    expect(resolveFirestoreRulesEmulatorConfig('not-a-host-port')).toEqual({
      host: '127.0.0.1',
      port: 8080,
    });
  });
});

describe('Netlify function auth and security boundary governance', () => {
  it('keeps zero Firebase Web SDK or legacy Netlify Firebase auth modules in netlify/functions', () => {
    const functionsDir = path.join(ROOT, 'netlify/functions');
    const files = readdirSync(functionsDir).filter(file => /\.(ts|js|mjs)$/.test(file));
    const violations = files.filter(file => {
      const contents = readFileSync(path.join(functionsDir, file), 'utf8');
      return (
        contents.includes('firebase/firestore') ||
        contents.includes('firebase/app') ||
        contents.includes('firebase-server') ||
        contents.includes('firebase-auth')
      );
    });
    expect(violations).toEqual([]);
  });
});

describe('Security hardening static guards', () => {
  it('does not keep hardcoded bootstrap admin allowlists in auth or rules surfaces', () => {
    const EXPECTED_BOOTSTRAP_ADMINS = [
      'daniel.opazo@hospitalhangaroa.cl',
      'd.opazo.damiani@gmail.com',
    ];

    const rules = readProjectFile('firestore.rules');
    const storageRules = readProjectFile('storage.rules');
    const authConfig = readProjectFile('functions/lib/auth/authConfig.js');
    const authShared = readProjectFile('src/services/auth/authShared.ts');
    const santiagoBoundary = readProjectFile('functions/lib/http/santiagoHttpBoundary.js');

    expect(rules).not.toContain('function isBootstrapAdmin(');
    expect(storageRules).not.toContain('function isBootstrapAdmin(');
    expect(authConfig).not.toContain('BOOTSTRAP_ADMIN_EMAILS');
    expect(authShared).not.toContain('BOOTSTRAP_ADMIN_EMAILS');
    expect(santiagoBoundary).not.toContain('BOOTSTRAP_ADMIN_EMAILS');

    for (const email of EXPECTED_BOOTSTRAP_ADMINS) {
      expect(rules).not.toContain(email);
      expect(storageRules).not.toContain(email);
      expect(authConfig).not.toContain(email);
      expect(authShared).not.toContain(email);
      expect(santiagoBoundary).not.toContain(email);
    }
  });

  it('enforces checkRevoked in functions/index.js, rejects unauthorized roles in santiagoHttpBoundary, and omits dead X-User-Role CORS header', () => {
    const functionsIndex = readProjectFile('functions/index.js');
    const santiagoBoundary = readProjectFile('functions/lib/http/santiagoHttpBoundary.js');
    const labProxy = readProjectFile('functions/lib/laboratory/labProxySantiago.js');
    const netlifyHttp = readProjectFile('netlify/functions/lib/http.ts');

    expect(functionsIndex).toContain('verifyIdToken(token, true)');
    expect(santiagoBoundary).toContain("role === 'unauthorized'");
    expect(labProxy).not.toContain('X-User-Role');
    expect(netlifyHttp).not.toContain('X-User-Role');
  });
});

describe('Vite development server secret boundary', () => {
  it('denies the Functions emulator secret without dropping Vite defaults', async () => {
    const config = await resolveConfig({}, 'serve', 'development');
    const deny = (config as typeof config & { fsDenyGlob: (path: string) => boolean }).fsDenyGlob;

    expect(deny('/workspace/functions/.secret.local')).toBe(true);
    expect(deny('/workspace/.env.local')).toBe(true);
    expect(deny('/workspace/functions/private.pem')).toBe(true);
    expect(deny('/workspace/.git/config')).toBe(true);
  });
});
