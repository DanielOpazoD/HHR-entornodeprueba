import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import {
  approveMonthV3InTx,
  archiveTestHistoryCapture,
  buildDischarge,
  buildTestV2OfficialReport,
  capturePath,
  createControllableHospital,
  dayRevisionPath,
  extractApprovalDays,
  extractKnownDays,
  getMonthIndex,
  HOSPITAL_PATH,
  interceptRunTransaction,
  monthGuardPath,
  monthIndexPath,
  observationPath,
  officialReportPath,
  patchMonthDay,
  patchMonthIndex,
  putCompleteCapture,
  putDailyRecord,
  putTestObservation,
  putTestVerifiedContext,
  readControlMonth,
  readFullMonth,
  saveTestCensusApproval,
  seedEmptyMonthDays,
  seedIntegrityBedDay,
  seedObservedMonth,
  seedSingleBedDay,
  setupRayenSyncRecord,
  tamperDoc,
  type ControllableHospitalEnv,
  type MonthIndexDoc,
} from '@/tests/support/cudyrMonthStoreHospital';

const require = createRequire(import.meta.url);
const { readMonthProjection } = require('../../../functions/lib/cudyr/cudyrMonthStore.js');
const {
  readIndicatorSummary,
  readRecoveryPlan,
} = require('../../../functions/lib/cudyr/cudyrMonthQueries.js');
const { hasValidSummaryDigest } = require('../../../functions/lib/cudyr/cudyrMonthPayloadCodec.js');
const engine = require('../../../functions/lib/generated/cudyrProjectionEngine.cjs');
const { EventEmitter } = require('node:events');
const firebaseHttps = require('firebase-functions/v2/https');

const actor = { uid: 'u-r13', email: 'admin@example.com', name: 'Admin R13', role: 'admin' };
const nowSep = new Date('2026-09-05T18:00:00.000Z');
const nowOct = new Date('2026-10-05T18:00:00.000Z');

const clinicalBed = (
  clinicalEpisodeId: string,
  patientName: string,
  admissionDate: string,
  rut = '11.111.111-1'
) => ({
  patientName,
  rut,
  clinicalEpisodeId,
  bedMode: 'Cama',
  admissionDate,
  admissionTime: '08:00',
  pathology: 'Dx',
  specialty: 'Medicina Interna',
});

const seedSepIntegrityMonth = async (epId: string) => {
  const env = createControllableHospital();
  seedObservedMonth(env, '2026-09', epId, '2026-09-04T18:00:00.000Z', { mode: 'integrity' });
  const mat = await readControlMonth(env.hospital, '2026-09', nowOct);
  return { env, mat };
};

describe('cudyrMonthStore: integridad del índice mensual y de la aprobación', () => {
  describe('Round 13–26 server concurrency, evidence, serializer, recovery & approval invariants', () => {
    it('R13-01: aborts and retries concurrent Aug 30 materialization when a Sep 2 capture adds a retroactive Aug 29 discharge', async () => {
      const env = createControllableHospital();
      seedEmptyMonthDays(env, '2026-08', { skip: [30] });
      const init = await readControlMonth(env.hospital, '2026-08', nowSep);
      expect(init.days['2026-08-29'].state).toBe('conforme');
      expect(init.days['2026-08-30'].state).not.toBe('conforme');

      putDailyRecord(env, '2026-08-30', {
        lastUpdated: '2026-09-02T09:00:00.000Z',
        beds: { R1: clinicalBed('ep-r1301', 'Pac R1301', '2026-08-28') },
      });
      setupRayenSyncRecord(
        env,
        '2026-09-02',
        'run-r1301',
        {
          discharges: [
            buildDischarge('ep-r1301', '2026-08-29', '10:00', {
              id: 'dis-r1301',
              patientName: 'Pac R1301',
              admissionDate: '2026-08-28',
              status: 'Vivo',
            }),
          ],
        },
        '2026-09-02T15:00:00.000Z'
      );

      let fired = false;
      env.setBeforeNextTx(async () => {
        if (fired) return;
        fired = true;
        await archiveTestHistoryCapture(env, {
          authorityDate: '2026-09-02',
          runId: 'run-r1301',
          clinicalEpisodeId: 'ep-r1301',
          observedAt: '2026-09-02T16:00:00.000Z',
          captureId: 'cap-r1301-late-0001',
          actor,
        });
      });
      const afterRace = await readControlMonth(env.hospital, '2026-08', nowSep);
      expect(fired).toBe(true);
      expect(afterRace.days['2026-08-30'].eligible).toBe(0);
      const clean = await readControlMonth(env.cloneCleanSources().hospital, '2026-08', nowSep);
      expect(afterRace.days['2026-08-30'].eligible).toBe(clean.days['2026-08-30'].eligible);
    });

    it('R13-04: allows two valid episodes sharing one captureId across multi-part captures without conflict', async () => {
      const env = createControllableHospital();
      putDailyRecord(env, '2026-09-01', {
        beds: {
          R1: clinicalBed('ep-r1304a', 'Pac A', '2026-09-01', '11.111.111-1'),
          R2: clinicalBed('ep-r1304b', 'Pac B', '2026-09-01', '22.222.222-2'),
        },
      });
      const seedMultiPart = (epId: string, rut: string, totalEvals: number) => {
        const ids: string[] = [];
        for (let i = 0; i < totalEvals; i += 1) {
          const oid = `obs-${epId}-${i}`;
          ids.push(oid);
          const dayIso = i === 0 ? '2026-09-01' : '2026-08-20';
          putTestObservation(env, oid, {
            censusDate: dayIso,
            captureCensusDate: '2026-09-01',
            clinicalEpisodeId: epId,
            eventKey: `ev-${epId}-${i}`,
            sourceEvaluationId: `s-${epId}-${i}`,
            recordedAt: `${dayIso}T21:${String(i % 60).padStart(2, '0')}:00-05:00`,
            capturedAt: '2026-09-02T18:00:00.000Z',
            captureContexts: [{ clinicalEpisodeId: epId, rut, patientName: `Pac ${epId}` }],
            isDeleted: false,
            minimal: true,
          });
        }
        for (const [part, slice] of [
          [0, ids.slice(0, 32)],
          [1, ids.slice(32)],
        ] as const) {
          putCompleteCapture(env, `cap-${epId}-p${part}`, {
            censusDate: '2026-09-01',
            clinicalEpisodeId: epId,
            observedAt: '2026-09-02T18:00:00.000Z',
            observationIds: slice,
            captureId: 'shared-sync-capture-id',
            part,
            totalParts: 2,
            totalEvaluations: totalEvals,
            minimal: true,
          });
        }
      };
      seedMultiPart('ep-r1304a', '11.111.111-1', 33);
      seedMultiPart('ep-r1304b', '22.222.222-2', 34);
      const full = await readFullMonth(env.hospital, '2026-09', nowOct);
      expect(full.days['2026-09-01'].state).toBe('conforme');
      expect(full.readIncomplete).toBe(false);
    });

    it('R13-05: returns normalized Firestore doc IDs in detail=full when observations or captures omit internal id', async () => {
      const env = createControllableHospital();
      seedIntegrityBedDay(env, '2026-09-30', 'ep-r1305a', 'C2', '2026-10-02T18:00:00.000Z');
      seedIntegrityBedDay(env, '2026-10-01', 'ep-r1305b', 'C3', '2026-10-03T18:00:00.000Z');
      for (const path of [
        observationPath('obs-ep-r1305a-2026-09-30'),
        capturePath('cap-ep-r1305a-2026-09-30'),
        observationPath('obs-ep-r1305b-2026-10-01'),
        capturePath('cap-ep-r1305b-2026-10-01'),
      ]) {
        tamperDoc(env, path, doc => {
          delete doc.id;
        });
      }
      const fullSep = await readFullMonth(env.hospital, '2026-09', nowOct);
      const fullOct = await readFullMonth(env.hospital, '2026-10', nowOct);
      expect(fullSep.readIncomplete).toBe(false);
      expect(fullOct.readIncomplete).toBe(false);
      expect(fullSep.evidence.observations[0].id).toBe('obs-ep-r1305a-2026-09-30');
      expect(fullSep.evidence.captures[0].id).toBe('cap-ep-r1305a-2026-09-30');
      expect(fullOct.evidence.observations[0].id).toBe('obs-ep-r1305b-2026-10-01');
      expect(fullOct.evidence.captures[0].id).toBe('cap-ep-r1305b-2026-10-01');
    });

    it('R13-06: throws data-loss when cross-month boundary revision 2026-10-01_r1 is deleted mid-publish', async () => {
      const env = createControllableHospital();
      seedIntegrityBedDay(env, '2026-10-01', 'ep-r1306', 'C2', '2026-10-03T18:00:00.000Z');
      const oct = await readControlMonth(env.hospital, '2026-10', nowOct);
      expect(oct.days['2026-10-01'].state).toBe('conforme');
      seedIntegrityBedDay(env, '2026-09-30', 'ep-r1306', 'C2', '2026-10-03T18:00:00.000Z');
      env.setBeforeNextTx(async () => {
        env.del(dayRevisionPath('2026-10', '2026-10-01', oct.days['2026-10-01'].revision));
      });
      await expect(readControlMonth(env.hospital, '2026-09', nowOct)).rejects.toMatchObject({
        code: 'data-loss',
      });
    });

    it('R13-10: keeps onCall HTTP serialization of first materialization identical to client contentDigest', async () => {
      const env = createControllableHospital();
      seedIntegrityBedDay(env, '2026-09-01', 'ep-r1310', 'C2', '2026-09-04T18:00:00.000Z');
      const callable = firebaseHttps.onCall(() =>
        readControlMonth(env.hospital, '2026-09', nowOct)
      );
      const serialized = await new Promise<{ result: Record<string, unknown> }>(resolve => {
        const req = {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          header(k: string) {
            return this.headers[k.toLowerCase() as keyof typeof this.headers];
          },
          body: { data: {} },
        };
        const emitter = new EventEmitter();
        const res = Object.assign(emitter, {
          statusCode: 200,
          setHeader() {},
          getHeader() {},
          status(c: number) {
            this.statusCode = c;
            return this;
          },
          send(body: { result: Record<string, unknown> }) {
            resolve(body);
            emitter.emit('finish');
          },
        });
        callable(req, res);
      });
      const wireReply = serialized.result as {
        days: Record<string, { contentDigest?: string }>;
        changedDays: Array<{
          date: string;
          rows: unknown[];
          coverage: unknown;
          archive: unknown;
          exclusions: unknown[];
          issues: string[];
        }>;
      };
      const ch = wireReply.changedDays.find(d => d.date === '2026-09-01')!;
      const wireDigest = await engine.cudyrDayClientContentDigest({
        date: '2026-09-01',
        rows: ch.rows,
        coverage: ch.coverage,
        archive: ch.archive,
        exclusions: ch.exclusions,
        issues: ch.issues,
      });
      expect(wireDigest).toBe(wireReply.days['2026-09-01'].contentDigest);
    });

    it('R13-11 & R13-12: rejects tampered approver UID across reads and self-heals missing conforme contentDigest', async () => {
      const { env, mat } = await seedSepIntegrityMonth('ep-r1311');
      const day1 = getMonthIndex(env, '2026-09').days['2026-09-01']!;
      const origDigest = day1.contentDigest;
      const origRev = day1.revision;
      patchMonthDay(env, '2026-09', '2026-09-01', d => {
        delete d.contentDigest;
      });
      const days = extractApprovalDays(mat);

      await expect(
        saveTestCensusApproval(env, {
          month: '2026-09',
          days,
          expectedMonthRevision: mat.revision,
          operationId: '00000000-0000-4000-8000-000000131201',
          reason: 'Intento aprobar sin contentDigest R13-12.',
          actor,
          now: () => nowOct.toISOString(),
        })
      ).rejects.toMatchObject({ code: 'failed-precondition' });

      const healed = await readControlMonth(env.hospital, '2026-09', nowOct);
      expect(healed.readIncomplete).toBe(false);
      expect(healed.days['2026-09-01'].contentDigest).toBe(origDigest);
      expect(healed.days['2026-09-01'].revision).toBe(origRev);

      await saveTestCensusApproval(env, {
        month: '2026-09',
        days,
        expectedMonthRevision: healed.revision,
        operationId: '00000000-0000-4000-8000-000000131101',
        reason: 'Cierre oficial válido R13-11.',
        actor,
        now: () => nowOct.toISOString(),
      });
      const official = getMonthIndex(env, '2026-09').official as {
        approvalId: string;
        approvedByUid?: string;
      };
      expect(official.approvedByUid).toBe('u-r13');

      const auditPath = `${HOSPITAL_PATH}/cudyrVerifiedContexts/2026-09/revisions/${official.approvalId}`;
      const patchApprovedBy = (approvedBy: Record<string, unknown>) =>
        tamperDoc(env, auditPath, doc => {
          const review = doc.review as { censusApproval: { approvedBy: Record<string, unknown> } };
          review.censusApproval.approvedBy = approvedBy;
        });

      patchApprovedBy({ name: 'Admin R13' });
      const ctrlNoUid = await readControlMonth(env.hospital, '2026-09', nowOct);
      expect(ctrlNoUid.official).toBeUndefined();
      expect(ctrlNoUid.readIncomplete).toBe(true);
      const fullNoUid = await readFullMonth(env.hospital, '2026-09', nowOct);
      expect(fullNoUid.official).toBeUndefined();
      expect(fullNoUid.readIncomplete).toBe(true);
      const indNoUid = await readIndicatorSummary(
        env.hospital,
        { throughMonth: '2026-09' },
        nowOct
      );
      expect(indNoUid.months['2026-09'].quality).not.toBe('Oficial');

      patchApprovedBy({ uid: 'u-impostor', name: 'Admin R13' });
      const ctrlSubUid = await readControlMonth(env.hospital, '2026-09', nowOct);
      expect(ctrlSubUid.official).toBeUndefined();
      expect(ctrlSubUid.readIncomplete).toBe(true);
      const indSubUid = await readIndicatorSummary(
        env.hospital,
        { throughMonth: '2026-09' },
        nowOct
      );
      expect(indSubUid.months['2026-09'].quality).not.toBe('Oficial');
    });

    it('R14-01: blocks conforme and approval when two capture docs share a spoofed internal id with a missing observation', async () => {
      const env = createControllableHospital();
      seedIntegrityBedDay(env, '2026-09-01', 'ep-r1401', 'C2', '2026-09-04T18:00:00.000Z');
      env.put(capturePath('cap-r1401-corrupt'), {
        id: 'cap-ep-r1401-2026-09-01',
        censusDate: '2026-09-01',
        receivedAt: '2026-09-04T18:01:00.000Z',
        observationIds: ['obs-nonexistent-r1401'],
        captureContexts: [],
        capture: {
          id: 'run-r1401-corrupt',
          clinicalEpisodeId: 'ep-r1401',
          status: 'observed',
          metadataStatus: 'complete',
          observedAt: '2026-09-04T18:01:00.000Z',
          part: 0,
          totalParts: 1,
          totalEvaluations: 1,
        },
      });
      const res = await readControlMonth(env.hospital, '2026-09', nowOct);
      expect(res.days['2026-09-01'].state).not.toBe('conforme');
      expect(res.days['2026-09-01'].approvable).toBe(false);
    });

    it('R14-04: repairs deleted contentDigest on a mutable pending day on the next read', async () => {
      const env = createControllableHospital();
      putDailyRecord(env, '2026-09-01', {
        beds: { R1: clinicalBed('ep-r1404', 'Pac R1404', '2026-09-01') },
      });
      const init = await readControlMonth(env.hospital, '2026-09', nowOct);
      expect(init.days['2026-09-01'].state).toBe('pending');
      expect(init.days['2026-09-01'].needsEloisa).toBe(true);
      const origDigest = init.days['2026-09-01'].contentDigest;
      expect(origDigest).toMatch(/^[a-f0-9]{64}$/);

      patchMonthDay(env, '2026-09', '2026-09-01', d => {
        delete d.contentDigest;
      });
      const repaired = await readControlMonth(env.hospital, '2026-09', nowOct);
      expect(repaired.readIncomplete).toBe(false);
      expect(repaired.days['2026-09-01'].contentDigest).toBe(origDigest);
    });

    it('R15-02: blocks conforme and full verification when capture or observation has an empty or null internal id', async () => {
      for (const [label, targetKind, badId] of [
        ['cap-empty', 'cap', ''],
        ['obs-null', 'obs', null],
        ['obs-empty', 'obs', ''],
      ] as const) {
        const env = createControllableHospital();
        seedIntegrityBedDay(
          env,
          '2026-09-01',
          `ep-r1502-${label}`,
          'C2',
          '2026-09-04T18:00:00.000Z'
        );
        const path =
          targetKind === 'cap'
            ? capturePath(`cap-ep-r1502-${label}-2026-09-01`)
            : observationPath(`obs-ep-r1502-${label}-2026-09-01`);
        tamperDoc(env, path, { id: badId });
        const res = await readControlMonth(env.hospital, '2026-09', nowOct);
        expect(res.days['2026-09-01'].state).not.toBe('conforme');
        expect(res.days['2026-09-01'].approvable).toBe(false);
      }

      const envPost = createControllableHospital();
      seedIntegrityBedDay(envPost, '2026-09-01', 'ep-r1502-post', 'C2', '2026-09-04T18:00:00.000Z');
      await readControlMonth(envPost.hospital, '2026-09', nowOct);
      tamperDoc(envPost, observationPath('obs-ep-r1502-post-2026-09-01'), { id: null });
      const fullPost = await readFullMonth(envPost.hospital, '2026-09', nowOct);
      expect(fullPost.readIncomplete).toBe(true);
    });

    it('R15-03: blocks conforme and approvable when a D+1 observation has same RUT, different episode, and mismatched id', async () => {
      const env = createControllableHospital();
      seedIntegrityBedDay(env, '2026-09-30', 'ep-r1503-sep', 'C2', '2026-10-02T18:00:00.000Z');
      putTestObservation(env, 'obs-r1503-oct1-rut', {
        idOverride: 'wrong-internal-id',
        eventKey: 'ev-r1503-oct1',
        censusDate: '2026-10-01',
        clinicalEpisodeId: 'ep-r1503-other',
        category: 'C3',
        sourceEvaluationId: 's-r1503-oct1',
        recordedAt: '2026-10-01T21:00:00-05:00',
        capturedAt: '2026-10-02T18:00:00.000Z',
        captureContexts: [
          { clinicalEpisodeId: 'ep-r1503-other', rut: '11.111.111-1', patientName: 'Pac Rut' },
        ],
        isDeleted: false,
      });
      const res = await readControlMonth(env.hospital, '2026-09', nowOct);
      expect(res.days['2026-09-30'].state).not.toBe('conforme');
      expect(res.days['2026-09-30'].approvable).toBe(false);
    });

    it('R15-05: returns readIncomplete and strips official and per-day approvals when an approved month loses an observation', async () => {
      const { env, mat } = await seedSepIntegrityMonth('ep-r1505');
      await saveTestCensusApproval(env, {
        month: '2026-09',
        days: extractApprovalDays(mat),
        expectedMonthRevision: mat.revision,
        operationId: '00000000-0000-4000-8000-000000150501',
        reason: 'Cierre oficial válido R15-05.',
        actor,
        now: () => nowOct.toISOString(),
      });
      env.del(observationPath('obs-ep-r1505-2026-09-01'));
      const full = await readFullMonth(env.hospital, '2026-09', nowOct);
      expect(full.readIncomplete).toBe(true);
      expect(full.official).toBeUndefined();
      expect(
        Object.values(full.days as Record<string, { approved?: unknown }>).every(d => !d.approved)
      ).toBe(true);
      expect(
        (full.changedDays as Array<{ coverage?: { reconstructionApproval?: unknown } }>).every(
          c => !c.coverage?.reconstructionApproval
        )
      ).toBe(true);
    });

    it('R15-07: ignores and rejects extraneous out-of-month date keys in month index and indicator', async () => {
      const { env } = await seedSepIntegrityMonth('ep-r1507');
      patchMonthIndex(env, '2026-09', idx => {
        idx.days['2026-08-31'] = {
          revision: 1,
          fingerprint: 'f'.repeat(64),
          state: 'conforme',
          eligible: 10,
          categorized: 0,
          review: 0,
          excluded: 0,
        };
      });
      const indPrior = await readIndicatorSummary(
        env.hospital,
        { throughMonth: '2026-10' },
        nowOct
      );
      expect(indPrior.months['2026-09'].state).not.toBe('ready');
      await expect(
        readIndicatorSummary(env.hospital, { throughMonth: '2026-09' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('R16-04: rejects tampered internal month and impossible categorized > eligible arithmetic in control and indicator', async () => {
      const { env } = await seedSepIntegrityMonth('ep-r1604');
      const cleanIdx = structuredClone(getMonthIndex(env, '2026-09'));

      env.put(monthIndexPath('2026-09'), { ...cleanIdx, month: '2026-08' });
      const indMonth = await readIndicatorSummary(
        env.hospital,
        { throughMonth: '2026-10' },
        nowOct
      );
      expect(indMonth.months['2026-09'].state).not.toBe('ready');
      await expect(readControlMonth(env.hospital, '2026-09', nowOct)).rejects.toMatchObject({
        code: 'data-loss',
      });

      env.put(monthIndexPath('2026-09'), cleanIdx);
      patchMonthDay(env, '2026-09', '2026-09-01', { categorized: 9, eligible: 1 });
      const indCounts = await readIndicatorSummary(
        env.hospital,
        { throughMonth: '2026-10' },
        nowOct
      );
      expect(indCounts.months['2026-09'].state).not.toBe('ready');
      await expect(
        readIndicatorSummary(env.hospital, { throughMonth: '2026-09' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('R16-05: holds future-observedAt post-cutoff capture pending until clock passes it, then re-evaluates to conforme', async () => {
      const t0 = new Date('2026-09-04T18:00:00.000Z');
      const tPlus2s = new Date('2026-09-04T18:00:02.000Z');
      const tPlus10s = new Date('2026-09-04T18:00:10.000Z');
      const env = createControllableHospital();
      seedIntegrityBedDay(env, '2026-09-01', 'ep-r1605-future', 'C2', '2026-09-04T18:00:00.000Z');
      seedSingleBedDay(env, '2026-09-02', 'ep-r1605-ok', {
        bedId: 'R2',
        patientName: 'Pac R1605 OK',
        rut: '22.222.222-2',
        admissionDate: '2026-09-02',
        pathology: 'Dx',
        specialty: 'Medicina Interna',
      });
      putTestObservation(env, 'obs-ep-r1605-ok-2026-09-02', {
        censusDate: '2026-09-02',
        clinicalEpisodeId: 'ep-r1605-ok',
        category: 'C3',
        sourceEvaluationId: 's-ep-r1605-ok-2026-09-02',
        recordedAt: '2026-09-02T21:00:00-05:00',
        capturedAt: '2026-09-04T17:55:00.000Z',
        captureContexts: [
          {
            clinicalEpisodeId: 'ep-r1605-ok',
            rut: '22.222.222-2',
            patientName: 'Pac R1605 OK',
            bedId: 'R2',
            bedMode: 'Cama',
          },
        ],
        isDeleted: false,
        minimal: true,
      });
      putCompleteCapture(env, 'cap-ep-r1605-ok-2026-09-02', {
        censusDate: '2026-09-02',
        clinicalEpisodeId: 'ep-r1605-ok',
        observedAt: '2026-09-04T17:55:00.000Z',
        observationIds: ['obs-ep-r1605-ok-2026-09-02'],
        captureId: 'run-ep-r1605-ok-2026-09-02',
        minimal: true,
      });
      seedEmptyMonthDays(env, '2026-09', { from: 3, to: 4 });
      tamperDoc(env, capturePath('cap-ep-r1605-future-2026-09-01'), doc => {
        doc.receivedAt = '2026-09-04T18:00:00.000Z';
        (doc.capture as Record<string, unknown>).observedAt = '2026-09-04T18:00:05.000Z';
      });

      const init = await readControlMonth(env.hospital, '2026-09', t0);
      expect(init.days['2026-09-01'].state).toBe('pending');
      expect(init.days['2026-09-01'].approvable).toBe(false);
      expect(init.days['2026-09-02'].state).toBe('conforme');
      const day2Rev = init.days['2026-09-02'].revision;
      const known = extractKnownDays(init);

      const early = await readMonthProjection(
        env.hospital,
        { month: '2026-09', detail: 'control', knownRevision: init.revision, knownDays: known },
        tPlus2s
      );
      expect(early.state).toBe('unchanged');

      const plan = await readRecoveryPlan(
        env.hospital,
        { dates: ['2026-09-01', '2026-09-02'] },
        tPlus10s
      );
      expect(plan.days['2026-09-01'].dirty).toBe(true);
      expect(plan.days['2026-09-02'].state).toBe('conforme');

      const matured = await readMonthProjection(
        env.hospital,
        { month: '2026-09', detail: 'control', knownRevision: init.revision, knownDays: known },
        tPlus10s
      );
      expect(matured.days['2026-09-01'].state).toBe('conforme');
      expect(matured.days['2026-09-01'].approvable).toBe(true);
      expect(matured.days['2026-09-01'].needsEloisa).toBe(false);
      expect(matured.days['2026-09-02'].revision).toBe(day2Rev);
    });

    it('R17-05: fails cross-month continuity closed with data-loss when neighbor v3 index has a tampered internal month', async () => {
      const env = createControllableHospital();
      seedIntegrityBedDay(env, '2026-09-30', 'ep-r1705', 'C2', '2026-10-03T18:00:00.000Z');
      seedIntegrityBedDay(env, '2026-10-01', 'ep-r1705', 'C3', '2026-10-03T18:00:00.000Z');
      await readControlMonth(env.hospital, '2026-09', nowOct);
      const sepIdx = structuredClone(getMonthIndex(env, '2026-09'));

      patchMonthIndex(env, '2026-09', idx => {
        idx.month = '2026-08';
      });
      await expect(readControlMonth(env.hospital, '2026-10', nowOct)).rejects.toMatchObject({
        code: 'data-loss',
      });

      env.put(monthIndexPath('2026-09'), sepIdx);
      await readControlMonth(env.hospital, '2026-10', nowOct);
      patchMonthIndex(env, '2026-10', idx => {
        idx.month = '2026-11';
      });
      env.del(monthIndexPath('2026-09'));
      await expect(readControlMonth(env.hospital, '2026-09', nowOct)).rejects.toMatchObject({
        code: 'data-loss',
      });
    });

    it('R17-06: refuses conforme clean status in readRecoveryPlan when a conforme day has corrupted counters', async () => {
      const env = createControllableHospital();
      seedIntegrityBedDay(env, '2026-09-01', 'ep-r1706', 'C2', '2026-09-04T18:00:00.000Z');
      await readControlMonth(env.hospital, '2026-09', nowOct);
      patchMonthDay(env, '2026-09', '2026-09-01', { categorized: 12, eligible: 1 });
      const plan = await readRecoveryPlan(env.hospital, { dates: ['2026-09-01'] }, nowOct);
      expect(plan.days['2026-09-01'].state).not.toBe('conforme');
      expect(plan.days['2026-09-01'].dirty).toBe(true);
    });

    it('R17-07: rewrites null categorized counter on a sin_censo pending day back to 0 so indicator recovers', async () => {
      const env = createControllableHospital();
      await readControlMonth(env.hospital, '2026-09', nowOct);
      patchMonthDay(env, '2026-09', '2026-09-01', { categorized: null });
      await readControlMonth(env.hospital, '2026-09', nowOct);
      expect(getMonthIndex(env, '2026-09').days['2026-09-01']?.categorized).toBe(0);
      const ind = await readIndicatorSummary(env.hospital, { throughMonth: '2026-10' }, nowOct);
      expect(ind.months['2026-09'].state).toBe('ready');
    });

    it('R17-08: fails closed on an index with invalid negative revision (-1)', async () => {
      const env = createControllableHospital();
      seedIntegrityBedDay(env, '2026-09-01', 'ep-r1708', 'C2', '2026-09-04T18:00:00.000Z');
      await readControlMonth(env.hospital, '2026-09', nowOct);
      patchMonthIndex(env, '2026-09', idx => {
        idx.revision = -1;
      });
      const indPrior = await readIndicatorSummary(
        env.hospital,
        { throughMonth: '2026-10' },
        nowOct
      );
      expect(indPrior.months['2026-09'].state).not.toBe('ready');
      await expect(
        readIndicatorSummary(env.hospital, { throughMonth: '2026-09' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it.each([
      {
        label:
          'R18-03: fails official approval closed with data-loss when a zero-patient day has categorized corrupted to null',
        epId: 'ep-r1803',
        opId: '00000000-0000-4000-8000-000000180301',
        reason: 'Intento aprobación con categorized null R18-03.',
        corrupt: (env: ControllableHospitalEnv) =>
          patchMonthDay(env, '2026-09', '2026-09-02', { categorized: null }),
      },
      {
        label:
          'R19-01 (needsEloisa=true): fails official approval closed with data-loss when day index metadata has needsEloisa=true',
        epId: 'ep-r1901-eloisa',
        opId: '00000000-0000-4000-8000-000000190101',
        reason: 'Intento aprobación con needsEloisa=true R19-01.',
        corrupt: (env: ControllableHospitalEnv) =>
          patchMonthDay(env, '2026-09', '2026-09-02', { needsEloisa: true }),
      },
      {
        label:
          'R19-01 (approvable="yes"): fails official approval closed with data-loss when day index metadata has non-boolean approvable',
        epId: 'ep-r1901-appr',
        opId: '00000000-0000-4000-8000-000000190102',
        reason: 'Intento aprobación con approvable no booleano R19-01.',
        corrupt: (env: ControllableHospitalEnv) =>
          patchMonthDay(env, '2026-09', '2026-09-02', { approvable: 'yes' }),
      },
      {
        label:
          'R20-01: fails saveCudyrCensusApproval closed with data-loss when an extraneous out-of-month null key is present',
        epId: 'ep-r2001',
        opId: '00000000-0000-4000-8000-000000200101',
        reason: 'Intento aprobación con clave fuera de mes R20-01.',
        corrupt: (env: ControllableHospitalEnv) =>
          patchMonthIndex(env, '2026-09', idx => {
            idx.days['2026-10-01'] = null;
          }),
      },
    ])('$label', async ({ epId, opId, reason, corrupt }) => {
      const { env, mat } = await seedSepIntegrityMonth(epId);
      corrupt(env);
      await expect(
        saveTestCensusApproval(env, {
          month: '2026-09',
          days: extractApprovalDays(mat),
          expectedMonthRevision: mat.revision,
          operationId: opId,
          reason,
          actor,
          now: () => nowOct.toISOString(),
        })
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('R18-05: fails closed across recovery plan, indicator, and control when a conforme day is tampered to review=1', async () => {
      const env = createControllableHospital();
      seedIntegrityBedDay(env, '2026-09-01', 'ep-r1805', 'C2', '2026-09-04T18:00:00.000Z');
      await readControlMonth(env.hospital, '2026-09', nowOct);
      patchMonthDay(env, '2026-09', '2026-09-01', { review: 1 });

      const plan = await readRecoveryPlan(env.hospital, { dates: ['2026-09-01'] }, nowOct);
      expect(plan.days['2026-09-01'].state).not.toBe('conforme');
      expect(plan.days['2026-09-01'].dirty).toBe(true);
      const ind = await readIndicatorSummary(env.hospital, { throughMonth: '2026-10' }, nowOct);
      expect(ind.months['2026-09'].state).not.toBe('ready');
      await expect(readControlMonth(env.hospital, '2026-09', nowOct)).rejects.toMatchObject({
        code: 'data-loss',
      });
    });

    it('R18-06: fails closed with data-loss when a mutable day has non-positive or non-integer revision', async () => {
      for (const badRev of [0, '11', 2.5, null]) {
        const env = createControllableHospital();
        await readControlMonth(env.hospital, '2026-09', nowOct);
        patchMonthDay(env, '2026-09', '2026-09-01', { revision: badRev });
        await expect(readControlMonth(env.hospital, '2026-09', nowOct)).rejects.toMatchObject({
          code: 'data-loss',
        });
      }
    });

    it('R19-05: fails closed with data-loss on null persisted day entry or out-of-window revision=0', async () => {
      const env = createControllableHospital();
      const midSep = new Date('2026-09-10T18:00:00.000Z');
      const mat = await readControlMonth(env.hospital, '2026-09', midSep);
      const raw = structuredClone(getMonthIndex(env, '2026-09'));

      patchMonthIndex(env, '2026-09', idx => {
        idx.days['2026-09-01'] = null;
      });
      await expect(readControlMonth(env.hospital, '2026-09', midSep)).rejects.toMatchObject({
        code: 'data-loss',
      });

      env.put(monthIndexPath('2026-09'), raw);
      patchMonthIndex(env, '2026-09', idx => {
        idx.days['2026-09-25'] = { revision: 0, state: 'pending', fingerprint: 'f'.repeat(64) };
      });
      await expect(
        readMonthProjection(
          env.hospital,
          {
            month: '2026-09',
            detail: 'control',
            knownRevision: mat.revision,
            knownDays: extractKnownDays(mat),
          },
          midSep
        )
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('R22-02: adopts a concurrently published Policy v2 official report during incomplete v3 month indicator refresh', async () => {
      const env = createControllableHospital();
      seedEmptyMonthDays(env, '2026-09', { from: 1, to: 3 });
      await readControlMonth(env.hospital, '2026-09', new Date('2026-09-03T18:00:00.000Z'));

      const { doc: v2Doc } = await buildTestV2OfficialReport(env, '2026-09', {
        put: false,
        includePolicyVersionInPayload: true,
        rows: [
          {
            key: '2026-09-01:ep-r2202',
            date: '2026-09-01',
            bedId: 'H1C1',
            bedName: 'H1C1',
            patientName: 'Paciente R2202',
            rut: '11.111.111-1',
            clinicalEpisodeId: 'ep-r2202',
            eligibility: 'elegible',
            cudyrStatus: 'registrado',
            group: 'media',
            evaluation: { category: 'C2', source: 'Eloísa · informe mensual' },
          },
        ],
      });

      const origGetAll = env.hospital.firestore.getAll;
      let injected = false;
      env.hospital.firestore.getAll = (async (...refs: unknown[]) => {
        const snaps = await origGetAll(...refs);
        if (!injected) {
          injected = true;
          env.put(officialReportPath('2026-09'), v2Doc);
        }
        return snaps;
      }) as typeof origGetAll;

      const ind = await readIndicatorSummary(env.hospital, { throughMonth: '2026-09' }, nowOct);
      expect(ind.months['2026-09']).toMatchObject({
        state: 'ready',
        quality: 'Oficial',
        through: '2026-09-30',
        eligible: 1,
        categorized: 1,
      });
    });

    it.each([
      {
        label:
          'R20-03: fails publish tx closed with data-loss when an out-of-month key is corrupted between prepare and commit',
        setup: async () => {
          const env = createControllableHospital();
          await readControlMonth(env.hospital, '2026-09', new Date('2026-09-02T18:00:00.000Z'));
          return { env, readNow: new Date('2026-09-03T18:00:00.000Z'), checkRev: false };
        },
        beforeTx: (env: ControllableHospitalEnv) =>
          patchMonthIndex(env, '2026-09', idx => {
            idx.days['2026-10-01'] = null;
          }),
      },
      {
        label:
          'R21-04: fails index-only reconcile tx closed with data-loss when an extraneous null key is injected concurrently',
        setup: async () => {
          const { env } = await seedSepIntegrityMonth('ep-r2104');
          patchMonthDay(env, '2026-09', '2026-09-01', d => {
            delete d.contentDigest;
          });
          return { env, readNow: nowOct, checkRev: true };
        },
        beforeTx: (env: ControllableHospitalEnv) =>
          patchMonthIndex(env, '2026-09', idx => {
            idx.days['2026-10-01'] = null;
          }),
      },
      {
        label:
          'R22-03: fails publish tx closed with data-loss when a frozen conforme date key is deleted mid-flight',
        setup: async () => {
          const { env } = await seedSepIntegrityMonth('ep-r2203');
          patchMonthDay(env, '2026-09', '2026-09-20', {
            state: 'pending',
            dirty: { kind: 'daily_record', operationId: 'op-r2203' },
          });
          putDailyRecord(env, '2026-09-20', { lastUpdated: '2026-10-01T12:00:00.000Z' });
          return { env, readNow: nowOct, checkRev: true };
        },
        beforeTx: (env: ControllableHospitalEnv) =>
          patchMonthIndex(env, '2026-09', idx => {
            delete idx.days['2026-09-01'];
          }),
      },
      {
        label:
          'R23-02: fails publish tx closed with data-loss on unversioned flip of a conforme day back to pending',
        setup: async () => {
          const { env } = await seedSepIntegrityMonth('ep-r2302');
          patchMonthDay(env, '2026-09', '2026-09-20', {
            state: 'pending',
            dirty: { kind: 'daily_record', operationId: 'op-r2302' },
          });
          return { env, readNow: nowOct, checkRev: true };
        },
        beforeTx: (env: ControllableHospitalEnv) =>
          patchMonthDay(env, '2026-09', '2026-09-01', { state: 'pending' }),
      },
      {
        label:
          'R23-03: fails index-only reconcile tx closed with data-loss on unversioned mutation of day 1 eligible counter',
        setup: async () => {
          const { env } = await seedSepIntegrityMonth('ep-r2303');
          patchMonthDay(env, '2026-09', '2026-09-02', d => {
            delete d.contentDigest;
          });
          return { env, readNow: nowOct, checkRev: true };
        },
        beforeTx: (env: ControllableHospitalEnv) =>
          patchMonthDay(env, '2026-09', '2026-09-01', { eligible: 9 }),
      },
      {
        label:
          'R23-04: fails publish tx closed with data-loss on unversioned injection of a new date key before commit',
        setup: async () => {
          const env = createControllableHospital();
          seedEmptyMonthDays(env, '2026-09', { from: 1, to: 4 });
          await readControlMonth(env.hospital, '2026-09', new Date('2026-09-03T18:00:00.000Z'));
          return { env, readNow: new Date('2026-09-04T18:00:00.000Z'), checkRev: false };
        },
        beforeTx: (env: ControllableHospitalEnv) =>
          patchMonthIndex(env, '2026-09', idx => {
            idx.days['2026-09-04'] = structuredClone(idx.days['2026-09-01']);
          }),
        afterAssert: (env: ControllableHospitalEnv) => {
          expect(env.docs.has(dayRevisionPath('2026-09', '2026-09-04', 2))).toBe(false);
        },
      },
      {
        label:
          'R24-01 (publish tx): fails closed with data-loss when monthGuard bumps alongside an unversioned state mutation',
        setup: async () => {
          const { env } = await seedSepIntegrityMonth('ep-r2401a');
          patchMonthDay(env, '2026-09', '2026-09-20', {
            state: 'pending',
            dirty: { kind: 'daily_record', operationId: 'op-r2401a' },
          });
          return { env, readNow: nowOct, checkRev: false };
        },
        beforeTx: (env: ControllableHospitalEnv) => {
          patchMonthDay(env, '2026-09', '2026-09-01', { state: 'pending' });
          env.put(monthGuardPath('2026-09'), { token: 'guard-bumped-r2401a' });
        },
      },
      {
        label:
          'R24-01 (reconcile tx): fails closed with data-loss when monthGuard bumps alongside an unversioned counter mutation',
        setup: async () => {
          const { env } = await seedSepIntegrityMonth('ep-r2401b');
          patchMonthDay(env, '2026-09', '2026-09-02', d => {
            delete d.contentDigest;
          });
          return { env, readNow: nowOct, checkRev: false };
        },
        beforeTx: (env: ControllableHospitalEnv) => {
          patchMonthDay(env, '2026-09', '2026-09-01', { eligible: 9 });
          env.put(monthGuardPath('2026-09'), { token: 'guard-bumped-r2401b' });
        },
      },
    ])('$label', async ({ setup, beforeTx, afterAssert }) => {
      const { env, readNow, checkRev } = await setup();
      const origRev = getMonthIndex(env, '2026-09').revision;
      interceptRunTransaction(env, () => beforeTx(env));
      await expect(readControlMonth(env.hospital, '2026-09', readNow)).rejects.toMatchObject({
        code: 'data-loss',
      });
      if (checkRev) expect(getMonthIndex(env, '2026-09').revision).toBe(origRev);
      afterAssert?.(env);
    });

    it('R22-04: fails closed with data-loss on both concurrent and pre-existing frozen key deletion while _r1 exists', async () => {
      const { env } = await seedSepIntegrityMonth('ep-r2204');
      const origRev = getMonthIndex(env, '2026-09').revision;
      patchMonthDay(env, '2026-09', '2026-09-01', d => {
        delete d.contentDigest;
      });
      const restore = interceptRunTransaction(env, () =>
        patchMonthIndex(env, '2026-09', (idx: MonthIndexDoc) => {
          delete idx.days['2026-09-02'];
        })
      );
      await expect(readControlMonth(env.hospital, '2026-09', nowOct)).rejects.toMatchObject({
        code: 'data-loss',
      });
      expect(getMonthIndex(env, '2026-09').revision).toBe(origRev);

      // Part B: Index already misses 2026-09-02 while 2026-09-02_r1 remains -> data-loss (not ALREADY_EXISTS)!
      restore();
      await expect(readControlMonth(env.hospital, '2026-09', nowOct)).rejects.toMatchObject({
        code: 'data-loss',
      });
    });

    it('R25-02: rejects unversioned eligible counter tampering via summaryDigest across indicator and projection reads', async () => {
      const { env } = await seedSepIntegrityMonth('ep-r2502');
      const indBefore = await readIndicatorSummary(
        env.hospital,
        { throughMonth: '2026-09' },
        nowOct
      );
      expect(indBefore.months['2026-09']).toMatchObject({
        state: 'ready',
        eligible: 1,
        categorized: 1,
      });

      patchMonthDay(env, '2026-09', '2026-09-01', { eligible: 9 });
      await expect(
        readIndicatorSummary(env.hospital, { throughMonth: '2026-09' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
      const indOct = await readIndicatorSummary(env.hospital, { throughMonth: '2026-10' }, nowOct);
      expect(indOct.months['2026-09'].state).toBe('missing');
      await expect(readControlMonth(env.hospital, '2026-09', nowOct)).rejects.toMatchObject({
        code: 'data-loss',
      });

      // R26-06: readRecoveryPlan MUST also validate summaryDigest!
      const plan = await readRecoveryPlan(env.hospital, { month: '2026-09' }, nowOct);
      expect(plan.days['2026-09-01']).toMatchObject({
        date: '2026-09-01',
        state: 'unmaterialized',
        dirty: true,
        revision: 0,
      });
    });

    it('R26-01: recomputes summaryDigest inside approveCudyrMonthV3InTx when approving a reconstructed day', async () => {
      const env = createControllableHospital();
      seedEmptyMonthDays(env, '2026-08', { skip: [30] });
      putDailyRecord(env, '2026-09-01');
      putTestVerifiedContext(env, '2026-08', {
        revision: 0,
        reconstructedDays: [
          { date: '2026-08-30', reason: 'Reconstruido R26-01', evidenceHashes: [] },
        ],
      });
      const nowSep2601 = new Date('2026-09-05T19:00:00.000Z');
      const pre = await readControlMonth(env.hospital, '2026-08', nowSep2601);
      expect(pre.days['2026-08-30'].state).toBe('pending');
      expect(pre.days['2026-08-30'].censusAccepted).toBe(false);
      expect(pre.days['2026-08-30'].approvable).toBe(true);
      expect(
        hasValidSummaryDigest(
          '2026-08',
          '2026-08-30',
          getMonthIndex(env, '2026-08').days['2026-08-30']
        )
      ).toBe(true);

      const approved = await approveMonthV3InTx<{ persisted: boolean; officialVersion: string }>(
        env,
        {
          month: '2026-08',
          days: extractApprovalDays(pre),
          expectedMonthRevision: pre.revision,
          reason: 'Cierre oficial R26-01 con día reconstruido.',
          operationId: 'op-r2601-000000000001',
          auditId: 'f'.repeat(64),
          requestHash: 'e'.repeat(64),
          actor: { uid: 'u-r2601', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
          now: '2026-09-05T19:05:00.000Z',
        }
      );
      expect(approved.persisted).toBe(true);
      const day30After = getMonthIndex(env, '2026-08').days['2026-08-30']!;
      expect(day30After.state).toBe('conforme');
      expect(day30After.censusAccepted).toBe(true);
      expect(hasValidSummaryDigest('2026-08', '2026-08-30', day30After)).toBe(true);

      const ctrl = await readControlMonth(env.hospital, '2026-08', nowSep2601);
      expect(ctrl.readIncomplete).toBe(false);
      expect(ctrl.official?.version).toBe(approved.officialVersion);
      const full = await readFullMonth(env.hospital, '2026-08', nowSep2601);
      expect(full.readIncomplete).toBe(false);
      expect(full.official?.version).toBe(approved.officialVersion);
      const ind = await readIndicatorSummary(env.hospital, { throughMonth: '2026-08' }, nowSep2601);
      expect(ind.months['2026-08']).toMatchObject({
        state: 'ready',
        quality: 'Oficial',
        through: '2026-08-31',
      });
    });
  });
});
