import { describe, expect, it, vi } from 'vitest';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import { resolveNeonatalPlacements } from '@/features/rayen-import/domain/neonatalPlacementReview';
import { ownerKey, reviewApplies } from '@/features/rayen-import/domain/reviewReceipt';
import { resolveCudyrDailyPlacement } from '@/domain/cudyr/cudyrDailyPlacement';
import { calculateDailySnapshot } from '@/services/calculations/minsal/snapshot';
import { applyClinicalDayCarryover } from '@/services/repositories/clinicalDayCarryover';
import { resolveCensusEmailPreflight } from '@/shared/census/censusEmailPreflightPolicy';
import {
  buildNeonatalHospitalizedPatient,
  calculateNeonatalStayHours,
  extractEloisaSourceService,
  isEloisaMedicoQuirurgicoService,
  isNeonatalHospitalizationReminderActive,
  NEONATAL_HOSPITALIZATION_BED_REVIEW_EVIDENCE,
  resolveNeonatalHospitalizationAlert,
} from '@/shared/census/neonatalHospitalizationPolicy';
import { reviewedNeonatalHospitalPlacement } from '@/domain/cudyr/cudyrReviewedNeonatalPlacement';
import { DataFactory } from '@/tests/factories/DataFactory';
import { PatientStatus, Specialty } from '@/types/domain/patientClassification';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import {
  encounter,
  newborn,
  recordWith,
  REFERENCE,
  seed,
  snapshotOf,
} from './clinicalCribDischargePromotion.fixtures';
import {
  INDEPENDENT_CARE_AT,
  REVIEWED_AT,
  applyNeonatalReview,
} from './neonatalPlacementReview.fixtures';

describe('neonatal hospitalization, >48h alert, bed reminder & MINSAL occupancy (PR 2)', () => {
  it('detects >48 real hours strictly (48:00 none, 48:01 alert) including Rapa Nui DST transitions', () => {
    const crib = DataFactory.createMockPatient('H5C1', {
      bedMode: 'Cuna',
      status: PatientStatus.ESTABLE,
      admissionDate: '2026-07-20',
      admissionTime: '10:00',
    });

    // Exact 48h00m in winter (-06:00): no alert yet.
    const exact48h = new Date('2026-07-22T10:00:00-06:00');
    expect(calculateNeonatalStayHours(crib, exact48h)).toBeCloseTo(48, 5);
    expect(resolveNeonatalHospitalizationAlert(crib, exact48h)).toBeNull();

    // 48h01m: triggers non-blocking alert.
    const over48h = new Date('2026-07-22T10:01:00-06:00');
    expect(resolveNeonatalHospitalizationAlert(crib, over48h)).toMatchObject({
      reason: 'stay-over-48h',
      shortLabel: 'RN >48 h',
    });

    // Spring-forward DST transition in Rapa Nui (2026-09-05 22:00 -06:00 -> 23:00 -05:00 loses 1h):
    // 2026-09-05 10:00 (-06:00) to 2026-09-07 10:00 (-05:00) is only 47 real hours -> NO alert.
    const dstCrib = DataFactory.createMockPatient('H5C1', {
      bedMode: 'Cuna',
      status: PatientStatus.ESTABLE,
      admissionDate: '2026-09-05',
      admissionTime: '10:00',
    });
    expect(calculateNeonatalStayHours(dstCrib, new Date('2026-09-07T10:00:00-05:00'))).toBeCloseTo(
      47,
      5
    );
    expect(
      resolveNeonatalHospitalizationAlert(dstCrib, new Date('2026-09-07T10:00:00-05:00'))
    ).toBeNull();
    // 48h01m real time later -> 2026-09-07 11:01 -05:00 -> alert triggers.
    expect(
      resolveNeonatalHospitalizationAlert(dstCrib, new Date('2026-09-07T11:01:00-05:00'))
    ).toMatchObject({
      reason: 'stay-over-48h',
      shortLabel: 'RN >48 h',
    });

    // Clinical deterioration triggers alert even under 48h.
    const sickCrib = { ...crib, status: PatientStatus.DE_CUIDADO };
    expect(
      resolveNeonatalHospitalizationAlert(sickCrib, new Date('2026-07-20T14:00:00-06:00'))
    ).toMatchObject({
      reason: 'clinical-status',
      status: 'De cuidado',
      shortLabel: 'Revisar RN',
    });

    // Already hospitalized in Cama mode never triggers crib alert.
    expect(
      resolveNeonatalHospitalizationAlert({ ...sickCrib, bedMode: 'Cama' }, over48h)
    ).toBeNull();
  });

  it('recognizes Eloísa Médico-Quirúrgico services and excludes crib/pediatric-basic/CMA labels', () => {
    expect(isEloisaMedicoQuirurgicoService('Área Médico Quirúrgica Indiferenciada')).toBe(true);
    expect(isEloisaMedicoQuirurgicoService('AMQI')).toBe(true);
    expect(isEloisaMedicoQuirurgicoService('Área Médico Quirúrgico Cuidados Medios')).toBe(true);
    expect(isEloisaMedicoQuirurgicoService('Área médica indiferenciada')).toBe(false);
    expect(isEloisaMedicoQuirurgicoService('Área Médica Pediátrica Cuidados Básicos')).toBe(false);
    expect(isEloisaMedicoQuirurgicoService('Cunas RN')).toBe(false);
    expect(isEloisaMedicoQuirurgicoService('Área quirúrgica indiferenciada')).toBe(false);
  });

  it('converts crib to inpatient bed, respects CUDYR effectiveAt, keeps reminder while Eloísa stays in crib/wrong service, and auto-clears only on AMQI bed', () => {
    const mother = encounter({ run: '100001314' });
    const childCrib = {
      ...newborn(),
      run: '',
      service: 'Área médica indiferenciada',
      room: 'Cunas RN',
      bed: 'CNEO1',
      clinicalCribParentBedId: 'NEO1',
    };
    const baseCrib = {
      ...seed(childCrib),
      bedId: 'NEO1',
      bedMode: 'Cuna' as const,
      rut: '',
      identityStatus: 'provisional' as const,
      handoffNote: 'Fototerapia continua',
    };
    const effectiveAt = '2026-07-08T11:00:00-06:00';
    const hospitalized = buildNeonatalHospitalizedPatient({
      patient: baseCrib,
      targetBedId: 'NEO1',
      sourceBedId: 'NEO1',
      censusDate: '2026-07-08',
      effectiveAt,
      reviewedAt: '2026-07-08T12:00:00-06:00',
      reviewedBy: 'Dr. Turno',
      actorId: 'uid_doc',
      ownerKey: `episode:${childCrib.encounterId}`,
      sourceService: 'Área médica indiferenciada',
    });

    expect(hospitalized.bedMode).toBe('Cama');
    expect(hospitalized.handoffNote).toBe('Fototerapia continua');
    expect(isNeonatalHospitalizationReminderActive('NEO1', hospitalized)).toBe(true);

    // CUDYR respects effectiveAt: excluded before effectiveAt, independent inpatient at/after effectiveAt.
    const cudyrPlacement = {
      bedId: hospitalized.bedId,
      section: 'census' as const,
      bedMode: hospitalized.bedMode,
      neonatalPlacementDecision: hospitalized.neonatalPlacementDecision,
    };
    expect(
      reviewedNeonatalHospitalPlacement(
        [cudyrPlacement],
        childCrib.encounterId,
        '2026-07-08T10:30:00-06:00'
      )
    ).toBeUndefined();
    expect(
      reviewedNeonatalHospitalPlacement(
        [cudyrPlacement],
        childCrib.encounterId,
        '2026-07-08T11:30:00-06:00'
      )
    ).toMatchObject({
      admissionAt: effectiveAt,
      sourcePlacementKey: 'NEO1:cuna',
    });

    const current: DailyRecord = {
      ...recordWith(mother, childCrib),
      date: '2026-07-08',
      beds: {
        H5C1: { ...seed(mother), specialty: Specialty.GINECOBSTETRICIA },
        NEO1: {
          ...hospitalized,
          upcChecklist: {
            uciCriteria: [],
            utiCriteria: [],
            classification: null,
            evaluatedAt: '2026-07-08T12:00:00Z',
            evaluatedForDate: '2026-07-08',
            evaluatedBedId: 'NEO1',
            evaluatedBy: { uid: 'u1', displayName: 'Profesional Prueba' },
            responsibleNurse: { name: 'Enfermera Prueba', source: 'assigned' },
          },
        },
      },
    };

    // Preflight includes the non-blocking neonatal bed reminder.
    const preflightBefore = resolveCensusEmailPreflight(current, '2026-07-08');
    expect(preflightBefore.blockReason).toBeNull();
    expect(preflightBefore.neonatalBedReminders).toEqual([
      expect.objectContaining({ bedId: 'NEO1', fromBedId: 'C-NEO1' }),
    ]);

    // Sync 1: Eloísa STILL reports the RN as a crib -> reminder MUST NOT auto-clear (despite internal isClinicalCrib transform).
    const syncStillCrib = reconcileCensus(current, snapshotOf([mother, childCrib]), {
      reference: REFERENCE,
    });
    expect(syncStillCrib.confirmedNeonatalHospitalizations ?? []).toEqual([]);
    const afterStillCrib = applyCensusImportDiff(current, syncStillCrib, {
      idFactory: () => 'id-1',
      now: REFERENCE,
      syncRunId: 'still-crib',
    }).record;
    expect(isNeonatalHospitalizationReminderActive('NEO1', afterStillCrib.beds.NEO1)).toBe(true);

    // Sync 2: Eloísa reports physical NEO1 bed BUT wrong service ("Área médica indiferenciada") -> reminder MUST STAY.
    const wrongServiceEncounter = {
      ...childCrib,
      service: 'Área médica indiferenciada',
      room: 'Neo 1',
      bed: 'NEO1',
      clinicalCribParentBedId: undefined,
    };
    const syncWrongService = reconcileCensus(
      afterStillCrib,
      snapshotOf([mother, wrongServiceEncounter]),
      { reference: REFERENCE }
    );
    expect(syncWrongService.confirmedNeonatalHospitalizations ?? []).toEqual([]);

    // Sync 3: Eloísa confirms physical NEO1 bed + AMQI service -> reminder AUTO-CLEARS cleanly.
    const confirmedAmqiEncounter = {
      ...childCrib,
      service: 'Área Médico Quirúrgica Indiferenciada',
      room: 'Neo 1',
      bed: 'NEO1',
      clinicalCribParentBedId: undefined,
    };
    const syncAmqi = reconcileCensus(afterStillCrib, snapshotOf([mother, confirmedAmqiEncounter]), {
      reference: REFERENCE,
    });
    expect(syncAmqi.confirmedNeonatalHospitalizations).toEqual([
      { bedId: 'NEO1', episodeId: childCrib.encounterId },
    ]);
    const afterAmqi = applyCensusImportDiff(afterStillCrib, syncAmqi, {
      idFactory: () => 'id-2',
      now: REFERENCE,
      syncRunId: 'amqi-confirmed',
    }).record;
    expect(afterAmqi.beds.NEO1.bedMode).toBe('Cama');
    expect(isNeonatalHospitalizationReminderActive('NEO1', afterAmqi.beds.NEO1)).toBe(false);
    expect(resolveCensusEmailPreflight(afterAmqi, '2026-07-08').neonatalBedReminders).toEqual([]);
  });

  it('upgrades a principal RN in bedMode Cuna to Cama when Eloísa moves it into an AMQI physical bed', () => {
    const standaloneCrib = {
      ...newborn(),
      service: 'Área Médico Quirúrgica Indiferenciada',
      room: 'Neo 1',
      bed: 'NEO1',
      clinicalCribParentBedId: undefined,
    };
    const current: DailyRecord = {
      ...recordWith(encounter(), standaloneCrib),
      date: '2026-07-08',
      beds: {
        NEO1: {
          ...seed(standaloneCrib),
          bedId: 'NEO1',
          bedMode: 'Cuna',
          specialty: Specialty.PEDIATRIA,
        },
      },
    };

    const diff = reconcileCensus(current, snapshotOf([standaloneCrib]), { reference: REFERENCE });
    const applied = applyCensusImportDiff(current, diff, {
      idFactory: () => 'id-upgrade',
      now: REFERENCE,
      syncRunId: 'upgrade-to-cama',
    }).record;
    expect(applied.beds.NEO1.bedMode).toBe('Cama');
  });

  it('sets bedReview reminder when neonatal placement review chooses independent care while source is still a crib', () => {
    const mother = encounter({ run: '100001314' });
    const child = {
      ...newborn(),
      run: '',
      firstGivenName: 'NN',
      firstFamilyName: '',
      service: 'Cunas RN',
      room: 'Cunas RN',
      bed: 'CH5C1',
      clinicalCribParentBedId: 'H5C1',
    };
    const current: DailyRecord = {
      ...recordWith(mother, child),
      beds: { H5C1: seed(mother) },
    };

    const preview = reconcileCensus(current, snapshotOf([mother, child]), { reference: REFERENCE });
    const resolved = resolveNeonatalPlacements(
      current,
      preview,
      [
        {
          episodeId: child.encounterId,
          kind: 'independent',
          bedId: 'NEO1',
          effectiveAt: INDEPENDENT_CARE_AT,
        },
      ],
      REVIEWED_AT,
      'Enfermera Turno'
    );
    const saved = applyNeonatalReview(current, resolved);
    expect(saved.beds.NEO1.bedMode).toBe('Cama');
    expect(saved.beds.NEO1.bedReview?.evidence).toBe(NEONATAL_HOSPITALIZATION_BED_REVIEW_EVIDENCE);
    expect(reviewApplies(saved.beds.NEO1, saved.beds.NEO1.bedReview!, saved.date)).toBe(true);
    expect(isNeonatalHospitalizationReminderActive('NEO1', saved.beds.NEO1)).toBe(true);
  });

  it('carries neonatal bed-change reminder across days via applyClinicalDayCarryover even for a provisional RN without RUN', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-07-09T12:00:00-06:00'));
      const basePatient = DataFactory.createMockPatient('NEO1', {
        clinicalEpisodeId: 'ep_rn_99',
        patientName: 'RN de Ana Perez',
        rut: '',
        identityStatus: 'provisional',
        bedMode: 'Cuna',
        location: 'Área médica indiferenciada / Cunas RN / CNEO1',
        admissionDate: '2026-07-08',
        admissionTime: '09:00',
      });
      const day1Patient = buildNeonatalHospitalizedPatient({
        patient: basePatient,
        targetBedId: 'NEO1',
        sourceBedId: 'NEO1',
        censusDate: '2026-07-08',
        effectiveAt: '2026-07-08T11:00:00-06:00',
        reviewedAt: '2026-07-08T12:00:00-06:00',
        reviewedBy: 'Dr. Turno',
        actorId: 'uid_doc',
        ownerKey: ownerKey({ ...basePatient, bedMode: 'Cama', clinicalCrib: undefined }),
      });
      const day2Destination = DataFactory.createMockPatient('NEO1', {
        clinicalEpisodeId: 'ep_rn_99',
        patientName: 'RN de Ana Perez',
        rut: '',
        identityStatus: 'provisional',
        bedMode: 'Cama',
        location: 'Área médica indiferenciada / Cunas RN / CNEO1',
        admissionDate: '2026-07-08',
        admissionTime: '09:00',
        bedReview: undefined,
      });

      const sourceRecord = DataFactory.createMockDailyRecord('2026-07-08', {
        beds: { NEO1: day1Patient },
      });
      const destinationRecord = DataFactory.createMockDailyRecord('2026-07-09', {
        beds: { NEO1: day2Destination },
      });

      const carriedRecord = applyClinicalDayCarryover(destinationRecord, sourceRecord);
      const carried = carriedRecord.beds.NEO1;
      expect(carried.bedReview).toMatchObject({
        evidence: NEONATAL_HOSPITALIZATION_BED_REVIEW_EVIDENCE,
        day: '2026-07-08',
        validThrough: '2026-07-09',
      });
      expect(reviewApplies(carried, carried.bedReview!, '2026-07-09')).toBe(true);
      expect(isNeonatalHospitalizationReminderActive('NEO1', carried)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('extracts sourceService from Eloísa location so standalone crib conversion qualifies for CUDYR and avoids bogus >48h alerts on historical census days', () => {
    const importedStandaloneCrib = DataFactory.createMockPatient('NEO1', {
      clinicalEpisodeId: '7777',
      patientName: 'RN de Ana Perez',
      rut: '',
      identityStatus: 'provisional',
      bedMode: 'Cuna',
      location: 'Área médica indiferenciada / Cunas RN / CNEO1',
      admissionDate: '2026-07-08',
      admissionTime: '09:00',
    });
    expect(extractEloisaSourceService(importedStandaloneCrib.location)).toBe(
      'Área médica indiferenciada'
    );
    expect(extractEloisaSourceService('Neo 1')).toBeUndefined();

    // Viewing a July 8 census in December must evaluate against July 8, not December wall clock.
    expect(
      resolveNeonatalHospitalizationAlert(
        importedStandaloneCrib,
        new Date('2026-12-29T12:00:00-05:00'),
        { censusDate: '2026-07-08' }
      )
    ).toBeNull();

    // Converting without explicit sourceService derives it from location so resolveCudyrDailyPlacement accepts it.
    const converted = buildNeonatalHospitalizedPatient({
      patient: importedStandaloneCrib,
      targetBedId: 'NEO1',
      sourceBedId: 'NEO1',
      censusDate: '2026-07-08',
      effectiveAt: '2026-07-08T11:00:00-06:00',
      reviewedAt: '2026-07-08T12:00:00-06:00',
      reviewedBy: 'Dr. Turno',
      actorId: 'uid_doc',
      ownerKey: ownerKey(importedStandaloneCrib),
    });
    expect(converted.neonatalPlacementDecision?.sourceService).toBe('Área médica indiferenciada');

    const dailyPlacement = resolveCudyrDailyPlacement({
      date: '2026-07-08',
      clinicalEpisodeId: '7777',
      patientName: converted.patientName,
      admissionDate: '2026-07-08',
      admissionTime: '09:00',
      evaluationAt: '2026-07-08T20:00:00-06:00',
      placements: [
        {
          bedId: 'NEO1',
          section: 'census',
          bedMode: 'Cama',
          neonatalPlacementDecision: converted.neonatalPlacementDecision,
        },
      ],
      sourcePlacements: [
        {
          observedAt: '2026-07-08T20:00:00-06:00',
          censusDate: '2026-07-08',
          captureId: 'cap-1',
          placement: {
            clinicalEpisodeId: '7777',
            sourceMappingId: 'm-1',
            sourceBedId: 'CNEO1',
            sourceBedLabel: 'CNEO1',
            sourceDepartmentId: 'dep-1',
            sourceDepartmentLabel: 'Área médica indiferenciada',
            sourceVersion: 'v1',
            sourceStartAt: '2026-07-08T09:00:00-06:00',
            sourceEndAt: '',
            bedId: 'NEO1',
            modality: 'cuna',
            currentAssignment: true,
            isDeleted: false,
          },
        },
      ],
    });
    expect(dailyPlacement.eligibility).toBe('elegible');
  });

  it('excludes healthy newborn cribs (bedMode Cuna) from MINSAL occupancy while counting hospitalized RN beds (bedMode Cama)', () => {
    const motherWithCrib = DataFactory.createMockDailyRecord('2026-07-08');
    motherWithCrib.beds.H5C1 = DataFactory.createMockPatient('H5C1', {
      patientName: 'Madre Uno',
      bedMode: 'Cama',
      clinicalCrib: DataFactory.createMockPatient('H5C1', {
        patientName: 'RN de Madre Uno',
        bedMode: 'Cuna',
      }),
    });
    expect(calculateDailySnapshot(motherWithCrib).ocupadas).toBe(1);

    // Mother discharged, healthy RN alone in bedMode 'Cuna' -> 0 occupied beds in MINSAL.
    const healthyStandaloneCrib = DataFactory.createMockDailyRecord('2026-07-08');
    healthyStandaloneCrib.beds.H5C1 = DataFactory.createMockPatient('H5C1', {
      patientName: 'RN de Madre Uno',
      bedMode: 'Cuna',
    });
    expect(calculateDailySnapshot(healthyStandaloneCrib).ocupadas).toBe(0);

    // Hospitalized RN in Médico-Quirúrgico bed (bedMode 'Cama') -> 1 occupied bed in MINSAL.
    const hospitalizedRnBed = DataFactory.createMockDailyRecord('2026-07-08');
    hospitalizedRnBed.beds.NEO1 = DataFactory.createMockPatient('NEO1', {
      patientName: 'RN de Madre Uno',
      bedMode: 'Cama',
    });
    expect(calculateDailySnapshot(hospitalizedRnBed).ocupadas).toBe(1);
  });
});
