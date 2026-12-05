import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../../../');

const SENSITIVE_NETLIFY_FUNCTIONS = [
  'netlify/functions/cie10-ai-search.ts',
  'netlify/functions/clinical-attachment-name-suggestion.ts',
  'netlify/functions/mmrad-search.ts',
  'netlify/functions/send-census-email.ts',
  'netlify/functions/send-fuga-notification.ts',
  'netlify/functions/syslab-proxy.ts',
];

describe('Netlify sensitive function auth governance', () => {
  it('keeps origin validation and bearer role authorization on every sensitive function', () => {
    const violations = SENSITIVE_NETLIFY_FUNCTIONS.flatMap(file => {
      const contents = readFileSync(path.join(ROOT, file), 'utf8');
      const missingChecks: string[] = [];

      if (!contents.includes('isOriginAllowed')) {
        missingChecks.push('isOriginAllowed');
      }
      if (!contents.includes('extractBearerToken')) {
        missingChecks.push('extractBearerToken');
      }
      if (!contents.includes('authorizeRoleRequest')) {
        missingChecks.push('authorizeRoleRequest');
      }

      return missingChecks.length > 0 ? [`${file}: ${missingChecks.join(', ')}`] : [];
    });

    expect(violations).toEqual([]);
  });

  it('keeps the Firebase Web SDK (firebase/app, firebase/firestore) out of Netlify functions', () => {
    const filesToCheck = [
      ...SENSITIVE_NETLIFY_FUNCTIONS,
      'netlify/functions/clinical-document-ai-import.ts',
      'netlify/functions/exalab-proxy.ts',
      'netlify/functions/mmrad-dicom.ts',
      'netlify/functions/lib/admin-ai-auth.ts',
      'netlify/functions/lib/firebase-auth.ts',
    ];
    const violations = filesToCheck.filter(file => {
      const contents = readFileSync(path.join(ROOT, file), 'utf8');
      return (
        contents.includes('firebase/firestore') ||
        contents.includes('firebase/app') ||
        contents.includes('firebase-server')
      );
    });
    expect(violations).toEqual([]);
  });

  it('keeps the beacon telemetry receiver unauthenticated only with its compensating controls', () => {
    // `navigator.sendBeacon` cannot send Authorization, so this endpoint accepts anonymous POSTs.
    // It must therefore keep origin allowlisting, per-IP rate limiting, a body size cap and the
    // sanitizing parser; and it must never gain Firestore or clinical reads.
    const contents = readFileSync(
      path.join(ROOT, 'netlify/functions/operational-telemetry.ts'),
      'utf8'
    );
    expect(contents).toContain('isOriginAllowed');
    expect(contents).toContain('isRateLimited');
    expect(contents).toContain('parseOperationalTelemetryBody');
    expect(contents).toContain('queue.enqueue');
    expect(contents).toContain('queue.deliver');
    expect(contents).not.toContain('sendCensusEmail');
    expect(contents).not.toContain('getFirebaseServer');
    expect(contents).not.toContain('firebase/firestore');
  });
  it('keeps the retry worker private and the store strongly consistent and conditional', () => {
    const worker = readFileSync(
      path.join(ROOT, 'netlify/functions/operational-telemetry-retry.ts'),
      'utf8'
    );
    const store = readFileSync(
      path.join(ROOT, 'netlify/functions/lib/telemetry-alerts/store.ts'),
      'utf8'
    );
    expect(worker).toContain("schedule: '*/5 * * * *'");
    expect(worker).not.toContain('path:');
    expect(store).toContain("consistency: 'strong'");
    expect(store).toContain('onlyIfNew: true');
    expect(store).toContain('onlyIfMatch: etag');
    expect(store).toContain('context.deploy.published');
  });
});
