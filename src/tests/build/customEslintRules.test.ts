import path from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const eslint = new ESLint({ cwd: ROOT });

const lintText = async (code: string, relativeFile: string) => {
  const [result] = await eslint.lintText(code, { filePath: path.join(ROOT, relativeFile) });
  return result.messages;
};

describe('application port boundary ESLint rule', () => {
  const messages = async (filePath: string, code: string) =>
    (await lintText(code, filePath)).filter(m => m.message.includes('puerto de aplicación'));
  const forms = [
    (p: string) => `import { x } from '${p}';`,
    (p: string) => `import('${p}');`,
    (p: string) => `export * from '${p}';`,
    (p: string) => `export { x } from '${p}';`,
    (p: string) => `require('${p}');`,
  ];

  for (const [index, form] of forms.entries()) {
    it(`enforces port access for syntax ${index}`, async () => {
      for (const file of [
        'src/features/census/Probe.ts',
        'src/hooks/Probe.ts',
        'src/components/Probe.ts',
        'src/application/Probe.ts',
      ]) {
        for (const module of [
          'repositories/ClinicalDocumentRepository',
          'integrations/censusEmailService',
        ]) {
          const relative = path.posix.relative(path.posix.dirname(file), `src/services/${module}`);
          for (const target of [`@/services/${module}`, `${relative}.ts`])
            expect(await messages(file, form(target))).toHaveLength(1);
        }
        expect(await messages(file, form('@/application/ports/clinicalDocumentPort'))).toEqual([]);
      }
      for (const file of [
        'src/application/ports/Probe.ts',
        'src/hooks/controllers/Probe.ts',
        'src/features/backup/Probe.ts',
        'src/services/Probe.ts',
        'src/features/census/Probe.test.ts',
        'src/features/census/Probe.spec.ts',
        'src/features/census/Probe.stories.ts',
        'src/features/census/Probe.d.ts',
      ])
        expect(
          await messages(file, form('@/services/repositories/ClinicalDocumentRepository'))
        ).toEqual([]);
    });
  }
});

describe('census controllers reach the browser only through the adapter', () => {
  const CONTROLLERS = 'src/features/census/controllers/';
  const messages = async (code: string, filePath: string) =>
    (await lintText(code, filePath)).filter(message => message.ruleId === 'no-restricted-globals');

  it.each([
    [`${CONTROLLERS}a.ts`, 'export const top = () => window.scrollTo(0, 0);'],
    [`${CONTROLLERS}a.ts`, 'export const x = () => globalThis.x;'],
    [`${CONTROLLERS}a.ts`, 'export const s = () => localStorage;'],
    [`${CONTROLLERS}a.ts`, 'export const title = () => document.title;'],
    [`${CONTROLLERS}a.ts`, 'export const copy = () => navigator.clipboard;'],
    [`${CONTROLLERS}censusBrowserRuntimeAdapter.ts`, 'export const x = () => window.x;'],
    [`${CONTROLLERS}nested/a.tsx`, 'export const title = () => document.title;'],
    [`${CONTROLLERS}a.ts`, "export const hasWindow = () => typeof window !== 'undefined';"],
    [`${CONTROLLERS}a.ts`, 'export const pass = (use: (w: unknown) => void) => use(window);'],
  ])('rejects the browser global in %s: %s', async (filePath, code) => {
    const [message] = await messages(code, filePath);
    expect(message?.message).toContain('censusBrowserRuntimeAdapter.ts');
  });

  it.each([
    ['a comment that names it', `${CONTROLLERS}a.ts`, '// document.title\nexport const x = 1;'],
    [
      'a parameter named document',
      `${CONTROLLERS}a.ts`,
      'export const title = (document: { title: string }) => document.title;',
    ],
    [
      'a property named like a global',
      `${CONTROLLERS}a.ts`,
      'export const read = (runtime: { localStorage: string }) => runtime.localStorage;',
    ],
    ['a census controller test', `${CONTROLLERS}a.test.ts`, 'export const x = () => window.x;'],
    [
      'a census file outside the controllers',
      'src/features/census/components/a.ts',
      'export const title = () => document.title;',
    ],
  ])('accepts %s', async (_why, filePath, code) => {
    expect(await messages(code, filePath)).toEqual([]);
  });
});

describe('Layer 0 (pure core) React and JSX restriction', () => {
  it('rejects explicit React imports in Layer 0 modules', async () => {
    const messages = await lintText(
      "import { lazy } from 'react';\nexport const probe = lazy;\n",
      'src/utils/layer0Probe.ts'
    );
    expect(messages.some(m => m.ruleId === 'no-restricted-imports')).toBe(true);
  });

  it('rejects automatic-runtime JSX elements and fragments in Layer 0 .tsx files', async () => {
    const elementMessages = await lintText(
      'export const placeholder = <span />;\n',
      'src/shared/layer0Probe.tsx'
    );
    expect(elementMessages.some(m => m.ruleId === 'no-restricted-syntax')).toBe(true);

    const fragmentMessages = await lintText(
      'export const fragment = <>ok</>;\n',
      'src/domain/layer0Probe.tsx'
    );
    expect(fragmentMessages.some(m => m.ruleId === 'no-restricted-syntax')).toBe(true);
  });

  it('allows pure TypeScript modules in Layer 0', async () => {
    const messages = await lintText(
      'export const add = (left: number, right: number): number => left + right;\n',
      'src/utils/layer0Probe.ts'
    );
    expect(messages).toEqual([]);
  });
});

describe('remote reads use the admission boundary', () => {
  const filePath = 'src/services/repositories/dailyRecordReadProbe.ts';
  const violations = async (code: string, targetPath = filePath) =>
    (await lintText(code, targetPath)).filter(
      message => message.ruleId === 'admission/remote-reads'
    );

  it.each([
    "import { HangaRoaDatabase } from '@/services/storage/indexeddb/indexedDbDatabase';",
    "import { HangaRoaDatabase as Store } from '../storage/indexeddb/indexedDbDatabase.ts';",
    "import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';",
    "import { createMockDatabase } from '@/services/storage/indexeddb/indexedDbMockFactory';",
    "import Dexie from 'dexie';",
    "import { localPersistence } from '@/services/storage/localpersistence/localPersistenceService';",
    "import { saveRecordStrict as write } from '@/services/storage/indexeddb/indexedDbRecordService';",
    "import * as storage from '@/services/storage/indexeddb/indexedDbRecordService';",
    "export { HangaRoaDatabase } from '@/services/storage/indexeddb/indexedDbDatabase';",
    "const module = import('../storage/indexeddb/indexedDbDatabase');",
    "const module = require('@/services/storage/indexeddb/indexedDbCore');",
    "indexedDB.open('HangaRoaDB');",
    "window.indexedDB.open('HangaRoaDB');",
    "globalThis['indexedDB'].open('HangaRoaDB');",
  ])('rejects a raw storage route: %s', async code => {
    expect(await violations(code)).not.toHaveLength(0);
  });

  it('keeps reads, admission, types and explicit user commands available', async () => {
    expect(
      await violations(`
      import { getRecordForDateStrict, captureLocalRecordBase, inspectLocalRecordAdmission, admitLocalRecords, type LocalRecordBase } from '@/services/storage/indexeddb/indexedDbRecordService';
      import { save } from './dailyRecordRepositoryWriteService';
    `)
    ).toEqual([]);
    expect(
      await violations(
        "import { saveRecordStrict } from '@/services/storage/indexeddb/indexedDbRecordService';",
        'src/services/repositories/dailyRecordRepositoryWriteService.ts'
      )
    ).toEqual([]);
  });
});

describe('SAVE-03: only the queue modules remove queue tasks or the local database', () => {
  const violations = async (code: string, filePath = 'src/services/storage/newResetPath.ts') =>
    (await lintText(code, filePath)).filter(message => message.ruleId === 'queue/removal-home');

  it.each([
    'await hospitalDB.syncQueue.delete(taskId);',
    'await db.syncQueue.bulkDelete(ids);',
    'await hospitalDB.syncQueue.clear();',
    "await hospitalDB.syncQueue.where('status').equals('FAILED').delete();",
    'await hospitalDB?.syncQueue!.delete(taskId);',
    "await hospitalDB['syncQueue'].clear();",
    "await hospitalDB.table('syncQueue').clear();",
    'await hospitalDB.delete();',
    "await Dexie.delete('HangaRoaDB');",
    "window.indexedDB.deleteDatabase('HangaRoaDB');",
    'const q = db.syncQueue; await q.clear();',
    'const { syncQueue } = db; await syncQueue.clear();',
    'const { syncQueue: queue = db.syncQueue } = db; await queue.delete(taskId);',
    "const q = db.table('syncQueue'); await q.bulkDelete(ids);",
    'const q = hospitalDB.syncQueue as Table; const r = q; await r.delete(taskId);',
    "const q = db.syncQueue; const r = q; await r.where('status').equals('FAILED').delete();",
    'const run = () => { const r = q; r.clear(); }; const q = db.syncQueue; run();',
  ])('rejects a new removal route and names the fix: %s', async code => {
    const [message] = await violations(code);
    expect(message?.message).toContain(
      'Solo dexieSyncQueueStore, dexieSyncQueueAuthorityAck, dexieSyncQueueQuarantine e indexedDbDeleteController borran tareas de la cola'
    );
  });

  it('keeps reads, updates and other stores available everywhere', async () => {
    expect(
      await violations(`
      await hospitalDB.syncQueue.update(taskId, { status: 'PENDING' });
      await hospitalDB.syncQueue.where('status').equals('PENDING').toArray();
      await hospitalDB.errorLogs.where('timestamp').below(cutoff).delete();
      pendingByDate.clear();
      registry.delete(key);
      const logs = db.errorLogs; await logs.clear();
      const { errorLogs } = db; await errorLogs.clear();
    `)
    ).toEqual([]);
  });

  it('tells a queue alias apart from a same-named store in another scope', async () => {
    expect(
      await violations(`
      const read = () => { const q = db.syncQueue; return q.toArray(); };
      const reset = (q: Map<string, number>) => q.clear();
    `)
    ).toEqual([]);
  });

  it.each([
    'let q = db.syncQueue; q = new Map(); q.clear();',
    'let q = new Map(); q.clear(); q = db.syncQueue;',
  ])('does not follow let bindings, so a reassigned Map stays clear: %s', async code => {
    expect(await violations(code)).toEqual([]);
  });

  it('lets the queue modules remove tasks', async () => {
    expect(
      await violations(
        'await hospitalDB.syncQueue.delete(taskId);',
        'src/services/storage/sync/dexieSyncQueueQuarantine.ts'
      )
    ).toEqual([]);
  });

  it.each([
    'localStorage.clear();',
    'window.localStorage.clear();',
    'sessionStorage.clear();',
    "localStorage.removeItem('hhr_pending_daily_record_patches_v1');",
    "window.localStorage?.setItem('hhr_pending_daily_record_patches_v1', '{}');",
    'localStorage.removeItem(PENDING_DAILY_RECORD_PATCH_STORAGE_KEY);',
  ])(
    'rejects indiscriminate storage clears or pending-patch mutation outside its controller: %s',
    async code => {
      const [message] = await violations(code);
      expect(message?.message).toContain('hhr_pending_daily_record_patches_v1');
    }
  );

  it('allows pending-patch reads everywhere and writes only inside dailyRecordPendingPatchController', async () => {
    expect(
      await violations(
        "window.localStorage?.getItem('hhr_pending_daily_record_patches_v1');",
        'src/services/storage/indexeddb/indexedDbLocalHygieneService.ts'
      )
    ).toEqual([]);
    expect(
      await violations(
        'localStorage.removeItem(PENDING_DAILY_RECORD_PATCH_STORAGE_KEY);',
        'src/hooks/controllers/dailyRecordPendingPatchController.ts'
      )
    ).toEqual([]);
  });
});
