import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';

const readProjectFile = (relativePath: string): string => {
  const absolutePath = path.resolve(__dirname, '../../../', relativePath);
  return fs.readFileSync(absolutePath, 'utf8');
};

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
