import fs from 'node:fs';
import path from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import { LEGACY_FUNCTIONS_V1_FILES } from '../../../scripts/lib/eslint/syntaxRestrictions.mjs';

const ROOT = process.cwd();
const eslint = new ESLint({ cwd: ROOT });

const lintVirtual = async (relativeFile: string, code: string) => {
  const [result] = await eslint.lintText(code, { filePath: path.join(ROOT, relativeFile) });
  return result.messages;
};

describe('Cloud Functions v1 downward-only restriction', () => {
  it('rejects firebase-functions/v1 in new Cloud Functions modules', async () => {
    const messages = await lintVirtual(
      'functions/lib/newCallableProbe.js',
      "const functions = require('firebase-functions/v1');\nmodule.exports = { functions };\n"
    );
    expect(
      messages.some(m => m.ruleId === 'no-restricted-syntax' && m.message.includes('v1'))
    ).toBe(true);
  });

  it('allows firebase-functions/v2 while keeping Cloud Functions role restrictions active', async () => {
    const cleanMessages = await lintVirtual(
      'functions/lib/newCallableProbe.js',
      "const { HttpsError } = require('firebase-functions/v2/https');\nmodule.exports = { HttpsError };\n"
    );
    expect(cleanMessages).toEqual([]);

    const roleMessages = await lintVirtual(
      'functions/lib/newCallableProbe.js',
      "const isAllowed = role => role === 'admin';\nmodule.exports = { isAllowed };\n"
    );
    expect(
      roleMessages.some(
        m => m.ruleId === 'no-restricted-syntax' && m.message.includes('rolePredicates.js')
      )
    ).toBe(true);
  });

  it('keeps LEGACY_FUNCTIONS_V1_FILES empty and guarantees 100% Gen 2 across functions/', () => {
    expect(LEGACY_FUNCTIONS_V1_FILES).toEqual([]);

    const functionsFiles = [
      path.join(ROOT, 'functions/index.js'),
      ...fs
        .readdirSync(path.join(ROOT, 'functions/lib'), { recursive: true, encoding: 'utf8' })
        .filter(file => /\.c?js$/.test(file))
        .map(file => path.join(ROOT, 'functions/lib', file)),
    ];
    const v1Offenders = functionsFiles
      .filter(file => /firebase-functions\/v1(?:\/|['"])/.test(fs.readFileSync(file, 'utf8')))
      .map(file => path.relative(ROOT, file));
    expect(v1Offenders).toEqual([]);
  });

  it('keeps HttpsError on firebase-functions/v2/https across all Cloud Functions modules', () => {
    const offenders: string[] = [];
    for (const relativeFile of LEGACY_FUNCTIONS_V1_FILES) {
      const source = fs.readFileSync(path.join(ROOT, relativeFile), 'utf8');
      if (/\b(?:functions\.)?https\.HttpsError\b/.test(source)) {
        offenders.push(relativeFile);
      }
    }
    expect(offenders).toEqual([]);
  });
});
