import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import {
  approveMonthV3InTx,
  buildTestV2OfficialReport,
  createControllableHospital,
  dayRevisionPath,
  extractApprovalDays,
  markDatesDirty,
  observationPath,
  patchDailyRecord,
  patchMonthDay,
  putCompleteCapture,
  putDailyRecord,
  putRawDailyExclusion,
  readControlMonth,
  readFullMonth,
  saveTestExclusion,
  seedDay,
  seedFullMonth,
  seedSingleBedDay,
  setSingleDischarge,
  tamperDayRevisionPayload,
} from '@/tests/support/cudyrMonthStoreHospital';

const require = createRequire(import.meta.url);
const { readMonthProjection } = require('../../../functions/lib/cudyr/cudyrMonthStore.js');
const {
  readIndicatorSummary,
  readRecoveryPlan,
} = require('../../../functions/lib/cudyr/cudyrMonthQueries.js');
const {
  acquireColdMaterializationSlot,
  createDayEvidenceCache,
  collectDayEvidenceRefs,
  hasMismatchedDayEvidenceDocs,
} = require('../../../functions/lib/cudyr/cudyrDayEvidenceCache.js');
const {
  verifyCaptureObservationsForDate,
} = require('../../../functions/lib/cudyr/cudyrEvidenceValidators.js');

describe('cudyrMonthStore concurrency guards, payload alignment, fail-closed integrity & indicator completeness', () => {
  it('prevents stale first materialization from overwriting an exclusion committed mid-prepare (P1-1)', async () => {
    const env = createControllableHospital();
    const date = '2026-08-01';
    const now = new Date('2026-08-03T18:00:00.000Z');
    seedDay(env, date, 'ep-race-1');

    // Pause Reader A right before its publish transaction; insert exclusion + let Reader B materialize first.
    env.setBeforeNextTx(async () => {
      putRawDailyExclusion(env, 'excl-race-1', {
        month: '2026-08',
        date,
        clinicalEpisodeId: 'ep-race-1',
        operationId: '00000000-0000-4000-8000-000000000001',
      });
      await markDatesDirty(env, [date], {
        kind: 'daily-exclusion',
        operationId: 'op-1',
        onlyMutable: false,
      });
      const bResult = await readControlMonth(env.hospital, '2026-08', now);
      expect(bResult.days[date].eligible).toBe(0);
      expect(bResult.days[date].revision).toBe(1);
    });

    // Reader A MUST detect conflict, retry from fresh state, and converge on 0 eligible (revision 1), NEVER 1 eligible!
    const aResult = await readControlMonth(env.hospital, '2026-08', now);
    expect(aResult.days[date].eligible).toBe(0);
    expect(aResult.days[date].revision).toBe(1);

    const freshRead = await readControlMonth(env.hospital, '2026-08', now);
    expect(freshRead.days[date].eligible).toBe(0);
    expect(freshRead.days[date].revision).toBe(1);
  });

  it('prevents stale frozen D1 rows from being returned under a newer D1 revision/fingerprint when B modifies D1 mid-request (P1-2)', async () => {
    const env = createControllableHospital();
    seedDay(env, '2026-08-01', 'ep-skew-1');
    const initial = await readControlMonth(
      env.hospital,
      '2026-08',
      new Date('2026-08-02T19:00:00.000Z')
    );
    expect(initial.days['2026-08-01'].eligible).toBe(1);

    // Open day 2 while D1 is frozen; mid-prepare of D2, exclude D1 and materialize D1 first.
    const nowDay4 = new Date('2026-08-04T19:00:00.000Z');
    seedDay(env, '2026-08-02', 'ep-skew-2');
    env.setBeforeNextTx(async () => {
      putRawDailyExclusion(env, 'excl-d1', {
        month: '2026-08',
        date: '2026-08-01',
        clinicalEpisodeId: 'ep-skew-1',
        operationId: '00000000-0000-4000-8000-000000000002',
        note: 'Exclusión concurrente D1',
        updatedAt: '2026-08-04T19:00:00.000Z',
      });
      await markDatesDirty(env, ['2026-08-01'], {
        kind: 'daily-exclusion',
        operationId: 'op-d1',
        onlyMutable: false,
      });
      await readControlMonth(env.hospital, '2026-08', nowDay4);
    });

    const aRes = await readControlMonth(env.hospital, '2026-08', nowDay4);
    const d1Payload = aRes.changedDays.find((d: { date: string }) => d.date === '2026-08-01');
    expect(d1Payload).toBeDefined();
    expect(d1Payload.revision).toBe(aRes.days['2026-08-01'].revision);
    expect(d1Payload.fingerprint).toBe(aRes.days['2026-08-01'].fingerprint);
    expect(d1Payload.rows[0].eligibility).toBe('no_elegible');
  });

  it('fails closed on missing conforme revision docs, recreates missing mutable revision docs, and surfaces missing audit evidence (P2-3, P2-8)', async () => {
    const env = createControllableHospital();
    const now = new Date('2026-08-04T19:00:00.000Z');
    seedDay(env, '2026-08-01', 'ep-int-1');
    seedSingleBedDay(env, '2026-08-02', 'ep-int-2', {
      patientName: 'Paciente Mutable',
      rut: '22.222.222-2',
    });

    const first = await readControlMonth(env.hospital, '2026-08', now);
    expect(first.days['2026-08-01'].state).toBe('conforme');
    expect(first.days['2026-08-02'].state).toBe('pending');

    // Delete mutable day 2's revision doc -> MUST rebuild and write r2 even with same fingerprint.
    env.del(dayRevisionPath('2026-08', '2026-08-02', 1));
    const repaired = await readControlMonth(env.hospital, '2026-08', now);
    expect(repaired.days['2026-08-02'].revision).toBe(2);
    expect(env.docs.has(dayRevisionPath('2026-08', '2026-08-02', 2))).toBe(true);

    // Delete an observation referenced by full audit -> detail: 'full' MUST mark readIncomplete: true!
    env.del(observationPath('obs-2026-08-01'));
    const fullWithMissing = await readFullMonth(env.hospital, '2026-08', now);
    expect(fullWithMissing.readIncomplete).toBe(true);
    expect(fullWithMissing.monthIssues.some((msg: string) => msg.includes('Evidencia'))).toBe(true);

    // Delete conforme day 1's immutable revision doc -> MUST fail closed with data-loss!
    env.del(dayRevisionPath('2026-08', '2026-08-01', 1));
    await expect(readControlMonth(env.hospital, '2026-08', now)).rejects.toMatchObject({
      code: 'data-loss',
    });
  });

  it('refuses unchanged shortcut on truncated knownDays and updates mutable recordVersion without minting a duplicate revision (P1-9, P2-7)', async () => {
    const env = createControllableHospital();
    const now = new Date('2026-08-02T19:00:00.000Z');
    seedSingleBedDay(
      env,
      '2026-08-01',
      'ep-ver-1',
      { patientName: 'Paciente Mutable', rut: '33.333.333-3' },
      { lastUpdated: '2026-08-01T10:00:00.000Z' }
    );
    seedDay(env, '2026-08-02', 'ep-ver-2');

    const first = await readControlMonth(env.hospital, '2026-08', now);

    // Truncated knownDays (missing day 2) with matching knownRevision MUST NOT return unchanged!
    const partialReply = await readMonthProjection(
      env.hospital,
      {
        month: '2026-08',
        detail: 'control',
        knownRevision: first.revision,
        knownDays: { '2026-08-01': first.days['2026-08-01'].revision },
      },
      now
    );
    expect(partialReply.state).toBe('ready');
    expect(partialReply.changedDays.map((d: { date: string }) => d.date)).toEqual(['2026-08-02']);

    // Mutate only lastUpdated on mutable day 1 -> updates recordVersion cleanly without minting r2!
    patchDailyRecord(env, '2026-08-01', { lastUpdated: '2026-08-05T14:00:00.000Z' });
    const afterStamp = await readControlMonth(env.hospital, '2026-08', now);
    expect(afterStamp.days['2026-08-01'].revision).toBe(1);
    expect(afterStamp.days['2026-08-01'].recordVersion).toContain('2026-08-05T14:00:00.000Z');
  });

  it('marks incomplete prior months as missing in indicator-summary instead of accepting partial ready subtotals (P1-11)', async () => {
    const env = createControllableHospital();
    seedDay(env, '2026-08-01', 'ep-ind-1');
    await readControlMonth(env.hospital, '2026-08', new Date('2026-08-16T18:00:00.000Z'));

    const summary = await readIndicatorSummary(
      env.hospital,
      { throughMonth: '2026-09' },
      new Date('2026-10-05T18:00:00.000Z')
    );
    expect(summary.months['2026-08'].state).toBe('missing');
  });

  it('bumps monthGuard when writing an exclusion for an unmaterialized date inside an existing month index (P1-A)', async () => {
    const env = createControllableHospital();
    seedDay(env, '2026-08-01', 'ep-a-1');
    const day1Only = await readControlMonth(
      env.hospital,
      '2026-08',
      new Date('2026-08-01T18:00:00.000Z')
    );
    expect(Object.keys(day1Only.days)).toEqual(['2026-08-01']);

    seedDay(env, '2026-08-02', 'ep-a-2');
    env.setBeforeNextTx(async () => {
      await saveTestExclusion(env, {
        date: '2026-08-02',
        clinicalEpisodeId: 'ep-a-2',
        operationId: '00000000-0000-4000-8000-000000000a02',
        reason: 'under_eight_hours',
        note: 'Exclusión concurrente día no materializado',
      });
    });

    const res = await readControlMonth(
      env.hospital,
      '2026-08',
      new Date('2026-08-04T19:00:00.000Z')
    );
    expect(res.days['2026-08-02'].eligible).toBe(0);
    expect(res.days['2026-08-02'].state).toBe('conforme');
  });

  it('tracks D+1 neighbor discharge changes (sequential, concurrent, and across month boundary) (P1-B1, B2, B3)', async () => {
    const env = createControllableHospital();
    const nowDay2 = new Date('2026-08-02T19:00:00.000Z');
    seedSingleBedDay(env, '2026-08-01', 'ep-b-1', {
      patientName: 'Paciente Vecino',
      admissionDate: '2026-07-30',
    });
    putDailyRecord(env, '2026-08-02', { lastUpdated: '2026-08-02T10:00:00.000Z' });

    const initial = await readControlMonth(env.hospital, '2026-08', nowDay2);
    expect(initial.days['2026-08-01'].eligible).toBe(1);
    expect(initial.days['2026-08-01'].state).toBe('pending');

    // B1: Add 00:30 discharge exclusively to D+1 (2026-08-02) -> next read MUST recalculate D!
    setSingleDischarge(
      env,
      '2026-08-02',
      'ep-b-1',
      '2026-08-02',
      '00:30',
      { id: 'dis-b1', patientName: 'Paciente Vecino' },
      '2026-08-02T20:00:00.000Z'
    );
    const afterB1 = await readControlMonth(env.hospital, '2026-08', nowDay2);
    expect(afterB1.days['2026-08-01'].eligible).toBe(0);
    expect(afterB1.days['2026-08-01'].state).toBe('conforme');

    // B2: Concurrent 00:30 discharge added to open D+1 mid-prepare of D (2026-08-10)!
    seedSingleBedDay(env, '2026-08-10', 'ep-b-2', {
      patientName: 'Paciente B2',
      rut: '22.222.222-2',
      admissionDate: '2026-08-08',
    });
    putDailyRecord(env, '2026-08-11', { lastUpdated: '2026-08-11T10:00:00.000Z' });
    putCompleteCapture(env, 'cap-b2', {
      censusDate: '2026-08-11',
      clinicalEpisodeId: 'ep-b-2',
      observedAt: '2026-08-11T19:00:00.000Z',
      receivedBy: 'nurse@example.com',
      captureId: 'cap-b2-group-0001',
    });
    env.setBeforeNextTx(async () => {
      setSingleDischarge(
        env,
        '2026-08-11',
        'ep-b-2',
        '2026-08-11',
        '00:30',
        { id: 'dis-b2', patientName: 'Paciente B2', rut: '22.222.222-2' },
        '2026-08-11T19:05:00.000Z'
      );
    });
    const afterB2 = await readControlMonth(
      env.hospital,
      '2026-08',
      new Date('2026-08-11T19:10:00.000Z')
    );
    expect(afterB2.days['2026-08-10'].eligible).toBe(0);
    expect(afterB2.days['2026-08-10'].state).toBe('conforme');

    // B3: Month boundary 00:30 discharge on 2026-09-01 reconciles 2026-08-31!
    seedSingleBedDay(env, '2026-08-31', 'ep-b-3', {
      patientName: 'Paciente Frontera',
      rut: '33.333.333-3',
      admissionDate: '2026-08-29',
    });
    setSingleDischarge(
      env,
      '2026-09-01',
      'ep-b-3',
      '2026-09-01',
      '00:30',
      { id: 'dis-b3', patientName: 'Paciente Frontera', rut: '33.333.333-3' },
      '2026-09-01T19:00:00.000Z'
    );
    const afterB3 = await readControlMonth(
      env.hospital,
      '2026-08',
      new Date('2026-09-02T19:00:00.000Z')
    );
    expect(afterB3.days['2026-08-31'].eligible).toBe(0);
    expect(afterB3.days['2026-08-31'].state).toBe('conforme');
  });

  it('hardens approval against mutable census changes, tampered/missing day revisions, and active v2 official coexistence (P1-C, P1-D, P1-J, P2-D)', async () => {
    const env = createControllableHospital();
    const now = new Date('2026-10-05T19:00:00.000Z');
    seedFullMonth(env, '2026-09', 'ep-app-1');
    const base = await readControlMonth(env.hospital, '2026-09', now);
    const days = extractApprovalDays(base);

    // P1-C: Mark day 30 mutable (`state: 'pending'`, `approvable: true`) and mutate its dailyRecord -> approval MUST abort!
    patchMonthDay(env, '2026-09', '2026-09-30', { state: 'pending', reason: 'census_missing' });
    patchDailyRecord(env, '2026-09-30', { lastUpdated: '2026-10-05T20:00:00.000Z' });
    await expect(
      approveMonthV3InTx(env, {
        month: '2026-09',
        days,
        expectedMonthRevision: base.revision,
        reason: 'Cierre oficial prueba con censo cambiado.',
        operationId: 'op-p1c-000000000001',
        auditId: 'a'.repeat(64),
        requestHash: 'b'.repeat(64),
        now: '2026-10-05T20:05:00.000Z',
      })
    ).rejects.toMatchObject({ code: 'aborted' });

    // Restore day 30 as conforme; tamper inner gzip payload of day 1 while keeping its metadata fingerprint (P2-D + P1-D)!
    patchMonthDay(env, '2026-09', '2026-09-30', day => {
      day.state = 'conforme';
      delete day.reason;
    });
    const rev1Path = dayRevisionPath('2026-09', '2026-09-01', 1);
    const origRev1 = env.docs.get(rev1Path)!.data;
    tamperDayRevisionPayload(env, '2026-09', '2026-09-01', 1, {
      rows: [],
      coverage: { date: '2026-09-01', state: 'disponible', lastSyncedAt: '', runId: '' },
      archive: { date: '2026-09-01', state: 'complete', reason: 'OK' },
      exclusions: [],
      issues: [],
      evidence: {},
      context: { neonatalContexts: {} },
    });
    await expect(readControlMonth(env.hospital, '2026-09', now)).rejects.toMatchObject({
      code: 'data-loss',
    });
    await expect(
      approveMonthV3InTx(env, {
        month: '2026-09',
        days,
        expectedMonthRevision: base.revision,
        reason: 'Cierre oficial prueba con payload alterado.',
        operationId: 'op-p2d-000000000001',
        auditId: 'c'.repeat(64),
        requestHash: 'd'.repeat(64),
        now: '2026-10-05T20:05:00.000Z',
      })
    ).rejects.toMatchObject({ code: 'data-loss' });

    // Restore valid rev1; simulate a valid Policy v2 official report existing concurrently (P1-J)!
    env.put(rev1Path, origRev1);
    await buildTestV2OfficialReport(env, '2026-09', {
      episodes: [],
      versionOverride: 'e'.repeat(64),
      savedAt: '2026-10-05T19:30:00.000Z',
      tamperedPayload: { rows: [], coverage: [] },
    });
    await expect(
      approveMonthV3InTx(env, {
        month: '2026-09',
        days,
        expectedMonthRevision: base.revision,
        reason: 'Cierre v3 no debe desplazar a un oficial v2 vigente.',
        operationId: 'op-p1j-000000000001',
        auditId: 'f'.repeat(64),
        requestHash: '1'.repeat(64),
        now: '2026-10-05T20:05:00.000Z',
      })
    ).rejects.toMatchObject({ code: 'failed-precondition' });
  });

  it('plans recovery only for non-conforme days needing Eloísa', async () => {
    const env = createControllableHospital();
    const now = new Date('2026-08-04T19:00:00.000Z');
    seedDay(env, '2026-08-01', 'ep-plan-1');
    seedSingleBedDay(env, '2026-08-02', 'ep-plan-2', {
      patientName: 'Paciente Pendiente',
      rut: '44.444.444-4',
    });

    await readControlMonth(env.hospital, '2026-08', now);
    const plan = await readRecoveryPlan(env.hospital, { dates: ['2026-08-01', '2026-08-02'] }, now);
    expect(plan.days['2026-08-01'].state).toBe('conforme');
    expect(plan.days['2026-08-01'].needsEloisa).toBe(false);
    expect(plan.days['2026-08-02'].state).toBe('pending');
    expect(plan.days['2026-08-02'].needsEloisa).toBe(true);
  });

  it('produces byte-for-byte identical evidence refs and capture checks with createDayEvidenceCache', () => {
    const observations = [
      {
        id: 'obs-1',
        censusDate: '2026-08-01',
        lastVerifiedAt: '2026-08-02T00:00:00Z',
        lastVerifiedRunId: 'r1',
        evaluation: { clinicalEpisodeId: 'ep-1', category: 'C2' },
        captureContexts: [],
      },
      {
        id: 'obs-next-rut',
        censusDate: '2026-08-02',
        lastVerifiedAt: '2026-08-02T12:00:00Z',
        lastVerifiedRunId: 'r2',
        evaluation: { clinicalEpisodeId: 'ep-other', category: 'C3' },
        captureContexts: [{ rut: '11.111.111-1', section: 'beds' }],
      },
      {
        id: 'obs-move',
        censusDate: '2026-08-05',
        lastVerifiedAt: '2026-08-05T12:00:00Z',
        lastVerifiedRunId: 'r3',
        evaluation: { clinicalEpisodeId: 'ep-1', category: 'C2' },
        captureContexts: [{ clinicalEpisodeId: 'ep-1', section: 'discharges' }],
      },
      {
        id: 'obs-synth',
        _fromDailyRecord: true,
        censusDate: '2026-08-01',
        evaluation: { clinicalEpisodeId: 'ep-1', category: 'C2' },
      },
    ];
    const extraObs = {
      id: 'obs-extra',
      censusDate: '2026-07-31',
      lastVerifiedAt: '2026-08-01T00:00:00Z',
      lastVerifiedRunId: 'r0',
      evaluation: { clinicalEpisodeId: 'ep-1', category: 'C1' },
      captureContexts: [],
    };
    const allCaptureObsById = new Map<string, Record<string, unknown>>([
      ['obs-1', observations[0]],
      ['obs-extra', extraObs],
    ]);
    const captures = [
      {
        id: 'cap-1',
        censusDate: '2026-08-01',
        observationIds: ['obs-1'],
        capture: {
          clinicalEpisodeId: 'ep-1',
          status: 'observed',
          totalParts: 1,
          totalEvaluations: 1,
        },
      },
      {
        id: 'cap-ep-later',
        censusDate: '2026-08-03',
        observationIds: ['obs-extra'],
        capture: {
          clinicalEpisodeId: 'ep-1',
          status: 'observed',
          totalParts: 1,
          totalEvaluations: 1,
        },
      },
    ];
    const supplements = [
      {
        id: 'supp-1',
        month: '2026-08',
        contentId: 'c1',
        report: { month: '2026-08', patients: [] },
      },
    ];
    const corrections = [
      {
        clinicalEpisodeId: 'ep-1',
        revision: 1,
        operationId: 'op-1',
        actualDischarge: '2026-08-05',
      },
    ];
    const dischargeAudit = [{ id: 'aud-1', clinicalEpisodeId: 'ep-1', revision: 1 }];
    const dayRows = [
      {
        date: '2026-08-01',
        clinicalEpisodeId: 'ep-1',
        rut: '11.111.111-1',
        evaluation: { observationId: 'obs-1' },
        monthlyEvidence: { reportId: 'supp-1' },
      },
    ];
    const dayCoverage = { date: '2026-08-01', state: 'disponible' };
    const reviews = [{ revision: 2, entries: [], reconstructedDays: [] }];
    const shared = {
      observations,
      allCaptureObsById,
      captures,
      corrections,
      dischargeAudit,
      supplements,
    };

    const cache = createDayEvidenceCache(shared);
    const refArgs = { date: '2026-08-01', dayRows, dayCoverage, reviews, ...shared };
    expect(collectDayEvidenceRefs({ ...refArgs, evidenceCache: cache })).toEqual(
      collectDayEvidenceRefs(refArgs)
    );

    const verifyArgs = {
      date: '2026-08-01',
      dayEpSet: new Set(['ep-1']),
      captures,
      obsById: allCaptureObsById,
    };
    expect(verifyCaptureObservationsForDate({ ...verifyArgs, evidenceCache: cache })).toBe(
      verifyCaptureObservationsForDate(verifyArgs)
    );
    expect(
      hasMismatchedDayEvidenceDocs({
        date: '2026-08-01',
        dayRows,
        observations,
        allCaptureObsById,
        captures,
        evidenceCache: cache,
      })
    ).toBe(false);
  });

  it('coalesces concurrent cold materialization slots and always releases on failure', async () => {
    const key = 'hospitals/hanga_roa:2026-12-slot-test';
    const owner = await acquireColdMaterializationSlot(key, false);
    expect(owner.waited).toBe(false);
    expect(typeof owner.release).toBe('function');

    let waiterResolved = false;
    const waiterPromise = acquireColdMaterializationSlot(key, false).then((slot: unknown) => {
      waiterResolved = true;
      return slot;
    });
    await Promise.resolve();
    expect(waiterResolved).toBe(false);

    owner.release();
    const waiterSlot = await waiterPromise;
    expect(waiterSlot).toEqual({ waited: true, release: null });

    const nextOwner = await acquireColdMaterializationSlot(key, false);
    expect(nextOwner.waited).toBe(false);
    nextOwner.release();
  });
});
