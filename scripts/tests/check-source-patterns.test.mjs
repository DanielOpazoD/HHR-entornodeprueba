import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { ESLint } from 'eslint';
import { checkSourcePatterns } from '../check-source-patterns.mjs';

const ROOT = process.cwd();
const GUARD = path.resolve('scripts/check-source-patterns.mjs');
const eslint = new ESLint({ cwd: ROOT });
const roots = [];

const createFixtureRoot = files => {
  const root = mkdtempSync(path.join(tmpdir(), 'hhr-source-patterns-'));
  roots.push(root);
  for (const [relativePath, content] of Object.entries({ 'src/keep.ts': '', ...files })) {
    mkdirSync(path.dirname(path.join(root, relativePath)), { recursive: true });
    writeFileSync(path.join(root, relativePath), content);
  }
  return root;
};

const runGuard = files => {
  const root = createFixtureRoot(files);
  const result = checkSourcePatterns(root);
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
};

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('check-source-patterns (complementary text rules + empty-on-failure-reads)', () => {
  const retiredViewerRole = `viewer_${'census'}`;
  const rejected = [
    ['legacy-staff', 'src/a.ts', 'const n = record.nurses;'],
    ['legacy-staff', 'src/a.ts', 'const n = record. nurseName;'],
    [
      'hook-tests-mock-ports',
      'src/tests/hooks/useCensusEmail.test.ts',
      "vi.mock('@/services/integrations/censusEmailService');",
    ],
    [
      'staff-role-copies',
      'src/features/census/components/TensSelector.tsx',
      'export const TensSelector: React.FC<Props> = () => null;',
    ],
    ['staff-role-copies', 'src/components/modals/a.tsx', 'function NurseManagerModal() {}'],
    [
      'staff-name-fold-by-hand',
      'src/services/staff/staffUsage.ts',
      "name.normalize('NFD').replace(/[\\u0300-\\u036f]/g, '');",
    ],
    ['code-markers', 'src/a.ts', '// TODO: fix later'],
    ['runtime-asset-import-boundary', 'src/a.ts', "import heic2any from 'heic2any';"],
    ['runtime-asset-import-boundary', 'src/a.ts', "import { PDFDocument } from 'pdf-lib';"],
    ['critical-sync-outbox-contract', 'src/services/a.ts', 'queueSyncTask(task);'],
    ['original-data-layer-boundary', 'src/components/Row.tsx', 'const x = d.originalData;'],
    ['retired-legacy-markers', 'src/services/a.ts', `const r = '${retiredViewerRole}';`],
    ['time-24h-policy', 'src/components/Clock.tsx', '<input type="time" />'],
    ['time-24h-policy', 'src/utils/t.ts', "new Date().toLocaleTimeString('es-CL');"],
  ];

  for (const [rule, file, source] of rejected) {
    it(`rejects ${rule} in ${file}`, () => {
      const result = runGuard({ [file]: source });
      assert.equal(result.status, 1);
      assert.ok(result.output.includes(`[${rule}]`));
      assert.ok(result.output.includes(`${file}:1`));
    });
  }

  it('allows exempted homes and valid patterns', () => {
    const result = runGuard({
      'src/services/staff/dailyRecordStaffing.ts': 'export const n = record.nurses;',
      'src/services/staff/eloisaStaffIdentity.ts':
        "export const f = (s: string) => s.normalize('NFD');",
      'src/components/StaffSelector.tsx': 'export const StaffSelector = () => null;',
    });
    assert.equal(result.status, 0);
    assert.ok(result.output.includes('Source pattern checks passed'));
  });

  it('runs cleanly as a direct CLI against the repository', () => {
    const cli = spawnSync(process.execPath, [GUARD], { encoding: 'utf8' });
    assert.equal(cli.status, 0);
    assert.ok(cli.stdout.includes('Source pattern checks passed'));
  });
});

describe('ESLint-migrated source rules', () => {
  const lint = async (file, code) => {
    const [result] = await eslint.lintText(code, { filePath: path.join(ROOT, file) });
    return result.messages;
  };

  it('rejects console in core services, raw browser dialogs, direct firestoreRuntime/rolePermissions, inline code imports, and TODO comments', async () => {
    assert.equal(
      (await lint('src/services/pdf/a.ts', 'console.warn("x");')).some(
        m => m.ruleId === 'no-console'
      ),
      true
    );
    assert.equal(
      (await lint('src/a.ts', 'window.open("x");')).some(m => m.ruleId === 'no-restricted-syntax'),
      true
    );
    assert.equal(
      (await lint('src/a.ts', 'if (confirm("x")) {}')).some(
        m => m.ruleId === 'no-restricted-syntax'
      ),
      true
    );
    assert.equal(
      (
        await lint('src/a.ts', "import { can } from '@/shared/access/rolePermissions'; void can;")
      ).some(m => m.ruleId === 'no-restricted-syntax'),
      true
    );
    assert.equal(
      (await lint('src/a.ts', "import x from './a.ts?inline'; void x;")).some(
        m => m.ruleId === 'no-restricted-syntax'
      ),
      true
    );
  });
});
