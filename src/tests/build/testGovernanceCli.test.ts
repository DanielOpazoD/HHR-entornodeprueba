import path from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import { UNIT_SHARD_EXCLUDED_GLOBS } from '../../../vitest.unit-shard.config';

const ROOT = process.cwd();
const eslint = new ESLint({ cwd: ROOT });

const testModifierErrors = async (code: string, relativePath = 'src/tests/probe.test.ts') => {
  const [result] = await eslint.lintText(code, { filePath: path.join(ROOT, relativePath) });
  return result.messages.filter(message => message.ruleId === 'hhr/no-test-modifiers');
};

describe('test governance (ESLint + unit shard config)', () => {
  it('rejects focused and skipped test declarations across call chains', async () => {
    for (const code of [
      "it.only('case', () => {});",
      "it.only.each([1])('case', () => {});",
      "test.concurrent.skip('case', () => {});",
      "describe.skip.each([1])('case', () => {});",
      "test['only']('case', () => {});",
      "(it).skip('case', () => {});",
      "import * as runner from 'vitest'; runner.describe.only('case', () => {});",
      "it.only.each`a | b\n${1} | ${2}`('case', () => {});",
    ]) {
      expect(await testModifierErrors(code), code).toHaveLength(1);
    }
  });

  it('accepts comments, fixture text, and unrelated .only/.skip methods', async () => {
    const code = `
      import { it } from 'vitest';
      // it.only('case', () => {});
      const example = "test.only.each([1])('case', () => {})";
      const unrelated = { only() {}, skip() {} };
      unrelated.only();
      unrelated.skip();
      it('describes it.only(', () => { void example; });
    `;
    expect(await testModifierErrors(code)).toEqual([]);
  });

  it('forbids both .skip and .only in firestore-rules.test.ts (fail-closed emulator suite)', async () => {
    expect(
      await testModifierErrors(
        "it.skip.each([1])('case', () => {});",
        'src/tests/security/firestore-rules.test.ts'
      )
    ).toHaveLength(1);
    expect(
      await testModifierErrors(
        "it.only('case', () => {});",
        'src/tests/security/firestore-rules.test.ts'
      )
    ).toHaveLength(1);
  });

  it('keeps emulator, security-rules, simulator, and load tests out of native unit shards', () => {
    expect(UNIT_SHARD_EXCLUDED_GLOBS).toEqual(
      expect.arrayContaining([
        'src/tests/security/firestore-rules.test.ts',
        'src/tests/security/storage-rules.test.ts',
        'src/tests/services/storage/syncQueueLoad.test.ts',
        'src/tests/rayen-import/rayenSyncAcceptance.test.ts',
        'src/tests/rayen-import/eloisaReaderPrototype.test.ts',
        'src/tests/emulator/**',
        'src/tests/emulator-ui/**',
      ])
    );
  });
});
