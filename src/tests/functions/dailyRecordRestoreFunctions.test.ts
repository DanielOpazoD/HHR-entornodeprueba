import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  harness,
  record,
  episode,
  Timestamp,
  DATE,
  NOW,
  DAY,
  CONTEXT,
  createDailyRecordWriteAuthorityFunctions,
} from './dailyRecordRestore.test-support';

const runPreview = (h: ReturnType<typeof harness>, data: unknown, context = CONTEXT) =>
  h.api.previewDailyRecordRestoreSantiago.run({ data, ...context });
const runRestore = (
  h: ReturnType<typeof harness>,
  data: unknown,
  context: Record<string, unknown> = CONTEXT
) => h.api.restoreDailyRecordSantiago.run({ data, ...context });

describe('daily record administrative restore', () => {
  it.each(['viewer', 'editor', 'nurse_hospital', 'doctor'])(
    'rejects %s before clinical reads',
    async role => {
      const h = harness(role);
      for (const callable of [
        h.api.previewDailyRecordRestoreSantiago,
        h.api.restoreDailyRecordSantiago,
      ])
        await expect(callable.run({ data: h.request, ...CONTEXT })).rejects.toMatchObject({
          code: 'permission-denied',
        });
      expect(h.reads()).toBe(0);
      expect(h.log).toHaveLength(0);
    }
  );
  it('rejects unauthenticated callers', async () => {
    const h = harness();
    await expect(runRestore(h, h.request, {})).rejects.toMatchObject({
      code: 'unauthenticated',
    });
  });
  it.each([
    { date: '2026-02-30' },
    { date: '../day' },
    { readTime: 'invalid' },
    { readTime: '2026-02-30T14:00:00Z' },
    { readTime: '2026-11-01T14:00:01Z' },
    { readTime: '2026-11-02T00:00:00Z' },
    { readTime: '2026-10-20T00:00:00Z' },
    { backupId: '../copy' },
  ])('rejects invalid source %j without writes', async invalid => {
    const h = harness();
    await expect(runPreview(h, { ...h.source, ...invalid })).rejects.toThrow();
    expect(h.reads()).toBe(0);
    expect(h.log).toHaveLength(0);
  });
  it('compares recognizable identities, movements, documents and clinical warnings without full data', async () => {
    const h = harness();
    const result = await runPreview(h, h.source);
    expect(result.current).toMatchObject({
      revision: 10,
      lastUpdated: record().lastUpdated,
      occupiedBeds: [{ rut: 'PAS-123', documentType: 'Pasaporte', clinicalEpisodeId: 'episode-1' }],
      clinicalCribs: [{ clinicalEpisodeId: 'episode-rn' }],
      discharges: [{ patientName: 'Alta sintética' }],
      episodeDocuments: [{ clinicalEpisodeId: 'episode-1', currentGeneration: true }],
    });
    expect(result.current.warnings).toHaveLength(3);
    expect(result.current.beds).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain('vitalSignsHistory');
    expect(h.log).toHaveLength(0);
  });
  it('propagates failed historical and current reads as failure, never an empty day', async () => {
    const h = harness();
    h.failRead();
    await expect(runPreview(h, h.source)).rejects.toMatchObject({
      code: 'unavailable',
    });
    const missing = harness();
    missing.docs.delete(DAY);
    await expect(runPreview(missing, missing.source)).rejects.toMatchObject({ code: 'not-found' });
  });
  it.each([
    { confirmationDate: '2026-10-31' },
    { expectedLastUpdated: '2026-11-01T15:31:00.000Z' },
    { expectedLastUpdated: null },
  ])('rejects confirmation/version %j atomically', async invalid => {
    const h = harness();
    await expect(runRestore(h, { ...h.request, ...invalid })).rejects.toThrow();
    expect(h.docs.get(DAY)).toEqual(record());
    expect(h.log).toHaveLength(0);
  });
  it('detects a concurrent edit on transaction retry without committing backup or overwrite', async () => {
    const h = harness();
    h.concurrent(() => h.docs.set(DAY, { ...record(), lastUpdated: '2026-11-01T15:59:00.000Z' }));
    await expect(runRestore(h, h.request)).rejects.toMatchObject({
      code: 'aborted',
    });
    expect(h.log).toHaveLength(0);
  });
  it('backs up complete state first, restores a new revision and atomically audits the administrator', async () => {
    const h = harness();
    h.docs.set(`${DAY}/clinicalDerived/later`, episode('later'));
    const result = await runRestore(h, h.request);
    expect(result).toMatchObject({ success: true, revision: 11 });
    const backup = h.docs.get(`${DAY}/conflictSnapshots/${result.backupId}`);
    expect(backup?.record).toEqual(record());
    expect(backup?.episodeBackupIds).toHaveLength(2);
    expect(backup?.expireAt).toEqual(Timestamp.fromMillis(NOW + 48 * 3600000));
    expect(h.log[0].path).toContain('/conflictSnapshots/');
    const restored = h.docs.get(DAY);
    expect(restored?.meta).toMatchObject({ revision: 11, lastChangedPaths: ['*'] });
    expect(restored?.lastUpdated).toEqual(Timestamp.fromMillis(NOW));
    const doc = h.docs.get(`${DAY}/clinicalDerived/episode-1`);
    expect(doc).toMatchObject({ dayRevision: 11, vitalSignsHistory: [{ pulse: 65 }] });
    expect(doc?.layoutGeneration).not.toBe('original');
    expect(h.docs.get(`${DAY}/clinicalDerived/later`)).toEqual(episode('later'));
    expect(h.log.find(write => write.path.includes('/auditLogs/'))?.data).toMatchObject({
      action: 'CONFLICT_VERSION_RESTORED',
      userId: 'admin@example.com',
      userUid: 'synthetic-admin',
      details: { event: 'daily_record_restored', source: h.source, backupId: result.backupId },
    });
  });
  it.each(['/conflictSnapshots/', '/auditLogs/', '/clinicalDerived/'])(
    'a commit failure at %s leaves the day unchanged',
    async path => {
      const h = harness();
      h.failCommit(path);
      await expect(runRestore(h, h.request)).rejects.toMatchObject({
        code: 'unavailable',
      });
      expect(h.docs.get(DAY)).toEqual(record());
      expect(h.log).toHaveLength(0);
    }
  );
  it('undoes from the exact pre-restore copy, with another backup and increasing revision', async () => {
    const h = harness();
    const first = await runRestore(h, h.request);
    const source = { date: DATE, backupId: first.backupId };
    const preview = await runPreview(h, source);
    expect(preview.selected.revision).toBe(10);
    const undo = await runRestore(h, {
      ...source,
      expectedLastUpdated: first.lastUpdated,
      confirmationDate: DATE,
    });
    expect(undo.revision).toBe(12);
    expect(h.docs.get(`${DAY}/clinicalDerived/episode-1`)).toMatchObject({
      vitalSignsHistory: [{ pulse: 80 }],
      dayRevision: 12,
    });
    expect(h.docs.has(`${DAY}/conflictSnapshots/${undo.backupId}`)).toBe(true);
  });
  it('refuses an expired or incomplete undo backup', async () => {
    const h = harness();
    const first = await runRestore(h, h.request);
    const root = h.docs.get(`${DAY}/conflictSnapshots/${first.backupId}`);
    h.docs.delete(`${DAY}/conflictSnapshots/${first.backupId}_ep_0`);
    await expect(runPreview(h, { date: DATE, backupId: first.backupId })).rejects.toMatchObject({
      code: 'failed-precondition',
    });
    h.docs.set(`${DAY}/conflictSnapshots/${first.backupId}`, {
      ...root,
      expireAt: Timestamp.fromMillis(NOW - 1),
    });
    await expect(runPreview(h, { date: DATE, backupId: first.backupId })).rejects.toMatchObject({
      code: 'not-found',
    });
  });
  it('rejects large 300KB episode sets rather than splitting the replacement into batches', async () => {
    const h = harness();
    for (let i = 0; i < 20; i++)
      h.docs.set(`${DAY}/clinicalDerived/big-${i}`, {
        ...episode(`big-${i}`),
        padding: 'x'.repeat(300000),
      });
    await expect(runRestore(h, h.request)).rejects.toMatchObject({
      code: 'resource-exhausted',
    });
    expect(h.log).toHaveLength(0);
    expect(h.docs.get(DAY)).toEqual(record());
  });
  it('restoring an embedded day leaves later episode documents invisible without deleting them', async () => {
    const h = harness();
    Reflect.deleteProperty(h.historical.record, 'clinicalDerivedLayout');
    h.historical.docs = [];
    await runRestore(h, h.request);
    expect(h.docs.get(DAY)?.clinicalDerivedLayout).toBeUndefined();
    expect(h.docs.get(`${DAY}/clinicalDerived/episode-1`)).toEqual(episode());
  });
  it('rejects a pending full save from another team against the restored version', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    try {
      const h = harness();
      await runRestore(h, h.request);
      h.log.length = 0;
      const authority = createDailyRecordWriteAuthorityFunctions({
        firestore: h.firestore,
        Timestamp,
        resolveRoleForEmail: async () => 'admin',
      });
      await expect(
        authority.saveDailyRecordWithClinicalAuthoritySantiago.run({
          data: {
            date: DATE,
            record: record(),
            expectedLastUpdated: record().lastUpdated,
            mode: 'enforced',
            origin: 'direct_save',
            syncContract: {
              mutationId: 'pending-other-team',
              baseRevision: 10,
              changedPaths: ['*'],
            },
          },
          ...CONTEXT,
        })
      ).rejects.toMatchObject({ code: 'aborted' });
      expect(h.log.filter(write => write.path === DAY)).toHaveLength(0);
      expect(h.docs.get(DAY)?.meta).toMatchObject({ revision: 11 });
    } finally {
      vi.useRealTimers();
    }
  });
  it('rejects incoherent episode documents and unsupported layouts without writing', async () => {
    const h = harness();
    h.historical.docs[0].data.dayRevision = 50;
    await expect(runRestore(h, h.request)).rejects.toMatchObject({
      code: 'failed-precondition',
    });
    expect(h.log).toHaveLength(0);
    h.historical.docs[0].data.dayRevision = 3;
    h.historical.record.clinicalDerivedLayout.version = 2;
    await expect(runPreview(h, h.source)).rejects.toMatchObject({
      code: 'failed-precondition',
    });
  });
  it('can repair a current day whose episode revision is inconsistent, keeping the complete prior copy', async () => {
    const h = harness();
    h.docs.set(`${DAY}/clinicalDerived/episode-1`, { ...episode(), dayRevision: 500 });
    const result = await runRestore(h, h.request);
    expect(result.success).toBe(true);
    expect(h.docs.get(`${DAY}/clinicalDerived/episode-1`)?.dayRevision).toBe(11);
    expect(h.docs.get(`${DAY}/conflictSnapshots/${result.backupId}_ep_0`)?.document).toMatchObject({
      dayRevision: 500,
    });
  });
  it('refuses excessive write counts before any commit', async () => {
    const h = harness();
    for (let i = 0; i < 201; i++)
      h.docs.set(`${DAY}/clinicalDerived/small-${i}`, episode(`small-${i}`));
    await expect(runRestore(h, h.request)).rejects.toMatchObject({
      code: 'resource-exhausted',
    });
    expect(h.log).toHaveLength(0);
  });
});

describe('daily record restore deployed inventory', () => {
  it('exports both Santiago Gen 2 1GB callables, omits retired Gen 1 twins, and verifies them on deploy', () => {
    const output = execFileSync(
      process.execPath,
      [
        '-e',
        `
      const all = require('./functions');
      for (const retired of ['previewDailyRecordRestore', 'restoreDailyRecord']) {
        if (all[retired]) throw new Error('Retired Gen 1 callable still exported: ' + retired);
      }
      for (const name of ['previewDailyRecordRestoreSantiago', 'restoreDailyRecordSantiago']) {
        const f = all[name];
        if (!f) throw new Error('Missing callable ' + name);
        console.log(JSON.stringify({ name, endpoint: f.__endpoint }));
      }
    `,
      ],
      { cwd: process.cwd(), encoding: 'utf8' }
    );
    const regionSpecs = execFileSync(
      process.execPath,
      ['scripts/list-firebase-function-targets.mjs', '--region-specs'],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: {
          ...process.env,
          HHR_NURSING_HANDOFF_DEVICE_ORIGIN: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        },
      }
    )
      .trim()
      .split('\n');
    const workflow = readFileSync('.github/workflows/deploy-functions.yml', 'utf8');
    expect(workflow).toContain('node scripts/list-firebase-function-targets.mjs --region-specs');
    for (const name of ['previewDailyRecordRestoreSantiago', 'restoreDailyRecordSantiago']) {
      expect(output).toContain(name);
      expect(regionSpecs).toContain(`${name}@southamerica-west1`);
    }
    expect(output).toContain('southamerica-west1');
    expect(output).toContain('1024');
    expect(output).toContain('540');
  });
});
