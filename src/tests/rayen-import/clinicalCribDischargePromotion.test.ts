import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { describe, expect, it } from 'vitest';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { applyEgresoReport } from '@/features/rayen-import/domain/applyEgresoReport';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { findPatientErasures } from '@/services/repositories/dailyRecordErasureGuard';
import {
  attachAssociatedClinicalCribDischarges,
  buildClinicalCribPromotionCandidates,
  recordedMaternalDischarge,
  appendAssociatedClinicalCribDischarge,
} from '@/features/rayen-import/domain/associatedClinicalCribDischarge';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { OccupiedClinicalCrib } from '@/features/rayen-import/domain/egresoReportPolicy';
import {
  REFERENCE,
  apply,
  dischargeRow,
  encounter,
  newborn,
  recordWith,
  seed,
  snapshotOf,
} from './clinicalCribDischargePromotion.fixtures';

describe('clinical crib discharge promotion', () => {
  it('uses one exact recorded maternal alta without accepting another day or ambiguous duplicates', () => {
    const mother = DataFactory.createMockDischarge({ clinicalEpisodeId: '1001', status: 'Vivo' });
    const record = DataFactory.createMockDailyRecord('2026-07-08', { discharges: [mother] });
    const entry = {
      bedId: 'R3',
      rut: mother.rut,
      patientName: mother.patientName,
      kind: 'alta' as const,
      status: 'Vivo' as const,
      reason: 'administrative-discharge' as const,
      encounterId: '1001',
    };
    expect(recordedMaternalDischarge(record, entry)).toBe(mother);
    expect(
      recordedMaternalDischarge(record, { ...entry, correctedDay: '2026-07-09' })
    ).toBeUndefined();
    expect(
      recordedMaternalDischarge(
        { ...record, discharges: [mother, { ...mother, id: 'duplicate' }] },
        entry
      )
    ).toBeUndefined();
  });

  it('retains the recorded maternal clock and removes only the separately filed child from undo', () => {
    const current = recordWith(encounter(), newborn());
    const mother = DataFactory.createMockDischarge({
      id: 'mother',
      clinicalEpisodeId: 'MOTHER',
      time: '00:17',
      movementDate: '2026-07-09',
      originalData: current.beds.H5C1,
    });
    const child = DataFactory.createMockDischarge({
      id: 'child',
      clinicalEpisodeId: 'NEWBORN',
      isNested: true,
      time: '10:00',
      originalData: current.beds.H5C1.clinicalCrib!,
    });
    const discharges = [mother];
    appendAssociatedClinicalCribDischarge(discharges, mother, child);
    expect(discharges).toEqual([
      expect.objectContaining({
        id: 'mother',
        time: '00:17',
        originalData: expect.objectContaining({ clinicalCrib: undefined }),
      }),
      expect.objectContaining({ id: 'child', time: '00:17', movementDate: '2026-07-09' }),
    ]);
    expect(mother.originalData?.clinicalCrib).toBeDefined();
  });

  it('skips malformed occupied cribs without a traceable maternal identity', () => {
    const child = seed(newborn());
    const diff = reconcileCensus(
      {
        date: '2026-07-08',
        beds: {},
        discharges: [],
        transfers: [],
        cma: [],
        lastUpdated: '',
        activeExtraBeds: [],
      },
      snapshotOf([]),
      { reference: REFERENCE }
    );
    const occupiedCribs = new Map<string, OccupiedClinicalCrib>([
      [
        'missing-parent',
        {
          parentBedId: 'H5C1',
          parent: undefined as unknown as OccupiedClinicalCrib['parent'],
          patient: child,
        },
      ],
      [
        'missing-parent-rut',
        {
          parentBedId: 'H6C1',
          parent: { patientName: 'Madre sin RUT', rut: '' } as OccupiedClinicalCrib['parent'],
          patient: child,
        },
      ],
    ]);

    expect(buildClinicalCribPromotionCandidates(diff, occupiedCribs)).toEqual(new Map());
  });

  it('records a RUN-less newborn as an associated non-statistical discharge with its mother', () => {
    const mother = encounter();
    const child = newborn();
    const current = recordWith(mother, child);
    const completeEmptySnapshot = { ...snapshotOf([]), isComplete: true };
    const diff = reconcileCensus(current, completeEmptySnapshot, { reference: REFERENCE });
    const enriched = applyEgresoReport(diff, [dischargeRow(mother)], current);
    let sequence = 0;
    const applied = applyCensusImportDiff(current, enriched, {
      idFactory: () => `movement-${++sequence}`,
      now: REFERENCE,
      syncRunId: 'mother-newborn-associated-discharge',
    });

    expect(enriched.discharges).toEqual([
      expect.objectContaining({
        encounterId: 'MOTHER',
        associatedClinicalCrib: {
          clinicalEpisodeId: 'NEWBORN',
          patientName: 'Rn De Ana Perez',
          rut: '',
        },
      }),
    ]);
    expect(applied.applied.discharges).toBe(1);
    expect(applied.record.beds.H5C1).toEqual(createEmptyPatient('H5C1'));
    expect(applied.record.discharges).toEqual([
      expect.objectContaining({ clinicalEpisodeId: 'MOTHER', isNested: false }),
      expect.objectContaining({
        clinicalEpisodeId: 'NEWBORN',
        isNested: true,
        patientName: 'Rn De Ana Perez',
        rut: '',
      }),
    ]);
    expect(findPatientErasures(current, applied.record)).toEqual([]);
  });

  it('does not infer an associated newborn discharge from a partial snapshot', () => {
    const mother = encounter();
    const child = newborn();
    const current = recordWith(mother, child);
    const diff = reconcileCensus(current, snapshotOf([]), { reference: REFERENCE });
    const enriched = applyEgresoReport(diff, [dischargeRow(mother)], current);

    expect(enriched.discharges[0]?.associatedClinicalCrib).toBeUndefined();
  });

  it('resolves the associated newborn from the pre-move maternal bed', () => {
    const mother = encounter();
    const child = newborn();
    const current = recordWith(mother, child);
    const source = encounter({ room: 'H6', bed: 'C1' });
    const diff = reconcileCensus(
      current,
      { ...snapshotOf([source]), isComplete: true },
      {
        reference: REFERENCE,
      }
    );
    const relocatedDischarge = {
      bedId: 'H6C1',
      rut: seed(mother).rut,
      patientName: seed(mother).patientName,
      kind: 'alta' as const,
      status: 'Vivo' as const,
      reason: 'administrative-discharge' as const,
      encounterId: 'MOTHER',
    };

    expect(attachAssociatedClinicalCribDischarges(diff, [relocatedDischarge], current)).toEqual([
      expect.objectContaining({
        bedId: 'H6C1',
        associatedClinicalCrib: expect.objectContaining({ clinicalEpisodeId: 'NEWBORN' }),
      }),
    ]);
  });

  it('does not discharge the nested newborn while its episode remains active elsewhere', () => {
    const mother = encounter();
    const child = newborn();
    const current = recordWith(mother, child);
    const diff = reconcileCensus(
      current,
      { ...snapshotOf([]), isComplete: true },
      {
        reference: REFERENCE,
      }
    );
    diff.activeClinicalEpisodeIds = ['NEWBORN'];
    const maternalDischarge = {
      bedId: 'H5C1',
      rut: seed(mother).rut,
      patientName: seed(mother).patientName,
      kind: 'alta' as const,
      status: 'Vivo' as const,
      reason: 'administrative-discharge' as const,
      encounterId: 'MOTHER',
    };

    expect(attachAssociatedClinicalCribDischarges(diff, [maternalDischarge], current)).toEqual([
      maternalDischarge,
    ]);
  });

  it('holds maternal discharge for explicit review and atomically hospitalizes active attached newborn when confirmed', () => {
    const mother = encounter();
    const child = newborn();
    const current = recordWith(mother, child);
    if (current.beds.H5C1.clinicalCrib) {
      current.beds.H5C1.clinicalCrib.handoffNote = 'Observación neonatal local';
    }
    const {
      enriched: firstReportResult,
      resolved,
      applied,
    } = apply(current, [dischargeRow(mother)], [mother, child]);

    expect(firstReportResult.discharges).toEqual([]);
    expect(firstReportResult.maternalDischargeReviews).toEqual([
      expect.objectContaining({
        motherBedId: 'H5C1',
        motherEpisodeId: 'MOTHER',
        newbornEpisodeId: 'NEWBORN',
      }),
    ]);
    const secondReportResult = applyEgresoReport(
      firstReportResult,
      [dischargeRow(mother)],
      current
    );
    expect(secondReportResult.maternalDischargeReviews).toHaveLength(1);
    expect(resolved.discharges).toEqual([
      expect.objectContaining({
        bedId: 'H5C1',
        rut: seed(mother).rut,
        promotedClinicalCrib: expect.objectContaining({
          targetBedId: 'H5C1',
          patient: expect.objectContaining({
            clinicalEpisodeId: 'NEWBORN',
            bedMode: 'Cama',
            clinicalCrib: undefined,
          }),
        }),
      }),
    ]);
    expect(applied.skipped).toHaveLength(0);
    expect(applied.record.beds.H5C1).toMatchObject({
      clinicalEpisodeId: 'NEWBORN',
      bedMode: 'Cama',
      patientName: 'Rn De Ana Perez',
      handoffNote: 'Observación neonatal local',
    });
    expect(applied.record.beds.H5C1.clinicalCrib).toBeUndefined();
    // Mother's undo snapshot never retains the active newborn.
    expect(applied.record.discharges[0]?.originalData?.clinicalCrib).toBeUndefined();

    const repeated = reconcileCensus(applied.record, snapshotOf([child]), {
      reference: REFERENCE,
    });
    expect(repeated.conflicts).toHaveLength(0);
    expect(repeated.admissions).toHaveLength(0);
    expect(repeated.updates).toEqual([]);
    expect(repeated.summary.unchanged).toBe(1);
  });

  it('promotes the newborn when the exact maternal egreso has no RUN', () => {
    const mother = encounter({ run: '' });
    const child = { ...newborn(), run: '' };
    const current = recordWith(mother, child);
    const { enriched, resolved, applied } = apply(current, [dischargeRow(mother)], [mother, child]);

    expect(enriched.maternalDischargeReviews).toHaveLength(1);
    expect(resolved.summary.unchanged).toBe(0);
    expect(applied.record.beds.H5C1).toMatchObject({
      clinicalEpisodeId: 'NEWBORN',
      bedMode: 'Cama',
    });
  });

  it('promotes the RUN-less newborn when the exact maternal egreso has a stale RUN', () => {
    const mother = encounter();
    const child = newborn();
    const current = recordWith(mother, child);
    const staleIdentityRow = { ...dischargeRow(mother), run: '999999999' };
    const { enriched, resolved, applied } = apply(current, [staleIdentityRow], [mother, child]);

    expect(enriched.maternalDischargeReviews).toHaveLength(1);
    expect(resolved.discharges).toEqual([
      expect.objectContaining({ bedId: 'H5C1', encounterId: 'MOTHER' }),
    ]);
    expect(resolved.summary.unchanged).toBe(0);
    expect(applied.record.beds.H5C1).toMatchObject({
      clinicalEpisodeId: 'NEWBORN',
      rut: '',
      bedMode: 'Cama',
    });
  });

  it('does not redirect an exact promotion when the stale report RUN belongs to another bed', () => {
    const mother = encounter();
    const child = newborn();
    const other = encounter({
      encounterId: 'OTHER',
      run: '999999999',
      firstGivenName: 'Otra',
      room: 'H4',
    });
    const current: DailyRecord = {
      ...recordWith(mother, child),
      beds: { H4C1: seed(other), H5C1: { ...seed(mother), clinicalCrib: seed(child) } },
    };
    const { applied } = apply(
      current,
      [{ ...dischargeRow(mother), run: other.run }],
      [other, mother, child]
    );

    expect(applied.record.beds.H4C1).toMatchObject({ clinicalEpisodeId: 'OTHER' });
    expect(applied.record.beds.H5C1).toMatchObject({
      clinicalEpisodeId: 'NEWBORN',
      rut: '',
      bedMode: 'Cama',
    });
  });

  it('does not promote the newborn when both statistical discharges are confirmed', () => {
    const mother = encounter();
    const child = newborn();
    const current = recordWith(mother, child);
    const { enriched, applied } = apply(
      current,
      [dischargeRow(mother), dischargeRow(child)],
      [mother, child]
    );

    expect(enriched.admissions).toHaveLength(0);
    expect(enriched.summary.unchanged).toBe(0);
    expect(applied.record.beds.H5C1).toEqual(createEmptyPatient('H5C1'));
  });

  it('does not promote a crib associated with a different incoming principal patient', () => {
    const outgoingMother = encounter({
      encounterId: 'OUTGOING-MOTHER',
      run: '111111111',
      firstGivenName: 'Maria',
    });
    const incomingMother = encounter();
    const child = newborn();
    const current = recordWith(outgoingMother, child);
    const { enriched } = apply(current, [dischargeRow(outgoingMother)], [incomingMother, child]);

    expect(enriched.activeClinicalCribs).toEqual([
      expect.objectContaining({ parentBedId: 'H5C1', principalRut: incomingMother.run }),
    ]);
    expect(enriched.admissions).toHaveLength(0);
    expect(enriched.conflicts).not.toHaveLength(0);
  });

  it('does not promote the newborn for an egreso from an older maternal episode', () => {
    const mother = encounter({ encounterId: 'MOTHER-READMISSION' });
    const oldMother = { ...mother, encounterId: 'MOTHER-OLD' };
    const child = newborn();
    const current: DailyRecord = {
      ...recordWith(mother, child),
      discharges: [{ rut: mother.run, clinicalEpisodeId: 'MOTHER-OLD' } as never],
    };
    const { enriched, applied } = apply(current, [dischargeRow(oldMother)], [mother, child]);

    expect(enriched.admissions).toHaveLength(0);
    expect(enriched.discharges).toHaveLength(0);
    expect(applied.record.beds.H5C1).toMatchObject({
      clinicalEpisodeId: 'MOTHER-READMISSION',
      clinicalCrib: expect.objectContaining({ clinicalEpisodeId: 'NEWBORN' }),
    });
  });

  it('does not promote either newborn while two snapshot cribs claim the same parent bed', () => {
    const mother = encounter();
    const child = newborn();
    const competingChild = {
      ...newborn(),
      encounterId: 'NEWBORN-2',
      run: '333333333',
      firstGivenName: 'Otro bebe',
    };
    const current = recordWith(mother, child);
    const { enriched } = apply(current, [dischargeRow(mother)], [mother, child, competingChild]);

    expect(enriched.conflicts).toEqual(
      expect.arrayContaining([expect.objectContaining({ bedId: 'H5C1', scope: 'clinical-crib' })])
    );
    expect(enriched.admissions).toHaveLength(0);
  });

  it('keeps a rejected cross-bed crib conflict visible and avoids duplicating the newborn', () => {
    const motherH4 = encounter({
      encounterId: 'MOTHER-H4',
      run: '333333333',
      firstGivenName: 'Carla',
      room: 'H4',
    });
    const motherH5 = encounter();
    const child = newborn();
    const current: DailyRecord = {
      ...recordWith(motherH5, child),
      beds: {
        H4C1: { ...seed(motherH4), clinicalCrib: seed(child) },
        H5C1: seed(motherH5),
      },
    };
    const { enriched, applied } = apply(
      current,
      [dischargeRow(motherH5)],
      [motherH4, motherH5, child]
    );

    expect(enriched.activeClinicalCribs ?? []).toHaveLength(0);
    expect(enriched.conflicts).toEqual([
      expect.objectContaining({
        bedId: 'H5C1',
        reason: expect.stringContaining('ya está asociada a H4C1'),
      }),
    ]);
    expect(enriched.admissions).toHaveLength(0);
    expect(applied.record.beds.H4C1.clinicalCrib).toMatchObject({
      clinicalEpisodeId: 'NEWBORN',
    });
    expect(applied.record.beds.H5C1).toEqual(createEmptyPatient('H5C1'));
  });

  it('never leaks a pending maternal diagnosis update onto the promoted newborn', () => {
    const mother = encounter({ diagnosis: 'Parto espontáneo' });
    const child = { ...newborn(), diagnosis: 'Ictericia neonatal' };
    const current = recordWith(mother, child);
    const updatedMother = { ...mother, diagnosis: 'Hemorragia postparto' };

    const { enriched, resolved, applied } = apply(
      current,
      [dischargeRow(mother)],
      [updatedMother, child]
    );

    expect(enriched.maternalDischargeReviews).toHaveLength(1);
    expect(resolved.discharges).toHaveLength(1);
    expect(applied.record.beds.H5C1).toMatchObject({
      clinicalEpisodeId: child.encounterId,
      bedMode: 'Cama',
      pathology: 'Ictericia neonatal',
    });
    expect(applied.record.beds.H5C1.pathology).not.toBe('Hemorragia postparto');
    expect(applied.skipped).toHaveLength(0);
  });

  it('blocks maternal discharge instead of dropping an active newborn when another incoming principal targets the bed', () => {
    const mother = encounter();
    const child = newborn();
    const incomingPrincipal = encounter({
      encounterId: 'INCOMING-OTHER',
      run: '999999999',
      firstGivenName: 'Otra',
      firstFamilyName: 'Paciente',
      room: 'H5',
      bed: 'C1',
    });
    const current = recordWith(mother, child);

    const { enriched, applied } = apply(
      current,
      [dischargeRow(mother)],
      [mother, child, incomingPrincipal]
    );

    expect(enriched.discharges).toHaveLength(0);
    expect(enriched.conflicts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          bedId: 'H5C1',
          code: 'crib-conflict-blocks-discharge',
        }),
      ])
    );
    expect(applied.record.beds.H5C1.clinicalEpisodeId).toBe(mother.encounterId);
    expect(applied.record.beds.H5C1.clinicalCrib?.clinicalEpisodeId).toBe(child.encounterId);
  });

  it('blocks maternal transfer or fallecido discharge when the nested crib remains occupied without an independent outcome', () => {
    const mother = encounter();
    const child = newborn();
    const current = recordWith(mother, child);
    const transferRow = {
      ...dischargeRow(mother),
      destino: 'Traslado a otro establecimiento',
      motivo: 'Traslado',
    };

    const diff = reconcileCensus(
      current,
      { ...snapshotOf([mother]), isComplete: true },
      { reference: REFERENCE }
    );
    const enriched = applyEgresoReport(diff, [transferRow], current);
    const applied = applyCensusImportDiff(current, enriched, {
      idFactory: () => 'movement-id',
      now: REFERENCE,
      syncRunId: 'transfer-crib-guard',
    });

    expect(enriched.discharges).toHaveLength(0);
    expect(enriched.conflicts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          bedId: 'H5C1',
          code: 'crib-conflict-blocks-discharge',
        }),
      ])
    );
    expect(applied.record.beds.H5C1.clinicalCrib?.clinicalEpisodeId).toBe(child.encounterId);
  });

  it('relocates a crib removal update when the mother move promotes after the target bed discharges', () => {
    const occupantH4 = encounter({
      encounterId: 'OCCUPANT-H4',
      run: '444444444',
      firstGivenName: 'Saliente',
      room: 'H4',
      bed: 'C1',
    });
    const mother = encounter({ room: 'H5', bed: 'C1' });
    const child = newborn();
    const current: DailyRecord = {
      ...recordWith(mother, child),
      beds: {
        H4C1: seed(occupantH4),
        H5C1: { ...seed(mother), clinicalCrib: seed(child) },
      },
    };
    const motherMovedToH4 = { ...mother, room: 'H4', bed: 'C1' };

    const { enriched, applied } = apply(
      current,
      [
        { ...dischargeRow(occupantH4), bedLabel: 'H4C1' },
        { ...dischargeRow(child), bedLabel: 'Cuna H5C1' },
      ],
      [motherMovedToH4, child]
    );

    expect(enriched.moves).toEqual(
      expect.arrayContaining([expect.objectContaining({ fromBedId: 'H5C1', toBedId: 'H4C1' })])
    );
    expect(applied.skipped).toHaveLength(0);
    expect(applied.record.beds.H4C1.clinicalEpisodeId).toBe(mother.encounterId);
    expect(applied.record.beds.H4C1.clinicalCrib).toBeUndefined();
    expect(applied.record.beds.H5C1).toEqual(createEmptyPatient('H5C1'));
  });

  it('admits an incoming mother and newborn onto a newly discharged bed in a single sync pass', () => {
    const departing = encounter({
      encounterId: 'DEPARTING',
      run: '444444444',
      firstGivenName: 'Saliente',
      room: 'H5',
      bed: 'C1',
    });
    const newMother = encounter({
      encounterId: 'NEW-MOTHER',
      run: '100001314',
      firstGivenName: 'Nueva',
      room: 'H5',
      bed: 'C1',
    });
    const newChild = {
      ...newborn(),
      encounterId: 'NEW-RN',
      firstGivenName: 'RN de Nueva',
      run: '',
    };
    const current: DailyRecord = {
      ...recordWith(departing, newChild),
      beds: { H5C1: seed(departing) },
    };

    const { enriched, applied } = apply(current, [dischargeRow(departing)], [newMother, newChild]);

    expect(enriched.conflicts).toEqual([]);
    expect(enriched.discharges).toHaveLength(1);
    expect(enriched.admissions).toHaveLength(1);
    expect(applied.skipped).toEqual([]);
    expect(applied.record.discharges).toHaveLength(1);
    expect(applied.record.beds.H5C1).toMatchObject({
      clinicalEpisodeId: 'NEW-MOTHER',
      clinicalCrib: expect.objectContaining({ clinicalEpisodeId: 'NEW-RN' }),
    });
  });

  it('preserves diagnosis updates and CMA conversion clearance when a blocked move promotes after discharge', () => {
    const departing = encounter({
      encounterId: 'DEPARTING-R1',
      run: '444444444',
      firstGivenName: 'Saliente',
      room: 'R1',
      bed: 'R1',
    });
    const cmaPatient = encounter({
      encounterId: 'CMA-CONVERTED',
      run: '100001314',
      firstGivenName: 'Convertido',
      service: 'Área quirúrgica indiferenciada',
      room: 'CMA R1',
      bed: 'CMAR1',
      diagnosis: 'Diagnóstico inicial',
    });
    const movedToR1 = {
      ...cmaPatient,
      service: 'Área Médico Quirúrgica Indiferenciada',
      room: 'R1',
      bed: 'R1',
      diagnosis: 'Diagnóstico actualizado en sala',
    };
    const current: DailyRecord = {
      ...recordWith(departing, newborn()),
      beds: {
        R1: seed(departing),
        CMA_R1: {
          ...seed(cmaPatient),
          bedId: 'CMA_R1',
          bedReview: {
            confirmedBedId: 'CMA_R1',
            episode: 'CMA-CONVERTED',
            day: '2026-07-08',
            at: '2026-07-08T10:30:00Z',
            by: 'Test',
            actorId: 'test-uid',
            runId: 'test-run',
            evidence: 'cma-overnight-stay',
          },
        },
      },
    };

    const { enriched, applied } = apply(
      current,
      [{ ...dischargeRow(departing), bedLabel: 'R1' }],
      [movedToR1]
    );

    expect(enriched.conflicts).toEqual([]);
    expect(enriched.moves).toEqual([
      expect.objectContaining({ fromBedId: 'CMA_R1', toBedId: 'R1' }),
    ]);
    expect(enriched.confirmedCmaConversionBedIds).toContain('R1');
    expect(applied.record.beds.R1).toMatchObject({
      clinicalEpisodeId: 'CMA-CONVERTED',
      pathology: 'Diagnóstico actualizado en sala',
    });
    expect(applied.record.beds.R1.bedReview).toBeUndefined();
  });

  it('restores an active admission on an empty bed once a competing closed episode is confirmed discharged', () => {
    const activePatient = encounter({
      encounterId: 'ACTIVE-B',
      run: '222222222',
      firstGivenName: 'Activa',
      room: 'H5',
      bed: 'C1',
    });
    const closedPatient = encounter({
      encounterId: 'CLOSED-A',
      run: '100001314',
      firstGivenName: 'Cerrada',
      room: 'H5',
      bed: 'C1',
      hasMedicalDischarge: true,
      hasNurseDischarge: true,
    });
    const emptyCurrent: DailyRecord = {
      ...recordWith(closedPatient, newborn()),
      beds: {},
    };

    const { enriched, applied } = apply(
      emptyCurrent,
      [dischargeRow(closedPatient)],
      [activePatient, closedPatient]
    );

    expect(enriched.conflicts).toEqual([]);
    expect(enriched.admissions).toHaveLength(1);
    expect(enriched.admissions[0]?.patient.clinicalEpisodeId).toBe('ACTIVE-B');
    expect(enriched.reportEgresos).toEqual([expect.objectContaining({ encounterId: 'CLOSED-A' })]);
    expect(applied.record.beds.H5C1?.clinicalEpisodeId).toBe('ACTIVE-B');
  });
});
