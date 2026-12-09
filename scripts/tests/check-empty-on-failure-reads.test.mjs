import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { checkEmptyOnFailureReads } from '../lib/emptyOnFailureReads.mjs';

const GUARD = path.resolve('scripts/lib/emptyOnFailureReads.mjs');
const roots = [];

const READ_WITH_EMPTY_FALLBACK = [
  'export const getMonth = async (',
  '  year: number',
  '): Promise<string[]> => {',
  '  try {',
  '    return await read(year);',
  '  } catch (error) {',
  '    log(error);',
  '    return [];',
  '  }',
  '};',
].join('\n');

const createRepository = files => {
  const root = mkdtempSync(path.join(tmpdir(), 'hhr-empty-reads-'));
  roots.push(root);
  for (const [relativePath, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, relativePath)), { recursive: true });
    writeFileSync(path.join(root, relativePath), content);
  }
  return root;
};

const runGuard = root => {
  const result = checkEmptyOnFailureReads(root);
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
};

const runCommand = (root, args = []) => {
  const result = spawnSync(process.execPath, [GUARD, ...args], { cwd: root, encoding: 'utf8' });
  assert.equal(result.error, undefined);
  assert.deepEqual(
    { status: result.status, stdout: result.stdout, stderr: result.stderr },
    checkEmptyOnFailureReads(root)
  );
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
};

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('check-empty-on-failure-reads', () => {
  for (const [comment, status] of [
    ['', 1],
    ['// empty-on-failure-allow optional-capability: Storage unavailable; use memory.', 0],
    ['// empty-on-failure-allow optional-capability:   ', 1],
    ['// empty-on-failure-allow optional-capability: Use memory.\n', 1],
    ['// empty-on-failure-allow data-read: Ignore failure.', 1],
    ['// empty-on-failure-allow optional-capability: Storage may throw; use memory.\n', 1],
    ['// empty-on-failure-allow optional-capability: Use memory.\n    log(error);', 1],
  ]) {
    it(`requires an adjacent optional-capability reason (${comment})`, () => {
      const source = READ_WITH_EMPTY_FALLBACK.replace(
        '    return [];',
        `${comment}\n    return [];`
      );
      const root = createRepository({ 'src/services/repositories/capability.ts': source });
      assert.equal(runGuard(root).status, status);
    });
  }

  it('does not reuse a reason from another catch or for another empty return', () => {
    const source = `export const probe = () => {
  try { read(); } catch {
    // empty-on-failure-allow optional-capability: Storage unavailable; use memory.
    return null;
  }
  try { read(); } catch {
    return null;
  }
};`;
    const root = createRepository({ 'src/services/repositories/capability.ts': source });
    assert.equal(runGuard(root).status, 1);
  });

  it('requires a separate reason for every empty return in the same catch', () => {
    const source = `export const probe = () => {
  try { read(); } catch {
    if (restricted) {
      // empty-on-failure-allow optional-capability: Storage unavailable; use memory.
      return null;
    }
    return [];
  }
};`;
    const root = createRepository({ 'src/services/repositories/capability.ts': source });
    assert.equal(runGuard(root).status, 1);
  });

  it('rejects a laboratory cache read that hides failure as an empty result', () => {
    const root = createRepository({
      'src/features/laboratory/services/labFirestoreService.ts': READ_WITH_EMPTY_FALLBACK,
    });
    const res = runGuard(root);
    assert.equal(res.status, 1);
    assert.ok(
      res.output.includes('new: src/features/laboratory/services/labFirestoreService.ts::getMonth')
    );
  });

  for (const filePath of [
    'src/features/radiology/services/mmradService.ts',
    'src/features/census/services/patientUpcHistoryService.ts',
    'src/features/laboratory/services/syslabService.ts',
    'src/features/census/services/patientHistoryService.ts',
    'src/services/cudyr/cudyrStorageQuery.ts',
    'src/services/backup/censusStorageService.ts',
    'src/services/backup/cudyrStorageService.ts',
    'src/services/email/emailRecipientListService.ts',
    'src/services/user-profile/userSignatureService.ts',
    'src/services/user-profile/userAvatarProfileService.ts',
    'src/services/admin/healthService.ts',
  ]) {
    it(`rejects empty-on-failure reads across expanded clinical service area: ${filePath}`, () => {
      const root = createRepository({ [filePath]: READ_WITH_EMPTY_FALLBACK });
      const res = runGuard(root);
      assert.equal(res.status, 1);
      assert.ok(res.output.includes(`new: ${filePath}::getMonth`));
    });
  }

  it('fails a new data-layer read that turns a failure into an empty result', () => {
    const root = createRepository({
      'src/services/storage/firestore/reads.ts': READ_WITH_EMPTY_FALLBACK,
    });
    const { status, output } = runGuard(root);
    assert.equal(status, 1);
    assert.ok(output.includes('new: src/services/storage/firestore/reads.ts::getMonth'));
  });

  it('accepts reads that rethrow and code outside the data layer', () => {
    const root = createRepository({
      'src/services/repositories/rethrows.ts': READ_WITH_EMPTY_FALLBACK.replace(
        'return [];',
        'throw error;'
      ),
      'src/features/view.ts': READ_WITH_EMPTY_FALLBACK,
    });
    const res = runCommand(root);
    assert.equal(res.status, 0);
    assert.ok(res.output.includes('OK (no reads return empty on failure)'));
  });

  for (const { args } of [{ args: [] }, { args: ['--write-baseline'] }]) {
    it(`cannot accept a failing read through legacy configuration or arguments: ${JSON.stringify(args)}`, () => {
      const legacyPath = 'scripts/config/empty-on-failure-reads-baseline.json';
      const legacy = JSON.stringify({
        version: 1,
        entries: ['src/services/storage/indexeddb/reads.ts::getMonth'],
      });
      const root = createRepository({
        'src/services/storage/indexeddb/reads.ts': READ_WITH_EMPTY_FALLBACK,
        [legacyPath]: legacy,
      });
      const res = runCommand(root, args);
      assert.equal(res.status, 1);
      assert.ok(
        res.output.includes(
          'src/services/storage/indexeddb/reads.ts::getMonth returns empty on failure'
        )
      );
      const withoutLegacy = createRepository({
        'src/services/storage/indexeddb/reads.ts': READ_WITH_EMPTY_FALLBACK,
      });
      assert.equal(runCommand(withoutLegacy, args).status, 1);
      assert.equal(existsSync(path.join(withoutLegacy, legacyPath)), false);
    });
  }

  it('rejects a subscription error emitted as an empty feed but accepts a genuine empty snapshot', () => {
    const subscribe = failure => `export const subscribe = () => {
  return onSnapshot(ref, snapshot => callback([]), error => { ${failure} });
};`;
    const bad = createRepository({
      'src/features/reminders/services/ReminderRepository.ts': subscribe(
        'onError(error); callback([]);'
      ),
    });
    const badRes = runGuard(bad);
    assert.equal(badRes.status, 1);
    assert.ok(
      badRes.output.includes(
        'new: src/features/reminders/services/ReminderRepository.ts::subscribe'
      )
    );
    const good = createRepository({
      'src/features/reminders/services/ReminderRepository.ts': subscribe('onError(error);'),
    });
    assert.equal(runGuard(good).status, 0);
  });

  it('handles onSnapshot options without confusing a missing document with a read failure', () => {
    const root = createRepository({
      'src/features/reminders/services/ReminderRepository.ts': `export const subscribe = () => {
  return onSnapshot(ref, { includeMetadataChanges: true }, snap => callback(null, snap.metadata), error => onError(error));
};`,
    });
    assert.equal(runGuard(root).status, 0);
    const bad = createRepository({
      'src/features/reminders/services/ReminderRepository.ts': `export const subscribe = () => {
  return onSnapshot(ref, {}, snap => callback(snap), error => callback([]));
};`,
    });
    assert.equal(runGuard(bad).status, 1);
  });

  for (const call of [
    'onSnapshot(ref, {}, snap => callback([]))',
    'onSnapshot(ref, snap => callback([]), error => onError(error), () => callback([]))',
    'onSnapshot(ref, { next: snap => callback([]) })',
  ]) {
    it(`accepts successful empty feeds and completion callbacks: ${call}`, () => {
      const root = createRepository({ 'src/features/reminders/services/feed.ts': call });
      assert.equal(runGuard(root).status, 0);
    });
  }

  for (const call of [
    'onSnapshot(ref, snap => callback(snap), error => callback([]), () => done())',
    'onSnapshot(ref, {}, snap => callback(snap), error => callback([]), () => done())',
    'onSnapshot(ref, { next: snap => callback(snap), error: error => callback([]) })',
    'onSnapshot(ref, {}, { next: snap => callback(snap), error(error) { callback([]); } })',
  ]) {
    it(`rejects empty failure callbacks in supported overloads: ${call}`, () => {
      const root = createRepository({ 'src/features/reminders/services/feed.ts': call });
      assert.equal(runGuard(root).status, 1);
    });
  }

  it('cannot be bypassed by braces inside strings or the word throw in comments', () => {
    const root = createRepository({
      'src/services/repositories/bracesInStrings.ts': `export const load = () => {
  try {
    return read();
  } catch (error) {
    // do not throw here; just log '}'
    log('failed }');
    return [];
  }
};`,
    });
    const res = runGuard(root);
    assert.equal(res.status, 1);
    assert.ok(res.output.includes('new: src/services/repositories/bracesInStrings.ts::load'));
  });
});
