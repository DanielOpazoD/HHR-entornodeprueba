import { describe, expect, it } from 'vitest';
import { BEDS } from '@/constants/beds';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { resolveAddDischargeMovement } from '@/features/census/controllers/patientMovementCreationController';
import { resolveUndoPatientMovement } from '@/features/census/controllers/patientMovementUndoController';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { applyCrossDayDiff } from '@/features/rayen-import/domain/applyCrossDayDiff';
import { applyEgresoReport } from '@/features/rayen-import/domain/applyEgresoReport';
import { attachAssociatedClinicalCribDischarges } from '@/features/rayen-import/domain/associatedClinicalCribDischarge';
import { resolveMaternalDischargeCribReviews } from '@/features/rayen-import/domain/maternalDischargeCribReview';
import { planPreviousDayEdits } from '@/features/rayen-import/domain/planPreviousDayEdits';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import { reviewApplies } from '@/features/rayen-import/domain/reviewReceipt';
import { resolveCensusEmailPreflight } from '@/shared/census/censusEmailPreflightPolicy';
import {
  isMaternalAwaitingJointDischargeActive,
  isNeonatalHospitalizationReminderActive,
  MATERNAL_AWAITING_JOINT_DISCHARGE_EVIDENCE,
} from '@/shared/census/neonatalHospitalizationPolicy';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { Specialty } from '@/types/domain/patientClassification';
import {
  dischargeRow,
  encounter,
  newborn,
  recordWith,
  REFERENCE,
  seed,
  snapshotOf,
} from './clinicalCribDischargePromotion.fixtures';

describe('maternal discharge with active RN, P0 guards, RN epicrisis & preflight (PR 3)', () => {
  it('supports hospitalize-rn atomically with Cama MQ, CUDYR sourceService, safe undo without RN duplication, and rollback if target bed is occupied', () => {
    const mother = encounter();
    const child = {
      ...newborn(),
      service: 'Área médica indiferenciada',
      room: 'Cunas RN',
      bed: 'CH5C1',
    };
    const current = recordWith(mother, child);
    current.beds.H5C1.clinicalCrib!.handoffNote = 'Ictericia en fototerapia';

    const diff = reconcileCensus(current, snapshotOf([mother, child]), { reference: REFERENCE });
    const enriched = applyEgresoReport(diff, [dischargeRow(mother)], current);
    expect(enriched.discharges).toEqual([]);
    expect(enriched.maternalDischargeReviews).toHaveLength(1);
    const [review] = enriched.maternalDischargeReviews!;

    // Hospitalize RN into NEO1 while mother vacates H5C1.
    const resolved = resolveMaternalDischargeCribReviews(
      current,
      enriched,
      [
        {
          reviewId: review.reviewId,
          action: 'hospitalize-rn',
          targetBedId: 'NEO1',
          effectiveAt: '2026-07-08T11:30:00-06:00',
        },
      ],
      '2026-07-08T12:00:00-06:00',
      'Dr. Turno',
      'uid_doc'
    );

    const applied = applyCensusImportDiff(current, resolved, {
      idFactory: () => 'disc-mother-1',
      now: REFERENCE,
      syncRunId: 'maternal-hosp-rn',
    });

    expect(applied.skipped).toEqual([]);
    expect(applied.record.beds.H5C1).toEqual(createEmptyPatient('H5C1'));
    expect(applied.record.beds.NEO1).toMatchObject({
      clinicalEpisodeId: 'NEWBORN',
      bedId: 'NEO1',
      bedMode: 'Cama',
      handoffNote: 'Ictericia en fototerapia',
      neonatalPlacementDecision: expect.objectContaining({
        kind: 'independent',
        bedId: 'NEO1',
        effectiveAt: '2026-07-08T11:30:00-06:00',
        sourceService: 'Área médica indiferenciada',
      }),
    });
    expect(isNeonatalHospitalizationReminderActive('NEO1', applied.record.beds.NEO1)).toBe(true);
    expect(
      reviewApplies(applied.record.beds.NEO1, applied.record.beds.NEO1.bedReview!, '2026-07-08')
    ).toBe(true);

    // Undoing mother's discharge on now-empty H5C1 must NOT duplicate the active RN!
    const motherDischarge = applied.record.discharges[0]!;
    expect(motherDischarge.originalData?.clinicalCrib).toBeUndefined();
    const undo = resolveUndoPatientMovement({
      bedData: createEmptyPatient('H5C1'),
      bedId: 'H5C1',
      isNested: false,
      originalData: motherDischarge.originalData,
      createEmptyPatient,
    });
    expect(undo.ok).toBe(true);
    if (undo.ok) {
      expect(undo.value.updatedBed.clinicalEpisodeId).toBe('MOTHER');
      expect(undo.value.updatedBed.clinicalCrib).toBeUndefined();
    }

    // Atomicity: if NEO1 became occupied before apply, BOTH maternal discharge and RN placement skip.
    const racedRecord: DailyRecord = {
      ...current,
      beds: {
        ...current.beds,
        NEO1: DataFactory.createMockPatient('NEO1', {
          patientName: 'Otro Paciente',
          clinicalEpisodeId: 'OTHER-RN',
        }),
      },
    };
    const raced = applyCensusImportDiff(racedRecord, resolved, {
      idFactory: () => 'disc-raced',
      now: REFERENCE,
      syncRunId: 'maternal-hosp-raced',
    });
    expect(raced.skipped).toEqual([expect.objectContaining({ kind: 'discharge', bedId: 'H5C1' })]);
    expect(raced.record.discharges).toEqual([]);
    expect(raced.record.beds.H5C1.clinicalEpisodeId).toBe('MOTHER');
    expect(raced.record.beds.H5C1.clinicalCrib?.clinicalEpisodeId).toBe('NEWBORN');
    expect(raced.record.beds.NEO1.clinicalEpisodeId).toBe('OTHER-RN');
  });

  it('supports await-joint-discharge: retains mother + RN, marks discrepancy, avoids re-prompting same day, and surfaces in preflight', () => {
    const mother = encounter();
    const child = newborn();
    const current = recordWith(mother, child);
    current.beds.H5C1.specialty = Specialty.GINECOBSTETRICIA;

    const diff = reconcileCensus(current, snapshotOf([mother, child]), { reference: REFERENCE });
    const enriched = applyEgresoReport(diff, [dischargeRow(mother)], current);
    const [review] = enriched.maternalDischargeReviews!;

    const resolved = resolveMaternalDischargeCribReviews(
      current,
      enriched,
      [{ reviewId: review.reviewId, action: 'await-joint-discharge' }],
      '2026-07-08T12:00:00-06:00',
      'Dr. Turno',
      'uid_doc'
    );
    const applied = applyCensusImportDiff(current, resolved, {
      idFactory: () => 'id-1',
      now: REFERENCE,
      syncRunId: 'await-joint',
    });

    expect(applied.record.discharges).toEqual([]);
    expect(applied.record.beds.H5C1.clinicalEpisodeId).toBe('MOTHER');
    expect(applied.record.beds.H5C1.clinicalCrib?.clinicalEpisodeId).toBe('NEWBORN');
    expect(applied.record.beds.H5C1.dischargeReview?.evidence).toBe(
      MATERNAL_AWAITING_JOINT_DISCHARGE_EVIDENCE
    );
    expect(isMaternalAwaitingJointDischargeActive(applied.record.beds.H5C1)).toBe(true);

    // Re-syncing the same day does not nag again while both wait together.
    const nextDiff = reconcileCensus(applied.record, snapshotOf([mother, child]), {
      reference: REFERENCE,
    });
    const nextEnriched = applyEgresoReport(nextDiff, [dischargeRow(mother)], applied.record);
    expect(nextEnriched.maternalDischargeReviews ?? []).toEqual([]);
    expect(nextEnriched.discharges).toEqual([]);

    // Preflight surfaces the awaiting-joint discrepancy with pending RN status.
    const preflight = resolveCensusEmailPreflight(applied.record, '2026-07-08');
    expect(preflight.completedEloisaDischarges).toEqual([
      expect.objectContaining({
        bedId: 'H5C1',
        patientName: 'Ana Perez',
        clinicalCribName: 'Rn De Ana Perez',
        clinicalCribPendingEpicrisis: true,
        awaitingJointRnDischarge: true,
      }),
    ]);

    // When the newborn's own discharge arrives later, both exit cleanly.
    const bothOut = applyEgresoReport(
      nextDiff,
      [dischargeRow(mother), dischargeRow(child)],
      applied.record
    );
    expect(bothOut.maternalDischargeReviews ?? []).toEqual([]);
    expect(bothOut.discharges).toHaveLength(1);
    expect(bothOut.reportEgresos).toEqual([
      expect.objectContaining({ encounterId: 'NEWBORN', fromClinicalCrib: true }),
    ]);
  });

  it('supports both-discharged and defer actions cleanly', () => {
    const mother = encounter();
    const child = newborn();
    const current = recordWith(mother, child);
    const diff = reconcileCensus(current, snapshotOf([mother, child]), { reference: REFERENCE });
    const enriched = applyEgresoReport(diff, [dischargeRow(mother)], current);
    const [review] = enriched.maternalDischargeReviews!;

    // 1) defer keeps mother + RN intact without discharging either.
    const deferred = resolveMaternalDischargeCribReviews(
      current,
      enriched,
      [{ reviewId: review.reviewId, action: 'defer' }],
      '2026-07-08T12:00:00-06:00',
      'Dr. Turno'
    );
    const afterDefer = applyCensusImportDiff(current, deferred, {
      idFactory: () => 'id-defer',
      now: REFERENCE,
      syncRunId: 'defer-run',
    });
    expect(afterDefer.record.discharges).toEqual([]);
    expect(afterDefer.record.beds.H5C1.clinicalEpisodeId).toBe('MOTHER');
    expect(afterDefer.record.beds.H5C1.clinicalCrib?.clinicalEpisodeId).toBe('NEWBORN');

    // 2) both-discharged records mother + individual nested RN movement cleanly.
    const both = resolveMaternalDischargeCribReviews(
      current,
      enriched,
      [{ reviewId: review.reviewId, action: 'both-discharged' }],
      '2026-07-08T12:00:00-06:00',
      'Dr. Turno'
    );
    let seq = 0;
    const afterBoth = applyCensusImportDiff(current, both, {
      idFactory: () => `id-both-${++seq}`,
      now: REFERENCE,
      syncRunId: 'both-run',
    });
    expect(afterBoth.record.beds.H5C1).toEqual(createEmptyPatient('H5C1'));
    expect(afterBoth.record.discharges).toEqual([
      expect.objectContaining({ clinicalEpisodeId: 'MOTHER', isNested: false }),
      expect.objectContaining({ clinicalEpisodeId: 'NEWBORN', isNested: true }),
    ]);
    expect(afterBoth.record.discharges[0]?.originalData?.clinicalCrib).toBeUndefined();
  });

  it('P0 #1: never infers joint discharge for a manual local ep_ crib absent from a complete snapshot, sending it to explicit maternal review instead', () => {
    const mother = encounter();
    const current: DailyRecord = {
      date: '2026-07-08',
      beds: {
        H5C1: {
          ...seed(mother),
          clinicalCrib: DataFactory.createMockPatient('H5C1', {
            patientName: 'RN Manual Local',
            rut: '',
            clinicalEpisodeId: 'ep_manual_local_1',
            bedMode: 'Cuna',
          }),
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: '',
      activeExtraBeds: [],
    };
    const completeEmptySnapshot = { ...snapshotOf([]), isComplete: true };
    const diff = reconcileCensus(current, completeEmptySnapshot, { reference: REFERENCE });

    // Direct call to attachAssociatedClinicalCribDischarges must NOT infer departure on ep_ crib.
    const directAttached = attachAssociatedClinicalCribDischarges(
      diff,
      [
        {
          bedId: 'H5C1',
          rut: seed(mother).rut,
          patientName: seed(mother).patientName,
          kind: 'alta',
          status: 'Vivo',
          reason: 'administrative-discharge',
          encounterId: 'MOTHER',
        },
      ],
      current
    );
    expect(directAttached[0]?.associatedClinicalCrib).toBeUndefined();

    // Full egreso report must hold maternal discharge for explicit review (flagging local-only crib).
    const enriched = applyEgresoReport(diff, [dischargeRow(mother)], current);
    expect(enriched.discharges).toEqual([]);
    expect(enriched.maternalDischargeReviews).toEqual([
      expect.objectContaining({
        motherBedId: 'H5C1',
        newbornEpisodeId: 'ep_manual_local_1',
        isLocalOnlyCrib: true,
      }),
    ]);
  });

  it('P0 #3: records newborn discharge on manual target both even when cribStatus is omitted for Vivo, rejects omitted cribStatus for Fallecido, and strips active crib from mother-only snapshot', () => {
    const record = DataFactory.createMockDailyRecord('2026-07-08', {
      beds: {
        H5C1: DataFactory.createMockPatient('H5C1', {
          patientName: 'Madre Manual',
          rut: '11.111.111-1',
          clinicalEpisodeId: 'ep_m_1',
          clinicalCrib: DataFactory.createMockPatient('H5C1', {
            patientName: 'RN Manual',
            rut: '',
            clinicalEpisodeId: 'ep_rn_1',
            bedMode: 'Cuna',
          }),
        }),
      },
    });

    // 1) target: 'both' + status: 'Vivo' + missing cribStatus -> still records nested RN as Vivo!
    let seq = 0;
    const bothResult = resolveAddDischargeMovement({
      record,
      bedId: 'H5C1',
      bedsCatalog: BEDS,
      createEmptyPatient,
      createId: () => `m-${++seq}`,
      payload: { status: 'Vivo', time: '14:00', dischargeTarget: 'both' },
    });
    expect(bothResult.ok).toBe(true);
    if (bothResult.ok) {
      expect(bothResult.value.updatedRecord.discharges).toEqual([
        expect.objectContaining({ clinicalEpisodeId: 'ep_m_1', isNested: false, status: 'Vivo' }),
        expect.objectContaining({ clinicalEpisodeId: 'ep_rn_1', isNested: true, status: 'Vivo' }),
      ]);
    }

    // 2) target: 'both' + status: 'Fallecido' + missing cribStatus -> explicit error, never drops RN.
    const deceasedResult = resolveAddDischargeMovement({
      record,
      bedId: 'H5C1',
      bedsCatalog: BEDS,
      createEmptyPatient,
      payload: { status: 'Fallecido', time: '14:00', dischargeTarget: 'both' },
    });
    expect(deceasedResult.ok).toBe(false);
    if (!deceasedResult.ok) {
      expect(deceasedResult.error.code).toBe('CRIB_STATUS_REQUIRED');
    }

    // 3) target: 'mother' -> active RN stays in bed, mother's originalData strips clinicalCrib.
    const motherOnly = resolveAddDischargeMovement({
      record,
      bedId: 'H5C1',
      bedsCatalog: BEDS,
      createEmptyPatient,
      payload: { status: 'Vivo', time: '14:00', dischargeTarget: 'mother' },
    });
    expect(motherOnly.ok).toBe(true);
    if (motherOnly.ok) {
      expect(motherOnly.value.updatedRecord.discharges).toHaveLength(1);
      expect(
        motherOnly.value.updatedRecord.discharges[0]?.originalData?.clinicalCrib
      ).toBeUndefined();
      expect(motherOnly.value.updatedRecord.beds.H5C1.clinicalEpisodeId).toBe('ep_rn_1');
    }
  });

  it('persists verified medical & nursing epicrisis strictly onto nested clinicalCrib by exact episode ID and differentiates preflight states', () => {
    const mother = encounter({
      encounterId: '9001',
      hasMedicalDischarge: true,
      hasNurseDischarge: true,
      dischargeDatetime: '2026-07-08T10:00:00-06:00',
    });
    const childPending = {
      ...newborn(),
      encounterId: '9002',
      hasMedicalDischarge: false,
      hasNurseDischarge: false,
    };
    const current = recordWith(mother, childPending);
    current.beds.H5C1.specialty = Specialty.GINECOBSTETRICIA;

    // Step 1: Only mother has both epicrises -> RN stays without dischargeVerification; preflight warns RN pending.
    const diffMotherOnly = reconcileCensus(current, snapshotOf([mother, childPending]), {
      reference: REFERENCE,
    });
    const afterMotherOnly = applyCensusImportDiff(current, diffMotherOnly, {
      idFactory: () => 'id-1',
      now: REFERENCE,
      syncRunId: 'epicrisis-mother-only',
    }).record;

    expect(afterMotherOnly.beds.H5C1.dischargeVerification).toMatchObject({
      medicalEpicrisis: 'confirmed',
      nursingEpicrisis: 'confirmed',
      encounterId: '9001',
    });
    expect(afterMotherOnly.beds.H5C1.clinicalCrib?.dischargeVerification).toBeUndefined();

    const preflightPending = resolveCensusEmailPreflight(afterMotherOnly, '2026-07-08');
    expect(preflightPending.completedEloisaDischarges).toEqual([
      expect.objectContaining({
        bedId: 'H5C1',
        clinicalCribName: 'Rn De Ana Perez',
        clinicalCribPendingEpicrisis: true,
        clinicalCribBothEpicrisisConfirmed: false,
      }),
    ]);

    // Step 2: Now RN ALSO gets both epicrises -> persisted onto nested clinicalCrib, preflight switches to joint ready!
    const childClosed = {
      ...childPending,
      hasMedicalDischarge: true,
      hasNurseDischarge: true,
      dischargeDatetime: '2026-07-08T11:15:00-06:00',
    };
    const diffBothClosed = reconcileCensus(afterMotherOnly, snapshotOf([mother, childClosed]), {
      reference: REFERENCE,
    });
    const afterBothClosed = applyCensusImportDiff(afterMotherOnly, diffBothClosed, {
      idFactory: () => 'id-2',
      now: REFERENCE,
      syncRunId: 'epicrisis-both-closed',
    }).record;

    expect(afterBothClosed.beds.H5C1.clinicalCrib?.dischargeVerification).toEqual({
      medicalEpicrisis: 'confirmed',
      nursingEpicrisis: 'confirmed',
      encounterId: '9002',
      registeredAt: '2026-07-08T11:15:00-06:00',
    });

    const preflightJoint = resolveCensusEmailPreflight(afterBothClosed, '2026-07-08');
    expect(preflightJoint.completedEloisaDischarges).toEqual([
      expect.objectContaining({
        bedId: 'H5C1',
        clinicalCribName: 'Rn De Ana Perez',
        clinicalCribPendingEpicrisis: false,
        clinicalCribBothEpicrisisConfirmed: true,
      }),
    ]);
  });

  it('plans previousDayEdits for held prior-day maternal discharges, prunes them on defer/await, strips crib on cross-day write, and clears released reviews on follow-up pass', () => {
    const mother = encounter({ admissionDatetime: '2026-07-07T09:00:00-06:00' });
    const child = { ...newborn(), admissionDatetime: '2026-07-07T09:30:00-06:00' };
    const current = recordWith(mother, child);
    const yesterdayMotherRow = {
      ...dischargeRow(mother),
      fechaEgreso: '07-07-2026 18:00',
      correctedDay: '2026-07-07',
      correctedTime: '18:00',
    };

    const diff = reconcileCensus(current, snapshotOf([mother, child]), { reference: REFERENCE });
    const pass1 = applyEgresoReport(diff, [yesterdayMotherRow], current);
    expect(pass1.maternalDischargeReviews).toHaveLength(1);

    // 1) Follow-up pass confirming the newborn releases the maternal review AND empties maternalDischargeReviews.
    const pass2 = applyEgresoReport(pass1, [dischargeRow(child)], current);
    expect(pass2.maternalDischargeReviews).toEqual([]);
    expect(pass2.discharges).toHaveLength(1);

    // 2) planPreviousDayEdits includes held maternal discharges from D-1.
    const edits = planPreviousDayEdits(pass1, '2026-07-08', {
      recordExists: () => true,
      withinEditingWindow: () => true,
      isSigned: () => false,
      alreadyDischarged: () => false,
    });
    expect(edits).toEqual([
      expect.objectContaining({
        day: '2026-07-07',
        reason: 'discharge-day-correction',
        patientNames: ['Ana Perez'],
      }),
    ]);
    const withEdits = { ...pass1, previousDayEdits: edits };
    const [review] = withEdits.maternalDischargeReviews!;

    // 3) Choosing defer prunes the D-1 edit so no unnecessary historical write runs.
    const deferred = resolveMaternalDischargeCribReviews(
      current,
      withEdits,
      [{ reviewId: review.reviewId, action: 'defer' }],
      '2026-07-08T12:00:00-06:00',
      'Dr. Turno'
    );
    expect(deferred.previousDayEdits).toEqual([]);

    // 4) Choosing hospitalize-rn keeps the D-1 edit and cross-day write strips active crib from mother's snapshot.
    const hospitalized = resolveMaternalDischargeCribReviews(
      current,
      withEdits,
      [
        {
          reviewId: review.reviewId,
          action: 'hospitalize-rn',
          targetBedId: 'H5C1',
          effectiveAt: '2026-07-08T11:30:00-06:00',
        },
      ],
      '2026-07-08T12:00:00-06:00',
      'Dr. Turno'
    );
    expect(hospitalized.previousDayEdits).toEqual(edits);
    const yesterdayRecord: DailyRecord = { ...current, date: '2026-07-07' };
    const crossDay = applyCrossDayDiff(
      yesterdayRecord,
      [{ entry: hospitalized.discharges[0]!, patient: current.beds.H5C1 }],
      { idFactory: () => 'xd-1', now: REFERENCE, syncRunId: 'xd-run' }
    );
    expect(crossDay.applied).toBe(1);
    expect(crossDay.record.discharges[0]?.originalData?.clinicalCrib).toBeUndefined();

    // 5) Same-name collision guard: if the held mother was already recorded on D-1 (omitted from
    //    planPreviousDayEdits) while an unrelated same-name patient IS pending on D-1, choosing
    //    defer or await-joint-discharge must NEVER remove the unrelated patient's D-1 edit!
    const diffWithSameNameOther = {
      ...pass1,
      discharges: [
        {
          bedId: 'H4C1',
          rut: '9.999.999-9',
          patientName: 'Ana Perez',
          kind: 'alta' as const,
          status: 'Vivo' as const,
          reason: 'administrative-discharge' as const,
          encounterId: 'OTHER-ANA',
          correctedDay: '2026-07-07',
          correctedTime: '17:00',
        },
      ],
    };
    const sameNameEdits = planPreviousDayEdits(diffWithSameNameOther, '2026-07-08', {
      recordExists: () => true,
      withinEditingWindow: () => true,
      isSigned: () => false,
      alreadyDischarged: (_day, _rut, encounterId) => encounterId === 'MOTHER',
    });
    expect(sameNameEdits).toHaveLength(1);
    expect(sameNameEdits[0]?.patientNames).toEqual(['Ana Perez']);

    const deferredSameName = resolveMaternalDischargeCribReviews(
      current,
      { ...diffWithSameNameOther, previousDayEdits: sameNameEdits },
      [{ reviewId: review.reviewId, action: 'defer' }],
      '2026-07-08T12:00:00-06:00',
      'Dr. Turno'
    );
    expect(deferredSameName.previousDayEdits).toHaveLength(1);
    expect(deferredSameName.previousDayEdits?.[0]?.patientNames).toEqual(['Ana Perez']);
    expect(deferredSameName.previousDayEdits?.[0]?.dischargeSubjects).toEqual([
      expect.objectContaining({ clinicalEpisodeId: 'OTHER-ANA', patientName: 'Ana Perez' }),
    ]);
  });
});
