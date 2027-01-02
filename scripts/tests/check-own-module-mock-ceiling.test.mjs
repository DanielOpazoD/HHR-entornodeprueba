import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { checkSourcePatterns } from '../check-source-patterns.mjs';
import {
  CEILING_PATH,
  LOWER_FLAG,
  checkOwnModuleMockCeiling,
  countOwnModuleMocks,
  lowerOwnModuleMockCeiling,
} from '../lib/ownModuleMockCeiling.mjs';

const GUARD = path.resolve('scripts/check-source-patterns.mjs');
const roots = [];

const createRoot = (files, ceilings) => {
  const root = mkdtempSync(path.join(tmpdir(), 'hhr-mock-ceiling-'));
  roots.push(root);
  const all = { 'src/keep.ts': '', ...files };
  if (ceilings) all[CEILING_PATH] = JSON.stringify({ description: 'x', ceilings });
  for (const [relativePath, content] of Object.entries(all)) {
    mkdirSync(path.dirname(path.join(root, relativePath)), { recursive: true });
    writeFileSync(path.join(root, relativePath), content);
  }
  return root;
};

const OWN = "vi.mock('@/services/a', () => ({}));\n";

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('own-module mock ceiling', () => {
  it('counts every way of mocking an own module, and nothing else', () => {
    const root = createRoot({
      'src/tests/hooks/a.test.ts': [
        "vi.mock('@/services/a');",
        'vi.mock("../relative", () => ({}));',
        "vi.mock(\r\n  './sibling',\r\n  () => ({})\r\n);",
        "vi.doMock(`@/services/b`, () => ({}));vi.mock(import('@/services/c'));",
        "vi.mock('firebase/auth');",
        "vi.mock('react', () => ({}));",
        "vi.unmock('@/services/a');",
        "vi.importActual('@/services/a');",
        // Written about, not called: neither a comment nor a string is a mock.
        "// vi.mock('@/services/commented') is intentionally absent here",
        "/** `vi.mock('@/services/documented', …)`. */",
        'const example = "vi.mock(\'@/services/quoted\')";',
        "other.mock('@/services/not-vitest');",
      ].join('\n'),
      'src/tests/hooks/deep/nested/b.test.tsx': OWN,
      'src/tests/setup.ts': OWN,
      'src/tests/views/c.test.ts': OWN + OWN,
      'src/features/census/d.test.ts': OWN,
    });
    assert.deepEqual(countOwnModuleMocks(root), {
      'src/features': 1,
      'src/tests': 1,
      'src/tests/hooks': 6,
      'src/tests/views': 2,
    });
  });

  it('passes at the ceiling and fails above it, naming the boundary doubles', () => {
    const files = { 'src/tests/hooks/a.test.ts': OWN + OWN, 'src/tests/views/b.test.ts': OWN };
    const atCeiling = { 'src/tests/hooks': 2, 'src/tests/views': 1 };
    assert.equal(checkOwnModuleMockCeiling(createRoot(files, atCeiling)).status, 0);

    const grown = checkSourcePatterns(
      createRoot({ ...files, 'src/tests/hooks/new.test.ts': OWN }, atCeiling)
    );
    assert.equal(grown.status, 1);
    assert.ok(grown.stderr.includes('- src/tests/hooks: techo 2, ahora 3'));
    assert.ok(!grown.stderr.includes('src/tests/views'));
    for (const double of [
      'src/tests/factories/dailyRecordPortMocks.ts',
      'src/tests/support/censusTestHarness.tsx',
      'src/tests/emulator-ui o src/tests/rayen-import/rayenSyncAcceptance.test.ts',
    ]) {
      assert.ok(grown.stderr.includes(double));
    }
  });

  it('gives an area without an entry a ceiling of 0, also outside src/tests', () => {
    const result = checkOwnModuleMockCeiling(
      createRoot({ 'src/features/census/a.test.ts': OWN, 'src/tests/new-area/b.test.ts': OWN }, {})
    );
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes('- src/features: techo 0, ahora 1'));
    assert.ok(result.stderr.includes('- src/tests/new-area: techo 0, ahora 1'));
  });

  it('passes below the ceiling and says how to lower it', () => {
    const result = checkOwnModuleMockCeiling(
      createRoot({ 'src/tests/hooks/a.test.ts': OWN }, { 'src/tests/hooks': 3 })
    );
    assert.equal(result.status, 0);
    assert.ok(result.stdout.includes('src/tests/hooks 3 → 1'));
    assert.ok(result.stdout.includes(`npm run check:source-patterns -- ${LOWER_FLAG}`));
  });

  it('lowers ceilings to the current count and never raises them', () => {
    const root = createRoot(
      {
        'src/tests/hooks/a.test.ts': OWN,
        'src/tests/views/b.test.ts': OWN + OWN + OWN,
        'src/tests/utils/c.test.ts': "vi.mock('react');\n",
      },
      { 'src/tests/views': 2, 'src/tests/utils': 4, 'src/tests/hooks': 5 }
    );
    assert.deepEqual(lowerOwnModuleMockCeiling(root), { before: 11, after: 3 });
    const written = readFileSync(path.join(root, CEILING_PATH), 'utf8');
    assert.equal(
      written,
      `${JSON.stringify({ description: 'x', ceilings: { 'src/tests/hooks': 1, 'src/tests/views': 2 } }, null, 2)}\n`
    );
    assert.equal(checkOwnModuleMockCeiling(root).status, 1);
  });

  it('lowers through the CLI flag and then reports the result of the check', () => {
    const root = createRoot({ 'src/tests/hooks/a.test.ts': OWN }, { 'src/tests/hooks': 2 });
    const cli = spawnSync(process.execPath, [GUARD, LOWER_FLAG], { cwd: root, encoding: 'utf8' });
    assert.equal(cli.status, 0);
    assert.ok(cli.stdout.includes('Techo 2 → 1.'));
    assert.ok(cli.stdout.includes('(1 own-module mocks, ceiling 1)'));
  });
});
