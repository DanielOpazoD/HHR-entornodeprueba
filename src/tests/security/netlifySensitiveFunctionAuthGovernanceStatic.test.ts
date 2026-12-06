import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../../../');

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

  it('keeps the beacon telemetry receiver unauthenticated only with its compensating controls', () => {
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
