import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { validateCommitMessage } from '../check-commit-message.mjs';

describe('check-commit-message', () => {
  it('accepts valid Conventional Commit headers and git merge/revert headers', () => {
    for (const msg of [
      'feat(census): prefetch day records on hover',
      'fix: avoid duplicate remote read on tab resume',
      'refactor(auth/session)!: enforce single authoring owner',
      'chore(deps): bump vitest',
      'Merge branch "main" into feature/test',
      'Revert "feat(census): example"',
      '# comment line\n\nperf(startup): defer secondary providers',
    ]) {
      assert.equal(validateCommitMessage(msg).ok, true, `expected valid: ${msg}`);
    }
  });

  it('rejects non-conventional or empty commit messages', () => {
    for (const msg of [
      '',
      '   \n# only comments',
      'Update README',
      'WIP',
      'FIX(census): uppercase type',
      'feat(census):no space after colon',
      'unknown(scope): unsupported type',
    ]) {
      assert.equal(validateCommitMessage(msg).ok, false, `expected invalid: ${msg}`);
    }
  });
});
