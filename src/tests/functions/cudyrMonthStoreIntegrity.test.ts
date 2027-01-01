import { createRequire } from 'node:module';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { createControllableHospital } from '@/tests/support/cudyrMonthStoreHospital';

const require = createRequire(import.meta.url);
const { readMonthProjection } = require('../../../functions/lib/cudyr/cudyrMonthStore.js');
const {
  readIndicatorSummary,
  readRecoveryPlan,
  approveCudyrMonthV3InTx,
} = require('../../../functions/lib/cudyr/cudyrMonthQueries.js');
const {
  saveCudyrCensusApproval,
} = require('../../../functions/lib/cudyr/cudyrCensusApprovalStore.js');
const { sourceVersion } = require('../../../functions/lib/cudyr/cudyrOfficialReportStore.js');
const {
  createCudyrHistoryFunctions,
} = require('../../../functions/lib/cudyr/cudyrHistoryFunctions.js');
const { createHash } = require('node:crypto');

describe('cudyrMonthStore: integridad del índice mensual y de la aprobación', () => {
  describe('Round 13–26 server concurrency, evidence, serializer, recovery & approval invariants', () => {
    const engine = require('../../../functions/lib/generated/cudyrProjectionEngine.cjs');
    const { EventEmitter } = require('node:events');
    const firebaseHttps = require('firebase-functions/v2/https');
    const actor = { uid: 'u-r13', email: 'admin@example.com', name: 'Admin R13', role: 'admin' };
    const nowSep = new Date('2026-09-05T18:00:00.000Z');
    const nowOct = new Date('2026-10-05T18:00:00.000Z');

    const seedBedDay = (
      env: ReturnType<typeof createControllableHospital>,
      date: string,
      epId: string,
      cat: string,
      obsAt: string,
      recordedAt = `${date}T21:00:00-05:00`
    ) => {
      env.put(`hospitals/hanga_roa/dailyRecords/${date}`, {
        date,
        lastUpdated: `${date}T23:00:00.000Z`,
        beds: {
          R1: {
            patientName: `Pac ${epId}`,
            rut: '11.111.111-1',
            clinicalEpisodeId: epId,
            bedMode: 'Cama',
            admissionDate: date,
            admissionTime: '08:00',
            pathology: 'Dx',
            specialty: 'Medicina Interna',
          },
        },
        discharges: [],
        transfers: [],
        cma: [],
      });
      const obsId = `obs-${epId}-${date}`;
      env.put(`hospitals/hanga_roa/cudyrHistory/${obsId}`, {
        id: obsId,
        eventKey: `ev-${epId}-${date}`,
        censusDate: date,
        captureCensusDate: date,
        firstCapturedAt: obsAt,
        lastVerifiedAt: obsAt,
        captureContexts: [
          { clinicalEpisodeId: epId, rut: '11.111.111-1', patientName: `Pac ${epId}` },
        ],
        evaluation: {
          clinicalEpisodeId: epId,
          sourceEvaluationId: `s-${epId}-${date}`,
          source: 'gestion_camas',
          category: cat,
          recordedAt,
          author: 'Enf',
          isDeleted: false,
        },
      });
      env.put(`hospitals/hanga_roa/cudyrCaptures/cap-${epId}-${date}`, {
        id: `cap-${epId}-${date}`,
        censusDate: date,
        receivedAt: obsAt,
        observationIds: [obsId],
        captureContexts: [],
        capture: {
          id: `run-${epId}-${date}`,
          clinicalEpisodeId: epId,
          status: 'observed',
          metadataStatus: 'complete',
          observedAt: obsAt,
          part: 0,
          totalParts: 1,
          totalEvaluations: 1,
        },
      });
    };

    it('R13-01: Concurrent materialization of Aug 30 (new episode not yet in index while Aug 28/29', async () => {
      // R13-01: Concurrent materialization of Aug 30 (new episode not yet in index while Aug 28/29
      // are conforme) MUST abort and retry when a Sep 2 capture arrives without `sourcePlacements`
      // containing a retroactive discharge on Aug 29!
      const env01 = createControllableHospital();
      for (let d = 1; d <= 31; d += 1) {
        if (d === 30) continue;
        const iso = `2026-08-${String(d).padStart(2, '0')}`;
        env01.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      const init01 = await readMonthProjection(
        env01.hospital,
        { month: '2026-08', detail: 'control' },
        nowSep
      );
      expect(init01.days['2026-08-29'].state).toBe('conforme');
      expect(init01.days['2026-08-30'].state).not.toBe('conforme');
      // Now census arrives for Aug 30 with new episode `ep-r1301` (admitted Aug 28), and Sep 2 has
      // retroactive discharge on Aug 29 10:00!
      env01.put('hospitals/hanga_roa/dailyRecords/2026-08-30', {
        date: '2026-08-30',
        lastUpdated: '2026-09-02T09:00:00.000Z',
        beds: {
          R1: {
            patientName: 'Pac R1301',
            rut: '11.111.111-1',
            clinicalEpisodeId: 'ep-r1301',
            bedMode: 'Cama',
            admissionDate: '2026-08-28',
            admissionTime: '08:00',
            pathology: 'Dx',
            specialty: 'Medicina Interna',
          },
        },
        discharges: [],
        transfers: [],
        cma: [],
      });
      const policy01 = {
        schemaVersion: 2,
        mode: 'preview',
        clinicalBatchMode: 'enforced',
        revision: 1,
      };
      env01.put('hospitals/hanga_roa/settings/rayenImportPolicy', policy01);
      env01.put('hospitals/hanga_roa/dailyRecords/2026-09-02', {
        date: '2026-09-02',
        lastUpdated: '2026-09-02T15:00:00.000Z',
        rayenSync: { runId: 'run-r1301', at: '2026-09-02T15:00:00.000Z', status: 'applied' },
        rayenSyncHistory: [
          { id: 'run-r1301', sourceDate: '2026-09-02', status: 'applied', policy: policy01 },
        ],
        beds: {},
        discharges: [
          {
            id: 'dis-r1301',
            clinicalEpisodeId: 'ep-r1301',
            bedId: 'R1',
            bedName: 'R1',
            patientName: 'Pac R1301',
            rut: '11.111.111-1',
            admissionDate: '2026-08-28',
            movementDate: '2026-08-29',
            time: '10:00',
            status: 'Vivo',
          },
        ],
        transfers: [],
        cma: [],
      });
      const fns01 = createCudyrHistoryFunctions({
        firestore: env01.hospital.firestore,
        resolveRoleForEmail: async () => 'admin',
        hasCallableClinicalAccess: async () => true,
      });
      let fired01 = false;
      env01.setBeforeNextTx(async () => {
        if (fired01) return;
        fired01 = true;
        await fns01.archiveCudyrHistorySantiago.run({
          data: {
            schemaVersion: 1,
            authorityDate: '2026-09-02',
            runId: 'run-r1301',
            evaluations: [],
            capture: {
              id: 'cap-r1301-late-0001',
              clinicalEpisodeId: 'ep-r1301',
              sourceRunId: 'run-r1301',
              observedAt: '2026-09-02T16:00:00.000Z',
              status: 'not_observed',
              metadataStatus: 'complete',
              part: 0,
              totalParts: 1,
              totalEvaluations: 0,
            },
          },
          auth: { uid: actor.uid, token: { email: actor.email, role: 'admin' } },
        });
      });
      const afterRace01 = await readMonthProjection(
        env01.hospital,
        { month: '2026-08', detail: 'control' },
        nowSep
      );
      expect(fired01).toBe(true);
      expect(afterRace01.days['2026-08-30'].eligible).toBe(0);
      // Clean rebuild must agree!
      const clean01 = await readMonthProjection(
        env01.cloneCleanSources().hospital,
        { month: '2026-08', detail: 'control' },
        nowSep
      );
      expect(afterRace01.days['2026-08-30'].eligible).toBe(clean01.days['2026-08-30'].eligible);
    });

    it('R13-04: Two valid episodes sharing ONE captureId on the same censusDate with multi-part', async () => {
      // R13-04: Two valid episodes sharing ONE `captureId` on the same `censusDate` with multi-part
      // captures (`totalParts: 2`, 33 and 34 evaluations) MUST NOT conflict with each other!
      const env04 = createControllableHospital();
      env04.put('hospitals/hanga_roa/dailyRecords/2026-09-01', {
        date: '2026-09-01',
        lastUpdated: '2026-09-01T23:00:00.000Z',
        beds: {
          R1: {
            patientName: 'Pac A',
            rut: '11.111.111-1',
            clinicalEpisodeId: 'ep-r1304a',
            bedMode: 'Cama',
            admissionDate: '2026-09-01',
            admissionTime: '08:00',
            pathology: 'Dx',
            specialty: 'Medicina Interna',
          },
          R2: {
            patientName: 'Pac B',
            rut: '22.222.222-2',
            clinicalEpisodeId: 'ep-r1304b',
            bedMode: 'Cama',
            admissionDate: '2026-09-01',
            admissionTime: '08:00',
            pathology: 'Dx',
            specialty: 'Medicina Interna',
          },
        },
        discharges: [],
        transfers: [],
        cma: [],
      });
      const seedMultiPart = (epId: string, rut: string, totalEvals: number) => {
        const ids: string[] = [];
        for (let i = 0; i < totalEvals; i += 1) {
          const oid = `obs-${epId}-${i}`;
          ids.push(oid);
          const dayIso = i === 0 ? '2026-09-01' : '2026-08-20';
          env04.put(`hospitals/hanga_roa/cudyrHistory/${oid}`, {
            id: oid,
            eventKey: `ev-${epId}-${i}`,
            censusDate: dayIso,
            captureCensusDate: '2026-09-01',
            firstCapturedAt: '2026-09-02T18:00:00.000Z',
            lastVerifiedAt: '2026-09-02T18:00:00.000Z',
            captureContexts: [{ clinicalEpisodeId: epId, rut, patientName: `Pac ${epId}` }],
            evaluation: {
              clinicalEpisodeId: epId,
              sourceEvaluationId: `s-${epId}-${i}`,
              source: 'gestion_camas',
              category: 'C2',
              recordedAt: `${dayIso}T21:${String(i % 60).padStart(2, '0')}:00-05:00`,
              author: 'Enf',
              isDeleted: false,
            },
          });
        }
        const p1 = ids.slice(0, 32);
        const p2 = ids.slice(32);
        env04.put(`hospitals/hanga_roa/cudyrCaptures/cap-${epId}-p0`, {
          id: `cap-${epId}-p0`,
          censusDate: '2026-09-01',
          receivedAt: '2026-09-02T18:00:00.000Z',
          observationIds: p1,
          captureContexts: [],
          capture: {
            id: 'shared-sync-capture-id',
            clinicalEpisodeId: epId,
            status: 'observed',
            metadataStatus: 'complete',
            observedAt: '2026-09-02T18:00:00.000Z',
            part: 0,
            totalParts: 2,
            totalEvaluations: totalEvals,
          },
        });
        env04.put(`hospitals/hanga_roa/cudyrCaptures/cap-${epId}-p1`, {
          id: `cap-${epId}-p1`,
          censusDate: '2026-09-01',
          receivedAt: '2026-09-02T18:00:00.000Z',
          observationIds: p2,
          captureContexts: [],
          capture: {
            id: 'shared-sync-capture-id',
            clinicalEpisodeId: epId,
            status: 'observed',
            metadataStatus: 'complete',
            observedAt: '2026-09-02T18:00:00.000Z',
            part: 1,
            totalParts: 2,
            totalEvaluations: totalEvals,
          },
        });
      };
      seedMultiPart('ep-r1304a', '11.111.111-1', 33);
      seedMultiPart('ep-r1304b', '22.222.222-2', 34);
      const full04 = await readMonthProjection(
        env04.hospital,
        { month: '2026-09', detail: 'full' },
        nowOct
      );
      expect(full04.days['2026-09-01'].state).toBe('conforme');
      expect(full04.readIncomplete).toBe(false);
    });

    it('R13-05: Observations & captures stored WITHOUT internal id field MUST still return their', async () => {
      // R13-05: Observations & captures stored WITHOUT internal `id` field MUST still return their
      // normalized Firestore doc IDs in `detail: 'full'` so multi-month merges don't collapse them!
      const env05 = createControllableHospital();
      seedBedDay(env05, '2026-09-30', 'ep-r1305a', 'C2', '2026-10-02T18:00:00.000Z');
      seedBedDay(env05, '2026-10-01', 'ep-r1305b', 'C3', '2026-10-03T18:00:00.000Z');
      for (const key of [
        'hospitals/hanga_roa/cudyrHistory/obs-ep-r1305a-2026-09-30',
        'hospitals/hanga_roa/cudyrCaptures/cap-ep-r1305a-2026-09-30',
        'hospitals/hanga_roa/cudyrHistory/obs-ep-r1305b-2026-10-01',
        'hospitals/hanga_roa/cudyrCaptures/cap-ep-r1305b-2026-10-01',
      ]) {
        const { id: _drop, ...withoutId } = env05.docs.get(key)!.data;
        env05.put(key, withoutId);
      }
      const full05Sep = await readMonthProjection(
        env05.hospital,
        { month: '2026-09', detail: 'full' },
        nowOct
      );
      const full05Oct = await readMonthProjection(
        env05.hospital,
        { month: '2026-10', detail: 'full' },
        nowOct
      );
      expect(full05Sep.readIncomplete).toBe(false);
      expect(full05Oct.readIncomplete).toBe(false);
      expect(full05Sep.evidence.observations[0].id).toBe('obs-ep-r1305a-2026-09-30');
      expect(full05Sep.evidence.captures[0].id).toBe('cap-ep-r1305a-2026-09-30');
      expect(full05Oct.evidence.observations[0].id).toBe('obs-ep-r1305b-2026-10-01');
      expect(full05Oct.evidence.captures[0].id).toBe('cap-ep-r1305b-2026-10-01');
    });

    it('R13-06: Deleting cross-month boundary revision 2026-10-01_r1 mid-publish right before', async () => {
      // R13-06: Deleting cross-month boundary revision `2026-10-01_r1` mid-publish right before
      // September commits MUST throw `data-loss` on Read 1!
      const env06 = createControllableHospital();
      seedBedDay(env06, '2026-10-01', 'ep-r1306', 'C2', '2026-10-03T18:00:00.000Z');
      const oct06 = await readMonthProjection(
        env06.hospital,
        { month: '2026-10', detail: 'control' },
        nowOct
      );
      expect(oct06.days['2026-10-01'].state).toBe('conforme');
      seedBedDay(env06, '2026-09-30', 'ep-r1306', 'C2', '2026-10-03T18:00:00.000Z');
      env06.setBeforeNextTx(async () => {
        env06.del(
          `hospitals/hanga_roa/cudyrMonths/2026-10/days/2026-10-01_r${oct06.days['2026-10-01'].revision}`
        );
      });
      await expect(
        readMonthProjection(env06.hospital, { month: '2026-09', detail: 'control' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('R13-10: Real Firebase Functions v2 onCall HTTP serialization of FIRST materialization MUST', async () => {
      // R13-10: Real Firebase Functions v2 `onCall` HTTP serialization of FIRST materialization MUST
      // match `cudyrDayClientContentDigest` on Read 1 (zero `undefined` -> `null` drift)!
      const env10 = createControllableHospital();
      seedBedDay(env10, '2026-09-01', 'ep-r1310', 'C2', '2026-09-04T18:00:00.000Z');
      const callable10 = firebaseHttps.onCall(() =>
        readMonthProjection(env10.hospital, { month: '2026-09', detail: 'control' }, nowOct)
      );
      const serialized10 = await new Promise<{ result: Record<string, unknown> }>(resolve => {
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
        callable10(req, res);
      });
      const wireReply10 = serialized10.result as {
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
      const ch10 = wireReply10.changedDays.find(d => d.date === '2026-09-01')!;
      const wireDigest10 = await engine.cudyrDayClientContentDigest({
        date: '2026-09-01',
        rows: ch10.rows,
        coverage: ch10.coverage,
        archive: ch10.archive,
        exclusions: ch10.exclusions,
        issues: ch10.issues,
      });
      expect(wireDigest10).toBe(wireReply10.days['2026-09-01'].contentDigest);
    });

    it('R13-11 & R13-12: Approver UID tamper/deletion MUST fail control, full & indicator; missing', async () => {
      // R13-11 & R13-12: Approver UID tamper/deletion MUST fail control, full & indicator; missing
      // `contentDigest` on a `conforme` day MUST block direct approval AND self-heal cleanly on read!
      const env11 = createControllableHospital();
      seedBedDay(env11, '2026-09-01', 'ep-r1311', 'C2', '2026-09-04T18:00:00.000Z');
      for (let d = 2; d <= 30; d += 1) {
        const iso = `2026-09-${String(d).padStart(2, '0')}`;
        env11.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      const mat11 = await readMonthProjection(
        env11.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      // R13-12a: Remove `contentDigest` from conforme 2026-09-01 -> direct approval MUST fail!
      const idx11Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const rawIdx11 = env11.docs.get(idx11Path)!.data as {
        days: Record<string, Record<string, unknown>>;
      };
      const origDigest11 = rawIdx11.days['2026-09-01'].contentDigest;
      const origRev11 = rawIdx11.days['2026-09-01'].revision;
      const { contentDigest: _dropDigest, ...day1WithoutDigest } = rawIdx11.days['2026-09-01'];
      env11.put(idx11Path, {
        ...rawIdx11,
        days: { ...rawIdx11.days, '2026-09-01': day1WithoutDigest },
      });
      const daysPayload11 = Object.values(
        mat11.days as Record<string, { date: string; revision: number; fingerprint: string }>
      )
        .sort((a, b) => a.date.localeCompare(b.date))
        .map(d => ({ date: d.date, revision: d.revision, fingerprint: d.fingerprint }));
      await expect(
        saveCudyrCensusApproval({
          hospital: env11.hospital,
          runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
            env11.hospital.firestore.runTransaction(fn),
          actor,
          data: {
            schemaVersion: 1,
            action: 'approve_census',
            confirmed: true,
            month: '2026-09',
            policyVersion: 3,
            expectedRevision: 0,
            expectedMonthRevision: mat11.revision,
            operationId: '00000000-0000-4000-8000-000000131201',
            reason: 'Intento aprobar sin contentDigest R13-12.',
            days: daysPayload11,
          },
          now: () => nowOct.toISOString(),
        })
      ).rejects.toMatchObject({ code: 'failed-precondition' });

      // R13-12b: `readMonthProjection` MUST self-heal `contentDigest` from the intact immutable
      // revision WITHOUT minting a new day revision!
      const healed12 = await readMonthProjection(
        env11.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      expect(healed12.readIncomplete).toBe(false);
      expect(healed12.days['2026-09-01'].contentDigest).toBe(origDigest11);
      expect(healed12.days['2026-09-01'].revision).toBe(origRev11);

      // Now approve cleanly -> then test R13-11 (delete & substitute approvedBy.uid)!
      await saveCudyrCensusApproval({
        hospital: env11.hospital,
        runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
          env11.hospital.firestore.runTransaction(fn),
        actor,
        data: {
          schemaVersion: 1,
          action: 'approve_census',
          confirmed: true,
          month: '2026-09',
          policyVersion: 3,
          expectedRevision: 0,
          expectedMonthRevision: healed12.revision,
          operationId: '00000000-0000-4000-8000-000000131101',
          reason: 'Cierre oficial válido R13-11.',
          days: daysPayload11,
        },
        now: () => nowOct.toISOString(),
      });
      const approvedIdx11 = env11.docs.get(idx11Path)!.data as {
        official: { approvalId: string; approvedByUid?: string };
      };
      expect(approvedIdx11.official.approvedByUid).toBe('u-r13');
      const audit11Path = `hospitals/hanga_roa/cudyrVerifiedContexts/2026-09/revisions/${approvedIdx11.official.approvalId}`;
      const origAudit11 = env11.docs.get(audit11Path)!.data as {
        review: { censusApproval: { approvedBy: { uid?: string; name: string } } };
      };
      // Delete UID while keeping name -> control, full, indicator MUST all reject official!
      env11.put(audit11Path, {
        ...origAudit11,
        review: {
          ...origAudit11.review,
          censusApproval: {
            ...origAudit11.review.censusApproval,
            approvedBy: { name: 'Admin R13' },
          },
        },
      });
      const ctrlNoUid = await readMonthProjection(
        env11.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      expect(ctrlNoUid.official).toBeUndefined();
      expect(ctrlNoUid.readIncomplete).toBe(true);
      const fullNoUid = await readMonthProjection(
        env11.hospital,
        { month: '2026-09', detail: 'full' },
        nowOct
      );
      expect(fullNoUid.official).toBeUndefined();
      expect(fullNoUid.readIncomplete).toBe(true);
      const indNoUid = await readIndicatorSummary(
        env11.hospital,
        { throughMonth: '2026-09' },
        nowOct
      );
      expect(indNoUid.months['2026-09'].quality).not.toBe('Oficial');
      // Substitute UID while keeping name -> control, full, indicator MUST still reject official!
      env11.put(audit11Path, {
        ...origAudit11,
        review: {
          ...origAudit11.review,
          censusApproval: {
            ...origAudit11.review.censusApproval,
            approvedBy: { uid: 'u-impostor', name: 'Admin R13' },
          },
        },
      });
      const ctrlSubUid = await readMonthProjection(
        env11.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      expect(ctrlSubUid.official).toBeUndefined();
      expect(ctrlSubUid.readIncomplete).toBe(true);
      const indSubUid = await readIndicatorSummary(
        env11.hospital,
        { throughMonth: '2026-09' },
        nowOct
      );
      expect(indSubUid.months['2026-09'].quality).not.toBe('Oficial');
    });

    it('R14-01: Two distinct capture docs sharing the SAME spoofed internal id where one', async () => {
      // R14-01: Two distinct capture docs sharing the SAME spoofed internal `id` where one
      // references a missing observation MUST NOT overwrite each other — `conforme` & approval blocked!
      const env1401 = createControllableHospital();
      seedBedDay(env1401, '2026-09-01', 'ep-r1401', 'C2', '2026-09-04T18:00:00.000Z');
      // Put a second capture doc under a distinct Firestore doc ID that spoofs the first doc's `id`!
      env1401.put('hospitals/hanga_roa/cudyrCaptures/cap-r1401-corrupt', {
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
      const res1401 = await readMonthProjection(
        env1401.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      expect(res1401.days['2026-09-01'].state).not.toBe('conforme');
      expect(res1401.days['2026-09-01'].approvable).toBe(false);
    });

    it('R14-04: Deleting contentDigest from a mutable pending day (needsEloisa: true) MUST', async () => {
      // R14-04: Deleting `contentDigest` from a mutable `pending` day (`needsEloisa: true`) MUST
      // schedule rematerialization on next read & repair `contentDigest` (never stuck forever)!
      const env1404 = createControllableHospital();
      env1404.put('hospitals/hanga_roa/dailyRecords/2026-09-01', {
        date: '2026-09-01',
        lastUpdated: '2026-09-01T23:00:00.000Z',
        beds: {
          R1: {
            patientName: 'Pac R1404',
            rut: '11.111.111-1',
            clinicalEpisodeId: 'ep-r1404',
            bedMode: 'Cama',
            admissionDate: '2026-09-01',
            admissionTime: '08:00',
            pathology: 'Dx',
            specialty: 'Medicina Interna',
          },
        },
        discharges: [],
        transfers: [],
        cma: [],
      });
      const init1404 = await readMonthProjection(
        env1404.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      expect(init1404.days['2026-09-01'].state).toBe('pending');
      expect(init1404.days['2026-09-01'].needsEloisa).toBe(true);
      const origDigest1404 = init1404.days['2026-09-01'].contentDigest;
      expect(origDigest1404).toMatch(/^[a-f0-9]{64}$/);
      const idx1404Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const rawIdx1404 = env1404.docs.get(idx1404Path)!.data as {
        days: Record<string, Record<string, unknown>>;
      };
      const { contentDigest: _dropPendingDigest, ...pendingNoDigest } =
        rawIdx1404.days['2026-09-01'];
      env1404.put(idx1404Path, {
        ...rawIdx1404,
        days: { ...rawIdx1404.days, '2026-09-01': pendingNoDigest },
      });
      const repaired1404 = await readMonthProjection(
        env1404.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      expect(repaired1404.readIncomplete).toBe(false);
      expect(repaired1404.days['2026-09-01'].contentDigest).toBe(origDigest1404);
    });

    it('R15-02: Capture with id: ’’ AND observation with id: null or id: ’’ MUST block', async () => {
      // R15-02: Capture with `id: ''` AND observation with `id: null` or `id: ''` MUST block
      // `conforme` on materialization AND fail `full` verification when mutated post-materialization!
      for (const [label, targetKind, badId] of [
        ['cap-empty', 'cap', ''],
        ['obs-null', 'obs', null],
        ['obs-empty', 'obs', ''],
      ] as const) {
        const env1502 = createControllableHospital();
        seedBedDay(env1502, '2026-09-01', `ep-r1502-${label}`, 'C2', '2026-09-04T18:00:00.000Z');
        const docPath =
          targetKind === 'cap'
            ? `hospitals/hanga_roa/cudyrCaptures/cap-ep-r1502-${label}-2026-09-01`
            : `hospitals/hanga_roa/cudyrHistory/obs-ep-r1502-${label}-2026-09-01`;
        env1502.put(docPath, { ...env1502.docs.get(docPath)!.data, id: badId });
        const res1502 = await readMonthProjection(
          env1502.hospital,
          { month: '2026-09', detail: 'control' },
          nowOct
        );
        expect(res1502.days['2026-09-01'].state).not.toBe('conforme');
        expect(res1502.days['2026-09-01'].approvable).toBe(false);
      }
      // Post-materialization mutation of observation `id: null` -> `full` detects mismatch!
      const env1502Post = createControllableHospital();
      seedBedDay(env1502Post, '2026-09-01', 'ep-r1502-post', 'C2', '2026-09-04T18:00:00.000Z');
      await readMonthProjection(
        env1502Post.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      const obsPostPath = 'hospitals/hanga_roa/cudyrHistory/obs-ep-r1502-post-2026-09-01';
      env1502Post.put(obsPostPath, { ...env1502Post.docs.get(obsPostPath)!.data, id: null });
      const full1502Post = await readMonthProjection(
        env1502Post.hospital,
        { month: '2026-09', detail: 'full' },
        nowOct
      );
      expect(full1502Post.readIncomplete).toBe(true);
    });

    it('R15-03: D+1 (2026-10-01) observation with DIFFERENT episode, SAME RUT, and mismatched', async () => {
      // R15-03: D+1 (`2026-10-01`) observation with DIFFERENT episode, SAME RUT, and mismatched
      // `id` MUST block `conforme` / `approvable` on `2026-09-30`!
      const env1503 = createControllableHospital();
      seedBedDay(env1503, '2026-09-30', 'ep-r1503-sep', 'C2', '2026-10-02T18:00:00.000Z');
      env1503.put('hospitals/hanga_roa/cudyrHistory/obs-r1503-oct1-rut', {
        id: 'wrong-internal-id',
        eventKey: 'ev-r1503-oct1',
        censusDate: '2026-10-01',
        captureCensusDate: '2026-10-01',
        firstCapturedAt: '2026-10-02T18:00:00.000Z',
        lastVerifiedAt: '2026-10-02T18:00:00.000Z',
        captureContexts: [
          { clinicalEpisodeId: 'ep-r1503-other', rut: '11.111.111-1', patientName: 'Pac Rut' },
        ],
        evaluation: {
          clinicalEpisodeId: 'ep-r1503-other',
          sourceEvaluationId: 's-r1503-oct1',
          source: 'gestion_camas',
          category: 'C3',
          recordedAt: '2026-10-01T21:00:00-05:00',
          author: 'Enf',
          isDeleted: false,
        },
      });
      const res1503 = await readMonthProjection(
        env1503.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      expect(res1503.days['2026-09-30'].state).not.toBe('conforme');
      expect(res1503.days['2026-09-30'].approvable).toBe(false);
    });

    it('R15-05 (server): Deleting an observation on an approved month -> detail: ’full’ MUST', async () => {
      // R15-05 (server): Deleting an observation on an approved month -> `detail: 'full'` MUST
      // return `readIncomplete: true`, `official: undefined`, AND strip per-day approvals!
      const env1505 = createControllableHospital();
      seedBedDay(env1505, '2026-09-01', 'ep-r1505', 'C2', '2026-09-04T18:00:00.000Z');
      for (let d = 2; d <= 30; d += 1) {
        const iso = `2026-09-${String(d).padStart(2, '0')}`;
        env1505.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      const mat1505 = await readMonthProjection(
        env1505.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      await saveCudyrCensusApproval({
        hospital: env1505.hospital,
        runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
          env1505.hospital.firestore.runTransaction(fn),
        actor,
        data: {
          schemaVersion: 1,
          action: 'approve_census',
          confirmed: true,
          month: '2026-09',
          policyVersion: 3,
          expectedRevision: 0,
          expectedMonthRevision: mat1505.revision,
          operationId: '00000000-0000-4000-8000-000000150501',
          reason: 'Cierre oficial válido R15-05.',
          days: Object.values(
            mat1505.days as Record<string, { date: string; revision: number; fingerprint: string }>
          )
            .sort((a, b) => a.date.localeCompare(b.date))
            .map(d => ({ date: d.date, revision: d.revision, fingerprint: d.fingerprint })),
        },
        now: () => nowOct.toISOString(),
      });
      env1505.del('hospitals/hanga_roa/cudyrHistory/obs-ep-r1505-2026-09-01');
      const full1505 = await readMonthProjection(
        env1505.hospital,
        { month: '2026-09', detail: 'full' },
        nowOct
      );
      expect(full1505.readIncomplete).toBe(true);
      expect(full1505.official).toBeUndefined();
      expect(
        Object.values(full1505.days as Record<string, { approved?: unknown }>).every(
          d => !d.approved
        )
      ).toBe(true);
      expect(
        (full1505.changedDays as Array<{ coverage?: { reconstructionApproval?: unknown } }>).every(
          c => !c.coverage?.reconstructionApproval
        )
      ).toBe(true);
    });

    it('R15-07: Extraneous out-of-month key (2026-08-31) inside September’s index MUST NOT be', async () => {
      // R15-07: Extraneous out-of-month key (`2026-08-31`) inside September's index MUST NOT be
      // summed into September's indicator or accepted as `ready`!
      const env1507 = createControllableHospital();
      seedBedDay(env1507, '2026-09-01', 'ep-r1507', 'C2', '2026-09-04T18:00:00.000Z');
      for (let d = 2; d <= 30; d += 1) {
        const iso = `2026-09-${String(d).padStart(2, '0')}`;
        env1507.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      await readMonthProjection(env1507.hospital, { month: '2026-09', detail: 'control' }, nowOct);
      const idx1507Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const rawIdx1507 = env1507.docs.get(idx1507Path)!.data as {
        days: Record<string, Record<string, unknown>>;
      };
      env1507.put(idx1507Path, {
        ...rawIdx1507,
        days: {
          ...rawIdx1507.days,
          '2026-08-31': {
            revision: 1,
            fingerprint: 'f'.repeat(64),
            state: 'conforme',
            eligible: 10,
            categorized: 0,
            review: 0,
            excluded: 0,
          },
        },
      });
      const ind1507Prior = await readIndicatorSummary(
        env1507.hospital,
        { throughMonth: '2026-10' },
        nowOct
      );
      expect(ind1507Prior.months['2026-09'].state).not.toBe('ready');
      await expect(
        readIndicatorSummary(env1507.hospital, { throughMonth: '2026-09' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('R16-04: Indicator & Control MUST reject tampered internal month AND impossible arithmetic', async () => {
      // R16-04: Indicator & Control MUST reject tampered internal `month` AND impossible arithmetic
      // counters (`categorized: 9, eligible: 1`) — NEVER returning `ready · 0/0` or `ready · 9/1`!
      const env1604 = createControllableHospital();
      seedBedDay(env1604, '2026-09-01', 'ep-r1604', 'C2', '2026-09-04T18:00:00.000Z');
      for (let d = 2; d <= 30; d += 1) {
        const iso = `2026-09-${String(d).padStart(2, '0')}`;
        env1604.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      await readMonthProjection(env1604.hospital, { month: '2026-09', detail: 'control' }, nowOct);
      const idx1604Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const cleanIdx1604 = structuredClone(env1604.docs.get(idx1604Path)!.data) as Record<
        string,
        unknown
      > & { days: Record<string, Record<string, unknown>> };
      // Subcase A: Tampered internal `month: '2026-08'` inside doc `cudyrMonths/2026-09`.
      env1604.put(idx1604Path, { ...cleanIdx1604, month: '2026-08' });
      const ind1604Month = await readIndicatorSummary(
        env1604.hospital,
        { throughMonth: '2026-10' },
        nowOct
      );
      expect(ind1604Month.months['2026-09'].state).not.toBe('ready');
      await expect(
        readMonthProjection(env1604.hospital, { month: '2026-09', detail: 'control' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
      // Subcase B: Impossible counters `categorized: 9, eligible: 1` on `2026-09-01`.
      env1604.put(idx1604Path, {
        ...cleanIdx1604,
        days: {
          ...cleanIdx1604.days,
          '2026-09-01': { ...cleanIdx1604.days['2026-09-01'], categorized: 9, eligible: 1 },
        },
      });
      const ind1604CountsPrior = await readIndicatorSummary(
        env1604.hospital,
        { throughMonth: '2026-10' },
        nowOct
      );
      expect(ind1604CountsPrior.months['2026-09'].state).not.toBe('ready');
      await expect(
        readIndicatorSummary(env1604.hospital, { throughMonth: '2026-09' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('R16-05: A post-cutoff capture with observedAt 5 seconds ahead of the server clock stays', async () => {
      // R16-05: A post-cutoff capture with `observedAt` 5 seconds ahead of the server clock stays
      // `pending` at `t0`, does NOT recalculate prematurely at `t0 + 2s`, and automatically
      // re-evaluates ONLY that day to `conforme` / `approvable: true` at `t0 + 10s` with zero new writes!
      const t0 = new Date('2026-09-04T18:00:00.000Z');
      const tPlus2s = new Date('2026-09-04T18:00:02.000Z');
      const tPlus10s = new Date('2026-09-04T18:00:10.000Z');
      const env1605 = createControllableHospital();
      seedBedDay(env1605, '2026-09-01', 'ep-r1605-future', 'C2', '2026-09-04T18:00:00.000Z');
      env1605.put('hospitals/hanga_roa/dailyRecords/2026-09-02', {
        date: '2026-09-02',
        lastUpdated: '2026-09-02T23:00:00.000Z',
        beds: {
          R2: {
            patientName: 'Pac R1605 OK',
            rut: '22.222.222-2',
            clinicalEpisodeId: 'ep-r1605-ok',
            bedMode: 'Cama',
            admissionDate: '2026-09-02',
            admissionTime: '08:00',
            pathology: 'Dx',
            specialty: 'Medicina Interna',
          },
        },
        discharges: [],
        transfers: [],
        cma: [],
      });
      env1605.put('hospitals/hanga_roa/cudyrHistory/obs-ep-r1605-ok-2026-09-02', {
        id: 'obs-ep-r1605-ok-2026-09-02',
        eventKey: 'ev-ep-r1605-ok-2026-09-02',
        censusDate: '2026-09-02',
        captureCensusDate: '2026-09-02',
        firstCapturedAt: '2026-09-04T17:55:00.000Z',
        lastVerifiedAt: '2026-09-04T17:55:00.000Z',
        captureContexts: [
          {
            clinicalEpisodeId: 'ep-r1605-ok',
            rut: '22.222.222-2',
            patientName: 'Pac R1605 OK',
            bedId: 'R2',
            bedMode: 'Cama',
          },
        ],
        evaluation: {
          clinicalEpisodeId: 'ep-r1605-ok',
          sourceEvaluationId: 's-ep-r1605-ok-2026-09-02',
          source: 'gestion_camas',
          category: 'C3',
          recordedAt: '2026-09-02T21:00:00-05:00',
          author: 'Enf',
          isDeleted: false,
        },
      });
      env1605.put('hospitals/hanga_roa/cudyrCaptures/cap-ep-r1605-ok-2026-09-02', {
        id: 'cap-ep-r1605-ok-2026-09-02',
        censusDate: '2026-09-02',
        receivedAt: '2026-09-04T17:55:00.000Z',
        observationIds: ['obs-ep-r1605-ok-2026-09-02'],
        captureContexts: [],
        capture: {
          id: 'run-ep-r1605-ok-2026-09-02',
          clinicalEpisodeId: 'ep-r1605-ok',
          status: 'observed',
          metadataStatus: 'complete',
          observedAt: '2026-09-04T17:55:00.000Z',
          part: 0,
          totalParts: 1,
          totalEvaluations: 1,
        },
      });
      for (const iso of ['2026-09-03', '2026-09-04']) {
        env1605.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      const cap1605Path = 'hospitals/hanga_roa/cudyrCaptures/cap-ep-r1605-future-2026-09-01';
      const origCap1605 = env1605.docs.get(cap1605Path)!.data as {
        capture: Record<string, unknown>;
      };
      env1605.put(cap1605Path, {
        ...origCap1605,
        receivedAt: '2026-09-04T18:00:00.000Z',
        capture: { ...origCap1605.capture, observedAt: '2026-09-04T18:00:05.000Z' },
      });
      const init1605 = await readMonthProjection(
        env1605.hospital,
        { month: '2026-09', detail: 'control' },
        t0
      );
      expect(init1605.days['2026-09-01'].state).toBe('pending');
      expect(init1605.days['2026-09-01'].approvable).toBe(false);
      expect(init1605.days['2026-09-02'].state).toBe('conforme');
      const day2Rev1605 = init1605.days['2026-09-02'].revision;
      const known1605 = Object.fromEntries(
        Object.entries(init1605.days as Record<string, { revision: number }>).map(([d, v]) => [
          d,
          v.revision,
        ])
      );
      // Before maturation (+2s): unchanged fast path (no wasted recalculation)!
      const early1605 = await readMonthProjection(
        env1605.hospital,
        {
          month: '2026-09',
          detail: 'control',
          knownRevision: init1605.revision,
          knownDays: known1605,
        },
        tPlus2s
      );
      expect(early1605.state).toBe('unchanged');
      // Recovery plan at +10s marks matured day dirty so Eloísa isn't queried blindly!
      const plan1605 = await readRecoveryPlan(
        env1605.hospital,
        { dates: ['2026-09-01', '2026-09-02'] },
        tPlus10s
      );
      expect(plan1605.days['2026-09-01'].dirty).toBe(true);
      expect(plan1605.days['2026-09-02'].state).toBe('conforme');
      // At +10s (zero writes): incremental read re-evaluates ONLY 2026-09-01 -> conforme & approvable!
      const matured1605 = await readMonthProjection(
        env1605.hospital,
        {
          month: '2026-09',
          detail: 'control',
          knownRevision: init1605.revision,
          knownDays: known1605,
        },
        tPlus10s
      );
      expect(matured1605.days['2026-09-01'].state).toBe('conforme');
      expect(matured1605.days['2026-09-01'].approvable).toBe(true);
      expect(matured1605.days['2026-09-01'].needsEloisa).toBe(false);
      expect(matured1605.days['2026-09-02'].revision).toBe(day2Rev1605);
    });

    it('R17-05: Cross-month continuity MUST fail closed with data-loss when predecessor (2026-09)', async () => {
      // R17-05: Cross-month continuity MUST fail closed with `data-loss` when predecessor (`2026-09`)
      // or successor (`2026-10`) v3 index has a tampered internal `month`!
      const env1705 = createControllableHospital();
      seedBedDay(env1705, '2026-09-30', 'ep-r1705', 'C2', '2026-10-03T18:00:00.000Z');
      seedBedDay(env1705, '2026-10-01', 'ep-r1705', 'C3', '2026-10-03T18:00:00.000Z');
      await readMonthProjection(env1705.hospital, { month: '2026-09', detail: 'control' }, nowOct);
      const sepIdx1705 = env1705.docs.get('hospitals/hanga_roa/cudyrMonths/2026-09')!
        .data as Record<string, unknown>;
      env1705.put('hospitals/hanga_roa/cudyrMonths/2026-09', { ...sepIdx1705, month: '2026-08' });
      await expect(
        readMonthProjection(env1705.hospital, { month: '2026-10', detail: 'control' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
      // Restore Sep and tamper Oct's internal `month` while Sep re-materializes Sep 30 boundary.
      env1705.put('hospitals/hanga_roa/cudyrMonths/2026-09', sepIdx1705);
      await readMonthProjection(env1705.hospital, { month: '2026-10', detail: 'control' }, nowOct);
      const octIdx1705 = env1705.docs.get('hospitals/hanga_roa/cudyrMonths/2026-10')!
        .data as Record<string, unknown>;
      env1705.put('hospitals/hanga_roa/cudyrMonths/2026-10', { ...octIdx1705, month: '2026-11' });
      env1705.del('hospitals/hanga_roa/cudyrMonths/2026-09');
      await expect(
        readMonthProjection(env1705.hospital, { month: '2026-09', detail: 'control' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('R17-06: readRecoveryPlan MUST NOT return conforme, dirty: false when a conforme day', async () => {
      // R17-06: `readRecoveryPlan` MUST NOT return `conforme, dirty: false` when a `conforme` day
      // has corrupted counters (`categorized: 12, eligible: 1`)!
      const env1706 = createControllableHospital();
      seedBedDay(env1706, '2026-09-01', 'ep-r1706', 'C2', '2026-09-04T18:00:00.000Z');
      await readMonthProjection(env1706.hospital, { month: '2026-09', detail: 'control' }, nowOct);
      const idx1706Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const raw1706 = env1706.docs.get(idx1706Path)!.data as {
        days: Record<string, Record<string, unknown>>;
      };
      env1706.put(idx1706Path, {
        ...raw1706,
        days: {
          ...raw1706.days,
          '2026-09-01': { ...raw1706.days['2026-09-01'], categorized: 12, eligible: 1 },
        },
      });
      const plan1706 = await readRecoveryPlan(env1706.hospital, { dates: ['2026-09-01'] }, nowOct);
      expect(plan1706.days['2026-09-01'].state).not.toBe('conforme');
      expect(plan1706.days['2026-09-01'].dirty).toBe(true);
    });

    it('R17-07: Pending day without census whose categorized was corrupted to null MUST rewrite', async () => {
      // R17-07: Pending day without census whose `categorized` was corrupted to `null` MUST rewrite
      // cleanly to integer `0` (not stay persisted as `null`) so indicator recovers to `ready`!
      const env1707 = createControllableHospital();
      await readMonthProjection(env1707.hospital, { month: '2026-09', detail: 'control' }, nowOct);
      const idx1707Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const raw1707 = env1707.docs.get(idx1707Path)!.data as {
        days: Record<string, Record<string, unknown>>;
      };
      env1707.put(idx1707Path, {
        ...raw1707,
        days: {
          ...raw1707.days,
          '2026-09-01': { ...raw1707.days['2026-09-01'], categorized: null },
        },
      });
      await readMonthProjection(env1707.hospital, { month: '2026-09', detail: 'control' }, nowOct);
      const healed1707 = env1707.docs.get(idx1707Path)!.data as {
        days: Record<string, Record<string, unknown>>;
      };
      expect(healed1707.days['2026-09-01'].categorized).toBe(0);
      const ind1707 = await readIndicatorSummary(
        env1707.hospital,
        { throughMonth: '2026-10' },
        nowOct
      );
      expect(ind1707.months['2026-09'].state).toBe('ready');
    });

    it('R17-08: Index with invalid negative revision (-1) MUST fail closed (NEVER publish ready', async () => {
      // R17-08: Index with invalid negative revision (`-1`) MUST fail closed (NEVER publish `ready`
      // with revision `-1`)!
      const env1708 = createControllableHospital();
      seedBedDay(env1708, '2026-09-01', 'ep-r1708', 'C2', '2026-09-04T18:00:00.000Z');
      await readMonthProjection(env1708.hospital, { month: '2026-09', detail: 'control' }, nowOct);
      const idx1708Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const raw1708 = env1708.docs.get(idx1708Path)!.data as Record<string, unknown>;
      env1708.put(idx1708Path, { ...raw1708, revision: -1 });
      const ind1708Prior = await readIndicatorSummary(
        env1708.hospital,
        { throughMonth: '2026-10' },
        nowOct
      );
      expect(ind1708Prior.months['2026-09'].state).not.toBe('ready');
      await expect(
        readIndicatorSummary(env1708.hospital, { throughMonth: '2026-09' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('R18-03: Official approval MUST fail closed with data-loss when a zero-patient day’s', async () => {
      // R18-03: Official approval MUST fail closed with `data-loss` when a zero-patient day's
      // index counter `categorized` was corrupted to `null` (no `Number(null || 0)` coercion)!
      const env1803 = createControllableHospital();
      seedBedDay(env1803, '2026-09-01', 'ep-r1803', 'C2', '2026-09-04T18:00:00.000Z');
      for (let d = 2; d <= 30; d += 1) {
        const iso = `2026-09-${String(d).padStart(2, '0')}`;
        env1803.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      const mat1803 = await readMonthProjection(
        env1803.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      const idx1803Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const raw1803 = env1803.docs.get(idx1803Path)!.data as {
        days: Record<string, Record<string, unknown>>;
      };
      env1803.put(idx1803Path, {
        ...raw1803,
        days: {
          ...raw1803.days,
          '2026-09-02': { ...raw1803.days['2026-09-02'], categorized: null },
        },
      });
      await expect(
        saveCudyrCensusApproval({
          hospital: env1803.hospital,
          runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
            env1803.hospital.firestore.runTransaction(fn),
          actor,
          data: {
            schemaVersion: 1,
            action: 'approve_census',
            confirmed: true,
            month: '2026-09',
            policyVersion: 3,
            expectedRevision: 0,
            expectedMonthRevision: mat1803.revision,
            operationId: '00000000-0000-4000-8000-000000180301',
            reason: 'Intento aprobación con categorized null R18-03.',
            days: Object.values(
              mat1803.days as Record<
                string,
                { date: string; revision: number; fingerprint: string }
              >
            )
              .sort((a, b) => a.date.localeCompare(b.date))
              .map(d => ({ date: d.date, revision: d.revision, fingerprint: d.fingerprint })),
          },
          now: () => nowOct.toISOString(),
        })
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('R18-05: A conforme day tampered to review: 1 MUST fail closed in recovery plan,', async () => {
      // R18-05: A `conforme` day tampered to `review: 1` MUST fail closed in recovery plan,
      // indicator, and Control (NEVER returning `dirty: false` or `ready`)!
      const env1805 = createControllableHospital();
      seedBedDay(env1805, '2026-09-01', 'ep-r1805', 'C2', '2026-09-04T18:00:00.000Z');
      await readMonthProjection(env1805.hospital, { month: '2026-09', detail: 'control' }, nowOct);
      const idx1805Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const raw1805 = env1805.docs.get(idx1805Path)!.data as {
        days: Record<string, Record<string, unknown>>;
      };
      env1805.put(idx1805Path, {
        ...raw1805,
        days: {
          ...raw1805.days,
          '2026-09-01': { ...raw1805.days['2026-09-01'], review: 1 },
        },
      });
      const plan1805 = await readRecoveryPlan(env1805.hospital, { dates: ['2026-09-01'] }, nowOct);
      expect(plan1805.days['2026-09-01'].state).not.toBe('conforme');
      expect(plan1805.days['2026-09-01'].dirty).toBe(true);
      const ind1805 = await readIndicatorSummary(
        env1805.hospital,
        { throughMonth: '2026-10' },
        nowOct
      );
      expect(ind1805.months['2026-09'].state).not.toBe('ready');
      await expect(
        readMonthProjection(env1805.hospital, { month: '2026-09', detail: 'control' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('R18-06: Mutable day with corrupted revision (0, ’11’, 2.5, null) MUST fail closed', async () => {
      // R18-06: Mutable day with corrupted `revision` (`0`, `'11'`, `2.5`, `null`) MUST fail closed
      // with `data-loss` (NEVER publishing invalid revisions or throwing raw `ALREADY_EXISTS`)!
      for (const badRev of [0, '11', 2.5, null]) {
        const env1806 = createControllableHospital();
        await readMonthProjection(
          env1806.hospital,
          { month: '2026-09', detail: 'control' },
          nowOct
        );
        const idx1806Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
        const raw1806 = env1806.docs.get(idx1806Path)!.data as {
          days: Record<string, Record<string, unknown>>;
        };
        env1806.put(idx1806Path, {
          ...raw1806,
          days: {
            ...raw1806.days,
            '2026-09-01': { ...raw1806.days['2026-09-01'], revision: badRev },
          },
        });
        await expect(
          readMonthProjection(env1806.hospital, { month: '2026-09', detail: 'control' }, nowOct)
        ).rejects.toMatchObject({ code: 'data-loss' });
      }
    });

    it('R19-01: Official approval MUST fail closed with data-loss when a day’s index metadata has', async () => {
      // R19-01: Official approval MUST fail closed with `data-loss` when a day's index metadata has
      // `needsEloisa: true` OR non-boolean `approvable: 'yes'` (NEVER persisting an unreadable closure)!
      for (const badPatch of [{ needsEloisa: true }, { approvable: 'yes' }] as const) {
        const env1901 = createControllableHospital();
        seedBedDay(env1901, '2026-09-01', 'ep-r1901', 'C2', '2026-09-04T18:00:00.000Z');
        for (let d = 2; d <= 30; d += 1) {
          const iso = `2026-09-${String(d).padStart(2, '0')}`;
          env1901.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
            date: iso,
            lastUpdated: `${iso}T23:00:00.000Z`,
            beds: {},
            discharges: [],
            transfers: [],
            cma: [],
          });
        }
        const mat1901 = await readMonthProjection(
          env1901.hospital,
          { month: '2026-09', detail: 'control' },
          nowOct
        );
        const idx1901Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
        const raw1901 = env1901.docs.get(idx1901Path)!.data as {
          days: Record<string, Record<string, unknown>>;
        };
        env1901.put(idx1901Path, {
          ...raw1901,
          days: {
            ...raw1901.days,
            '2026-09-02': { ...raw1901.days['2026-09-02'], ...badPatch },
          },
        });
        await expect(
          saveCudyrCensusApproval({
            hospital: env1901.hospital,
            runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
              env1901.hospital.firestore.runTransaction(fn),
            actor,
            data: {
              schemaVersion: 1,
              action: 'approve_census',
              confirmed: true,
              month: '2026-09',
              policyVersion: 3,
              expectedRevision: 0,
              expectedMonthRevision: mat1901.revision,
              operationId: '00000000-0000-4000-8000-000000190101',
              reason: 'Intento aprobación con metadatos corruptos R19-01.',
              days: Object.values(
                mat1901.days as Record<
                  string,
                  { date: string; revision: number; fingerprint: string }
                >
              )
                .sort((a, b) => a.date.localeCompare(b.date))
                .map(d => ({ date: d.date, revision: d.revision, fingerprint: d.fingerprint })),
            },
            now: () => nowOct.toISOString(),
          })
        ).rejects.toMatchObject({ code: 'data-loss' });
      }
    });

    it('R19-05: A null persisted day entry MUST fail closed with data-loss (not ALREADY_EXISTS),', async () => {
      // R19-05: A `null` persisted day entry MUST fail closed with `data-loss` (not `ALREADY_EXISTS`),
      // and an out-of-window date with `revision: 0` MUST fail closed (never published as `unchanged`)!
      const env1905 = createControllableHospital();
      const midSep = new Date('2026-09-10T18:00:00.000Z');
      const mat1905 = await readMonthProjection(
        env1905.hospital,
        { month: '2026-09', detail: 'control' },
        midSep
      );
      const idx1905Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const raw1905 = structuredClone(env1905.docs.get(idx1905Path)!.data) as {
        days: Record<string, unknown>;
      };
      // Subcase A: `days['2026-09-01'] = null` while `days/2026-09-01_r1` already exists -> `data-loss`!
      env1905.put(idx1905Path, {
        ...raw1905,
        days: { ...raw1905.days, '2026-09-01': null },
      });
      await expect(
        readMonthProjection(env1905.hospital, { month: '2026-09', detail: 'control' }, midSep)
      ).rejects.toMatchObject({ code: 'data-loss' });
      // Subcase B: Out-of-window future date `2026-09-25` with `revision: 0` on `unchanged` request!
      const known1905 = Object.fromEntries(
        Object.entries(mat1905.days as Record<string, { revision: number }>).map(([d, v]) => [
          d,
          v.revision,
        ])
      );
      env1905.put(idx1905Path, {
        ...raw1905,
        days: {
          ...raw1905.days,
          '2026-09-25': { revision: 0, state: 'pending', fingerprint: 'f'.repeat(64) },
        },
      });
      await expect(
        readMonthProjection(
          env1905.hospital,
          {
            month: '2026-09',
            detail: 'control',
            knownRevision: mat1905.revision,
            knownDays: known1905,
          },
          midSep
        )
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('R20-01: Adding an extraneous out-of-month null key (2026-10-01: null) to September’s', async () => {
      // R20-01: Adding an extraneous out-of-month `null` key (`2026-10-01: null`) to September's
      // index MUST make `saveCudyrCensusApproval` fail closed with `data-loss` (NEVER `persisted: true`)!
      const env2001 = createControllableHospital();
      seedBedDay(env2001, '2026-09-01', 'ep-r2001', 'C2', '2026-09-04T18:00:00.000Z');
      for (let d = 2; d <= 30; d += 1) {
        const iso = `2026-09-${String(d).padStart(2, '0')}`;
        env2001.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      const mat2001 = await readMonthProjection(
        env2001.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      const idx2001Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const raw2001 = env2001.docs.get(idx2001Path)!.data as { days: Record<string, unknown> };
      env2001.put(idx2001Path, {
        ...raw2001,
        days: { ...raw2001.days, '2026-10-01': null },
      });
      await expect(
        saveCudyrCensusApproval({
          hospital: env2001.hospital,
          runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
            env2001.hospital.firestore.runTransaction(fn),
          actor,
          data: {
            schemaVersion: 1,
            action: 'approve_census',
            confirmed: true,
            month: '2026-09',
            policyVersion: 3,
            expectedRevision: 0,
            expectedMonthRevision: mat2001.revision,
            operationId: '00000000-0000-4000-8000-000000200101',
            reason: 'Intento aprobación con clave fuera de mes R20-01.',
            days: Object.values(
              mat2001.days as Record<
                string,
                { date: string; revision: number; fingerprint: string }
              >
            )
              .sort((a, b) => a.date.localeCompare(b.date))
              .map(d => ({ date: d.date, revision: d.revision, fingerprint: d.fingerprint })),
          },
          now: () => nowOct.toISOString(),
        })
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('R20-03: Corrupting an out-of-month key inside cudyrMonths/2026-09 BETWEEN prepare and', async () => {
      // R20-03: Corrupting an out-of-month key inside `cudyrMonths/2026-09` BETWEEN prepare and
      // publish transaction (without bumping `revision`) MUST fail closed with `data-loss` inside tx!
      const env2003 = createControllableHospital();
      await readMonthProjection(
        env2003.hospital,
        { month: '2026-09', detail: 'control' },
        new Date('2026-09-02T18:00:00.000Z')
      );
      const idx2003Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const origRunTx2003 = env2003.hospital.firestore.runTransaction;
      env2003.hospital.firestore.runTransaction = (async (
        fn: (tx: unknown) => Promise<unknown>
      ) => {
        const cur = env2003.docs.get(idx2003Path)!.data as { days: Record<string, unknown> };
        env2003.put(idx2003Path, { ...cur, days: { ...cur.days, '2026-10-01': null } });
        return origRunTx2003(fn);
      }) as typeof origRunTx2003;
      await expect(
        readMonthProjection(
          env2003.hospital,
          { month: '2026-09', detail: 'control' },
          new Date('2026-09-03T18:00:00.000Z')
        )
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('R21-04: Index-only reconcile tx (reconcileConformeDependsInIndex recovering missing', async () => {
      // R21-04: Index-only reconcile tx (`reconcileConformeDependsInIndex` recovering missing
      // `contentDigest`) MUST validate ALL persisted keys inside tx and fail closed with `data-loss`
      // BEFORE writing when an extraneous `null` key is injected concurrently!
      const env2104 = createControllableHospital();
      seedBedDay(env2104, '2026-09-01', 'ep-r2104', 'C2', '2026-09-04T18:00:00.000Z');
      for (let d = 2; d <= 30; d += 1) {
        const iso = `2026-09-${String(d).padStart(2, '0')}`;
        env2104.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      await readMonthProjection(env2104.hospital, { month: '2026-09', detail: 'control' }, nowOct);
      const idx2104Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const raw2104 = structuredClone(env2104.docs.get(idx2104Path)!.data) as {
        revision: number;
        days: Record<string, Record<string, unknown>>;
      };
      const origRev2104 = raw2104.revision;
      delete raw2104.days['2026-09-01'].contentDigest;
      env2104.put(idx2104Path, raw2104);
      const origRunTx2104 = env2104.hospital.firestore.runTransaction;
      env2104.hospital.firestore.runTransaction = (async (
        fn: (tx: unknown) => Promise<unknown>
      ) => {
        const cur = env2104.docs.get(idx2104Path)!.data as { days: Record<string, unknown> };
        env2104.put(idx2104Path, { ...cur, days: { ...cur.days, '2026-10-01': null } });
        return origRunTx2104(fn);
      }) as typeof origRunTx2104;
      await expect(
        readMonthProjection(env2104.hospital, { month: '2026-09', detail: 'control' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
      expect((env2104.docs.get(idx2104Path)!.data as { revision: number }).revision).toBe(
        origRev2104
      );
    });

    it('R22-02: Indicator refresh of an incomplete v3 month (m === throughMonth) MUST adopt a', async () => {
      // R22-02: Indicator refresh of an incomplete v3 month (`m === throughMonth`) MUST adopt a
      // concurrently published Policy v2 official report instead of falling back to the stale v3 index!
      const env2202 = createControllableHospital();
      for (let d = 1; d <= 3; d += 1) {
        const iso = `2026-09-${String(d).padStart(2, '0')}`;
        env2202.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      await readMonthProjection(
        env2202.hospital,
        { month: '2026-09', detail: 'control' },
        new Date('2026-09-03T18:00:00.000Z')
      );
      const v2Payload2202 = {
        schemaVersion: 1,
        policyVersion: 2,
        from: '2026-09-01',
        to: '2026-09-30',
        generatedAt: '2026-10-02T18:00:00.000Z',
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
        coverage: [],
        observations: [],
        captures: [],
        corrections: [],
        dischargeAudit: [],
        issues: [],
      };
      const v2Src2202 = await sourceVersion(env2202.hospital, '2026-09');
      const v2Ver2202 = createHash('sha256')
        .update(JSON.stringify([v2Src2202, v2Payload2202]))
        .digest('hex');
      const v2Doc2202 = {
        schemaVersion: 1,
        policyVersion: 2,
        month: '2026-09',
        version: v2Ver2202,
        sourceVersion: v2Src2202,
        savedAt: '2026-10-02T18:00:00.000Z',
        encoding: 'gzip-base64',
        report: gzipSync(Buffer.from(JSON.stringify(v2Payload2202), 'utf8')).toString('base64'),
      };
      const origGetAll2202 = env2202.hospital.firestore.getAll;
      let injectedV22202 = false;
      env2202.hospital.firestore.getAll = (async (...refs: unknown[]) => {
        const snaps = await origGetAll2202(...refs);
        if (!injectedV22202) {
          injectedV22202 = true;
          env2202.put('hospitals/hanga_roa/cudyrOfficialReports/2026-09', v2Doc2202);
        }
        return snaps;
      }) as typeof origGetAll2202;
      const ind2202 = await readIndicatorSummary(
        env2202.hospital,
        { throughMonth: '2026-09' },
        nowOct
      );
      expect(ind2202.months['2026-09']).toMatchObject({
        state: 'ready',
        quality: 'Oficial',
        through: '2026-09-30',
        eligible: 1,
        categorized: 1,
      });
    });

    it('R22-03: Deleting a frozen conforme date key from cudyrMonths/2026-09 right BEFORE the', async () => {
      // R22-03: Deleting a frozen `conforme` date key from `cudyrMonths/2026-09` right BEFORE the
      // publish transaction (without bumping `revision`) MUST fail closed with `data-loss` instead
      // of publishing a 29-day revision 2!
      const env2203 = createControllableHospital();
      seedBedDay(env2203, '2026-09-01', 'ep-r2203', 'C2', '2026-09-04T18:00:00.000Z');
      for (let d = 2; d <= 30; d += 1) {
        const iso = `2026-09-${String(d).padStart(2, '0')}`;
        env2203.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      await readMonthProjection(env2203.hospital, { month: '2026-09', detail: 'control' }, nowOct);
      const idx2203Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      // Trigger rematerialization on 2026-09-20 (mark mutable/dirty or edit 2026-09-20 census).
      const idx2203Data = structuredClone(env2203.docs.get(idx2203Path)!.data) as {
        revision: number;
        days: Record<string, Record<string, unknown>>;
      };
      const origRev2203 = idx2203Data.revision;
      idx2203Data.days['2026-09-20'].state = 'pending';
      idx2203Data.days['2026-09-20'].dirty = { kind: 'daily_record', operationId: 'op-r2203' };
      env2203.put(idx2203Path, idx2203Data);
      env2203.put('hospitals/hanga_roa/dailyRecords/2026-09-20', {
        date: '2026-09-20',
        lastUpdated: '2026-10-01T12:00:00.000Z',
        beds: {},
        discharges: [],
        transfers: [],
        cma: [],
      });
      const origRunTx2203 = env2203.hospital.firestore.runTransaction;
      env2203.hospital.firestore.runTransaction = (async (
        fn: (tx: unknown) => Promise<unknown>
      ) => {
        const cur = structuredClone(env2203.docs.get(idx2203Path)!.data) as {
          days: Record<string, unknown>;
        };
        delete cur.days['2026-09-01'];
        env2203.put(idx2203Path, cur);
        return origRunTx2203(fn);
      }) as typeof origRunTx2203;
      await expect(
        readMonthProjection(env2203.hospital, { month: '2026-09', detail: 'control' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
      expect((env2203.docs.get(idx2203Path)!.data as { revision: number }).revision).toBe(
        origRev2203
      );
    });

    it('R22-04: Part A (concurrent key deletion right before index-only reconcile tx) AND Part B', async () => {
      // R22-04: Part A (concurrent key deletion right before index-only reconcile tx) AND Part B
      // (key already missing before read while `_r1` immutable doc still exists) MUST BOTH throw
      // `data-loss` (never publishing 29 days and never leaking raw Firestore `ALREADY_EXISTS` code 6)!
      const env2204 = createControllableHospital();
      seedBedDay(env2204, '2026-09-01', 'ep-r2204', 'C2', '2026-09-04T18:00:00.000Z');
      for (let d = 2; d <= 30; d += 1) {
        const iso = `2026-09-${String(d).padStart(2, '0')}`;
        env2204.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      await readMonthProjection(env2204.hospital, { month: '2026-09', detail: 'control' }, nowOct);
      const idx2204Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const raw2204 = structuredClone(env2204.docs.get(idx2204Path)!.data) as {
        revision: number;
        days: Record<string, Record<string, unknown>>;
      };
      const origRev2204 = raw2204.revision;
      delete raw2204.days['2026-09-01'].contentDigest;
      env2204.put(idx2204Path, raw2204);
      const origRunTx2204 = env2204.hospital.firestore.runTransaction;
      env2204.hospital.firestore.runTransaction = (async (
        fn: (tx: unknown) => Promise<unknown>
      ) => {
        const cur = structuredClone(env2204.docs.get(idx2204Path)!.data) as {
          days: Record<string, unknown>;
        };
        delete cur.days['2026-09-02'];
        env2204.put(idx2204Path, cur);
        return origRunTx2204(fn);
      }) as typeof origRunTx2204;
      await expect(
        readMonthProjection(env2204.hospital, { month: '2026-09', detail: 'control' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
      expect((env2204.docs.get(idx2204Path)!.data as { revision: number }).revision).toBe(
        origRev2204
      );

      // Part B: Restore `runTransaction` — index already misses `2026-09-02` while `2026-09-02_r1`
      // remains in Firestore -> MUST throw `data-loss` (NOT `ALREADY_EXISTS` code 6)!
      env2204.hospital.firestore.runTransaction = origRunTx2204;
      await expect(
        readMonthProjection(env2204.hospital, { month: '2026-09', detail: 'control' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('R23-02: Unversioned flip of a conforme day’s state -> ’pending’ right before publish', async () => {
      // R23-02: Unversioned flip of a `conforme` day's `state` -> `'pending'` right before publish
      // tx MUST fail closed with `data-loss` (never reopening a frozen `conforme` day)!
      const env2302 = createControllableHospital();
      seedBedDay(env2302, '2026-09-01', 'ep-r2302', 'C2', '2026-09-04T18:00:00.000Z');
      for (let d = 2; d <= 30; d += 1) {
        const iso = `2026-09-${String(d).padStart(2, '0')}`;
        env2302.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      await readMonthProjection(env2302.hospital, { month: '2026-09', detail: 'control' }, nowOct);
      const idx2302Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const raw2302 = structuredClone(env2302.docs.get(idx2302Path)!.data) as {
        revision: number;
        days: Record<string, Record<string, unknown>>;
      };
      const origRev2302 = raw2302.revision;
      raw2302.days['2026-09-20'].state = 'pending';
      raw2302.days['2026-09-20'].dirty = { kind: 'daily_record', operationId: 'op-r2302' };
      env2302.put(idx2302Path, raw2302);
      const origRunTx2302 = env2302.hospital.firestore.runTransaction;
      env2302.hospital.firestore.runTransaction = (async (
        fn: (tx: unknown) => Promise<unknown>
      ) => {
        const cur = structuredClone(env2302.docs.get(idx2302Path)!.data) as {
          days: Record<string, Record<string, unknown>>;
        };
        cur.days['2026-09-01'].state = 'pending';
        env2302.put(idx2302Path, cur);
        return origRunTx2302(fn);
      }) as typeof origRunTx2302;
      await expect(
        readMonthProjection(env2302.hospital, { month: '2026-09', detail: 'control' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
      expect((env2302.docs.get(idx2302Path)!.data as { revision: number }).revision).toBe(
        origRev2302
      );
    });

    it('R23-03: Unversioned mutation of day 1’s eligible counter right before index-only reconcile', async () => {
      // R23-03: Unversioned mutation of day 1's `eligible` counter right before index-only reconcile
      // tx MUST fail closed with `data-loss` (never publishing corrupted counters to indicator)!
      const env2303 = createControllableHospital();
      seedBedDay(env2303, '2026-09-01', 'ep-r2303', 'C2', '2026-09-04T18:00:00.000Z');
      for (let d = 2; d <= 30; d += 1) {
        const iso = `2026-09-${String(d).padStart(2, '0')}`;
        env2303.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      await readMonthProjection(env2303.hospital, { month: '2026-09', detail: 'control' }, nowOct);
      const idx2303Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const raw2303 = structuredClone(env2303.docs.get(idx2303Path)!.data) as {
        revision: number;
        days: Record<string, Record<string, unknown>>;
      };
      const origRev2303 = raw2303.revision;
      delete raw2303.days['2026-09-02'].contentDigest;
      env2303.put(idx2303Path, raw2303);
      const origRunTx2303 = env2303.hospital.firestore.runTransaction;
      env2303.hospital.firestore.runTransaction = (async (
        fn: (tx: unknown) => Promise<unknown>
      ) => {
        const cur = structuredClone(env2303.docs.get(idx2303Path)!.data) as {
          days: Record<string, Record<string, unknown>>;
        };
        cur.days['2026-09-01'].eligible = 9;
        env2303.put(idx2303Path, cur);
        return origRunTx2303(fn);
      }) as typeof origRunTx2303;
      await expect(
        readMonthProjection(env2303.hospital, { month: '2026-09', detail: 'control' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
      expect((env2303.docs.get(idx2303Path)!.data as { revision: number }).revision).toBe(
        origRev2303
      );
    });

    it('R23-04: Unversioned injection of a new date key (2026-09-04) right before publish tx MUST', async () => {
      // R23-04: Unversioned injection of a new date key (`2026-09-04`) right before publish tx MUST
      // fail closed with `data-loss` (never creating `_r2` without `_r1`)!
      const env2304 = createControllableHospital();
      for (let d = 1; d <= 4; d += 1) {
        const iso = `2026-09-${String(d).padStart(2, '0')}`;
        env2304.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      await readMonthProjection(
        env2304.hospital,
        { month: '2026-09', detail: 'control' },
        new Date('2026-09-03T18:00:00.000Z')
      );
      const idx2304Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const origRunTx2304 = env2304.hospital.firestore.runTransaction;
      env2304.hospital.firestore.runTransaction = (async (
        fn: (tx: unknown) => Promise<unknown>
      ) => {
        const cur = structuredClone(env2304.docs.get(idx2304Path)!.data) as {
          days: Record<string, Record<string, unknown>>;
        };
        cur.days['2026-09-04'] = structuredClone(cur.days['2026-09-01']);
        env2304.put(idx2304Path, cur);
        return origRunTx2304(fn);
      }) as typeof origRunTx2304;
      await expect(
        readMonthProjection(
          env2304.hospital,
          { month: '2026-09', detail: 'control' },
          new Date('2026-09-04T18:00:00.000Z')
        )
      ).rejects.toMatchObject({ code: 'data-loss' });
      expect(env2304.docs.has('hospitals/hanga_roa/cudyrMonths/2026-09/days/2026-09-04_r2')).toBe(
        false
      );
    });

    it('R24-01: Simultaneous monthGuard_2026-09 token bump alongside an unversioned index.days', async () => {
      // R24-01: Simultaneous `monthGuard_2026-09` token bump alongside an unversioned `index.days`
      // mutation MUST still fail closed immediately with `data-loss` (NEVER returning `{ conflict: true }`
      // and adopting the corrupted index on retry) in BOTH publish tx AND index-only reconcile tx!
      const env2401a = createControllableHospital();
      seedBedDay(env2401a, '2026-09-01', 'ep-r2401a', 'C2', '2026-09-04T18:00:00.000Z');
      for (let d = 2; d <= 30; d += 1) {
        const iso = `2026-09-${String(d).padStart(2, '0')}`;
        env2401a.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      await readMonthProjection(env2401a.hospital, { month: '2026-09', detail: 'control' }, nowOct);
      const idx2401aPath = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const raw2401a = structuredClone(env2401a.docs.get(idx2401aPath)!.data) as {
        revision: number;
        days: Record<string, Record<string, unknown>>;
      };
      raw2401a.days['2026-09-20'].state = 'pending';
      raw2401a.days['2026-09-20'].dirty = { kind: 'daily_record', operationId: 'op-r2401a' };
      env2401a.put(idx2401aPath, raw2401a);
      const origRunTx2401a = env2401a.hospital.firestore.runTransaction;
      env2401a.hospital.firestore.runTransaction = (async (
        fn: (tx: unknown) => Promise<unknown>
      ) => {
        const cur = structuredClone(env2401a.docs.get(idx2401aPath)!.data) as {
          days: Record<string, Record<string, unknown>>;
        };
        cur.days['2026-09-01'].state = 'pending';
        env2401a.put(idx2401aPath, cur);
        env2401a.put('hospitals/hanga_roa/cudyrArchiveVersions/monthGuard_2026-09', {
          token: 'guard-bumped-r2401a',
        });
        return origRunTx2401a(fn);
      }) as typeof origRunTx2401a;
      await expect(
        readMonthProjection(env2401a.hospital, { month: '2026-09', detail: 'control' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });

      // Variant B: Index-only reconcile tx + simultaneous guard bump + unversioned counter mutation
      const env2401b = createControllableHospital();
      seedBedDay(env2401b, '2026-09-01', 'ep-r2401b', 'C2', '2026-09-04T18:00:00.000Z');
      for (let d = 2; d <= 30; d += 1) {
        const iso = `2026-09-${String(d).padStart(2, '0')}`;
        env2401b.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      await readMonthProjection(env2401b.hospital, { month: '2026-09', detail: 'control' }, nowOct);
      const idx2401bPath = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const raw2401b = structuredClone(env2401b.docs.get(idx2401bPath)!.data) as {
        revision: number;
        days: Record<string, Record<string, unknown>>;
      };
      delete raw2401b.days['2026-09-02'].contentDigest;
      env2401b.put(idx2401bPath, raw2401b);
      const origRunTx2401b = env2401b.hospital.firestore.runTransaction;
      env2401b.hospital.firestore.runTransaction = (async (
        fn: (tx: unknown) => Promise<unknown>
      ) => {
        const cur = structuredClone(env2401b.docs.get(idx2401bPath)!.data) as {
          days: Record<string, Record<string, unknown>>;
        };
        cur.days['2026-09-01'].eligible = 9;
        env2401b.put(idx2401bPath, cur);
        env2401b.put('hospitals/hanga_roa/cudyrArchiveVersions/monthGuard_2026-09', {
          token: 'guard-bumped-r2401b',
        });
        return origRunTx2401b(fn);
      }) as typeof origRunTx2401b;
      await expect(
        readMonthProjection(env2401b.hospital, { month: '2026-09', detail: 'control' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('R25-02: Tampering ONLY index.days[’2026-09-01’].eligible (1 -> 9) without bumping revision', async () => {
      // R25-02: Tampering ONLY `index.days['2026-09-01'].eligible` (1 -> 9) without bumping revision
      // MUST be rejected by `summaryDigest` in BOTH `readIndicatorSummary` (throughMonth=Sep -> data-loss,
      // throughMonth=Oct -> Sep missing, NEVER `state: 'ready', eligible: 9`) AND `readMonthProjection`!
      const env2502 = createControllableHospital();
      seedBedDay(env2502, '2026-09-01', 'ep-r2502', 'C2', '2026-09-04T18:00:00.000Z');
      for (let d = 2; d <= 30; d += 1) {
        const iso = `2026-09-${String(d).padStart(2, '0')}`;
        env2502.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      await readMonthProjection(env2502.hospital, { month: '2026-09', detail: 'control' }, nowOct);
      const indBefore2502 = await readIndicatorSummary(
        env2502.hospital,
        { throughMonth: '2026-09' },
        nowOct
      );
      expect(indBefore2502.months['2026-09']).toMatchObject({
        state: 'ready',
        eligible: 1,
        categorized: 1,
      });
      const idx2502Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const tampered2502 = structuredClone(env2502.docs.get(idx2502Path)!.data) as {
        days: Record<string, Record<string, unknown>>;
      };
      tampered2502.days['2026-09-01'].eligible = 9;
      env2502.put(idx2502Path, tampered2502);
      await expect(
        readIndicatorSummary(env2502.hospital, { throughMonth: '2026-09' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
      const indOct2502 = await readIndicatorSummary(
        env2502.hospital,
        { throughMonth: '2026-10' },
        nowOct
      );
      expect(indOct2502.months['2026-09'].state).toBe('missing');
      await expect(
        readMonthProjection(env2502.hospital, { month: '2026-09', detail: 'control' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });

      // R26-06: `readRecoveryPlan` MUST also validate `summaryDigest` and NEVER trust a tampered
      // `conforme` day (`eligible: 1 -> 9`) as `conforme, dirty: false`!
      const plan2606 = await readRecoveryPlan(env2502.hospital, { month: '2026-09' }, nowOct);
      expect(plan2606.days['2026-09-01']).toMatchObject({
        date: '2026-09-01',
        state: 'unmaterialized',
        dirty: true,
        revision: 0,
      });
    });

    it('R26-01: Approving a reconstructed day (pending -> conforme, censusAccepted: false -> true)', async () => {
      // R26-01: Approving a reconstructed day (`pending` -> `conforme`, `censusAccepted: false -> true`)
      // via `approveCudyrMonthV3InTx` MUST recompute `summaryDigest` inside the same transaction so
      // `readMonthProjection(control)`, `readMonthProjection(full)`, AND `readIndicatorSummary` ALL
      // succeed with official closure intact (never failing with `data-loss`).
      const env2601 = createControllableHospital();
      for (let d = 1; d <= 31; d += 1) {
        if (d === 30) continue;
        const iso = `2026-08-${String(d).padStart(2, '0')}`;
        env2601.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      env2601.put('hospitals/hanga_roa/dailyRecords/2026-09-01', {
        date: '2026-09-01',
        lastUpdated: '2026-09-01T23:00:00.000Z',
        beds: {},
        discharges: [],
        transfers: [],
        cma: [],
      });
      env2601.put('hospitals/hanga_roa/cudyrVerifiedContexts/2026-08', {
        schemaVersion: 1,
        month: '2026-08',
        revision: 0,
        verification: 'reviewed_documentary_context',
        entries: [],
        reconstructedDays: [
          { date: '2026-08-30', reason: 'Reconstruido R26-01', evidenceHashes: [] },
        ],
      });
      const nowSep2601 = new Date('2026-09-05T19:00:00.000Z');
      const pre2601 = await readMonthProjection(
        env2601.hospital,
        { month: '2026-08', detail: 'control' },
        nowSep2601
      );
      expect(pre2601.days['2026-08-30'].state).toBe('pending');
      expect(pre2601.days['2026-08-30'].censusAccepted).toBe(false);
      expect(pre2601.days['2026-08-30'].approvable).toBe(true);
      const {
        hasValidSummaryDigest: checkSummaryDigest26,
      } = require('../../../functions/lib/cudyr/cudyrMonthPayloadCodec.js');
      const idx2601Before = env2601.docs.get('hospitals/hanga_roa/cudyrMonths/2026-08')!.data as {
        days: Record<string, Record<string, unknown>>;
      };
      expect(checkSummaryDigest26('2026-08', '2026-08-30', idx2601Before.days['2026-08-30'])).toBe(
        true
      );
      const days2601 = Array.from({ length: 31 }, (_, i) => {
        const iso = `2026-08-${String(i + 1).padStart(2, '0')}`;
        return {
          date: iso,
          revision: pre2601.days[iso].revision,
          fingerprint: pre2601.days[iso].fingerprint,
        };
      });
      const approved2601 = (await env2601.hospital.firestore.runTransaction((tx: unknown) =>
        approveCudyrMonthV3InTx({
          tx,
          hospital: env2601.hospital,
          input: {
            month: '2026-08',
            days: days2601,
            policyVersion: 3,
            expectedRevision: 0,
            expectedMonthRevision: pre2601.revision,
            reason: 'Cierre oficial R26-01 con día reconstruido.',
            operationId: 'op-r2601-000000000001',
          },
          reviewRef: env2601.hospital.collection('cudyrVerifiedContexts').doc('2026-08'),
          auditRef: env2601.hospital
            .collection('cudyrVerifiedContexts')
            .doc('2026-08')
            .collection('revisions')
            .doc('f'.repeat(64)),
          requestHash: 'e'.repeat(64),
          actor: { uid: 'u-r2601', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
          now: '2026-09-05T19:05:00.000Z',
        })
      )) as { persisted: boolean; officialVersion: string };
      expect(approved2601.persisted).toBe(true);
      const idx2601After = env2601.docs.get('hospitals/hanga_roa/cudyrMonths/2026-08')!.data as {
        days: Record<string, Record<string, unknown>>;
      };
      expect(idx2601After.days['2026-08-30'].state).toBe('conforme');
      expect(idx2601After.days['2026-08-30'].censusAccepted).toBe(true);
      expect(checkSummaryDigest26('2026-08', '2026-08-30', idx2601After.days['2026-08-30'])).toBe(
        true
      );
      const ctrl2601 = await readMonthProjection(
        env2601.hospital,
        { month: '2026-08', detail: 'control' },
        nowSep2601
      );
      expect(ctrl2601.readIncomplete).toBe(false);
      expect(ctrl2601.official?.version).toBe(approved2601.officialVersion);
      const full2601 = await readMonthProjection(
        env2601.hospital,
        { month: '2026-08', detail: 'full' },
        nowSep2601
      );
      expect(full2601.readIncomplete).toBe(false);
      expect(full2601.official?.version).toBe(approved2601.officialVersion);
      const ind2601 = await readIndicatorSummary(
        env2601.hospital,
        { throughMonth: '2026-08' },
        nowSep2601
      );
      expect(ind2601.months['2026-08']).toMatchObject({
        state: 'ready',
        quality: 'Oficial',
        through: '2026-08-31',
      });
    });
  });
});
