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
});
