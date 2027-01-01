import { afterEach, describe, expect, it } from 'vitest';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { DataFactory } from '@/tests/factories/DataFactory';
import { createEmptyCensusImportDiff } from '@/features/rayen-import/domain/censusImportDiffFactory';
import {
  buildOpaqueSyncIncidentId,
  buildSyncApplyFailureIncident,
  buildSyncIncidentResolution,
  buildSyncIncidentsFromCommitOutcome,
  buildSyncIncidentsFromDiff,
  resolveSyncIncidentBedType,
} from '@/features/rayen-import/domain/syncIncident';
import {
  clearPreviewSyncIncidents,
  consumeResolvedSyncIncidents,
  rememberPreviewSyncIncidents,
} from '@/features/rayen-import/workflow/syncIncidentMemoryStore';
import { buildSyncIncidentsExportRows } from '@/features/admin/services/syncIncidentsWorkbook';
import type { SyncIncidentRecord } from '@/types/domain/syncIncident';

const makePatient = (overrides: Partial<PatientData> = {}): PatientData =>
  DataFactory.createMockPatient(overrides.bedId ?? 'H5C1', {
    patientName: 'Paciente Uno',
    rut: '11.111.111-1',
    pathology: 'Neumonía comunitaria',
    admissionDate: '2026-12-20',
    clinicalEpisodeId: 'ep_1001',
    ...overrides,
  });

const makeRecord = (beds: Record<string, PatientData>, date = '2026-12-28'): DailyRecord =>
  DataFactory.createMockDailyRecord(date, { beds });

afterEach(() => {
  clearPreviewSyncIncidents();
});

describe('syncIncident domain', () => {
  it('builds deterministic opaque incident IDs free of patient identifiers', () => {
    const first = buildOpaqueSyncIncidentId([
      'run-1',
      '2026-12-28',
      'principal-bed-collision',
      'blocked',
      'H5C1',
      'Paciente Sensible',
      '11.111.111-1',
    ]);
    const second = buildOpaqueSyncIncidentId([
      'run-1',
      '2026-12-28',
      'principal-bed-collision',
      'blocked',
      'H5C1',
      'Paciente Sensible',
      '11.111.111-1',
    ]);

    expect(first).toBe(second);
    expect(first).toMatch(/^si_[a-f0-9]{16}$/);
    expect(first.toLowerCase()).not.toContain('paciente');
    expect(first).not.toContain('11111');
  });

  it('resolves CMA and catalog bed types cleanly', () => {
    expect(resolveSyncIncidentBedType('CMA_1')).toBe('CMA');
    expect(resolveSyncIncidentBedType('R1')).toBe('UTI');
    expect(resolveSyncIncidentBedType('H5C1')).toBe('MEDIA');
    expect(resolveSyncIncidentBedType('C-H5C1')).toBe('MEDIA');
    expect(resolveSyncIncidentBedType(null)).toBeNull();
  });

  it('captures more than 12 conflicts across more than 8 runs without truncation', () => {
    const diff = createEmptyCensusImportDiff(true);
    const beds: Record<string, PatientData> = {};
    for (let index = 1; index <= 16; index += 1) {
      const bedId = index <= 6 ? `H${index}C1` : `H${index - 6}C2`;
      beds[bedId] = makePatient({
        bedId,
        patientName: `Paciente Actual ${index}`,
        rut: `${10 + index}.000.000-1`,
        clinicalEpisodeId: `ep_cur_${index}`,
      });
      diff.conflicts.push({
        code: 'occupied-local-bed',
        bedId,
        clinicalEpisodeId: `ep_inc_${index}`,
        patientName: `Paciente Entrante ${index}`,
        rut: `${40 + index}.000.000-2`,
        reason: 'Cama ocupada localmente',
      });
    }
    const record = makeRecord(beds);

    const allDrafts = [];
    for (let runIndex = 1; runIndex <= 10; runIndex += 1) {
      const drafts = buildSyncIncidentsFromDiff({
        runId: `run-${runIndex}`,
        record,
        diff,
      });
      expect(drafts).toHaveLength(16);
      allDrafts.push(...drafts);
    }
    expect(allDrafts).toHaveLength(160);
    expect(new Set(allDrafts.map(d => d.incidentId)).size).toBe(160);
  });

  it('groups two-patient MQ bed collisions into one doc and splits >2 participants under same runId', () => {
    const record = makeRecord({
      H5C1: makePatient({
        bedId: 'H5C1',
        patientName: 'Paciente Actual',
        rut: '11.111.111-1',
        pathology: 'Fractura de cadera',
        admissionDate: '2026-12-22',
        clinicalEpisodeId: 'ep_current',
      }),
    });

    const twoWayDiff = createEmptyCensusImportDiff(true);
    twoWayDiff.conflicts.push({
      code: 'principal-bed-collision',
      bedId: 'H5C1',
      clinicalEpisodeId: 'ep_in_1',
      patientName: 'Paciente Entrante Uno',
      rut: '22.222.222-2',
      reason: 'Colisión de cama principal',
      source: {
        encounterId: 'ep_in_1',
        run: '22.222.222-2',
        firstGivenName: 'Paciente',
        firstFamilyName: 'Entrante',
        secondFamilyName: 'Uno',
        diagnosis: 'Apendicitis aguda',
        admissionDatetime: '2026-12-28T09:15:00-06:00',
      } as never,
    });

    const twoWayDrafts = buildSyncIncidentsFromDiff({
      runId: 'run-two-way',
      record,
      diff: twoWayDiff,
    });
    expect(twoWayDrafts).toHaveLength(1);
    expect(twoWayDrafts[0]).toMatchObject({
      code: 'principal-bed-collision',
      outcome: 'blocked',
      bedId: 'H5C1',
      bedType: 'MEDIA',
      resolvesId: null,
    });
    expect(twoWayDrafts[0].patients).toEqual([
      {
        role: 'current',
        clinicalEpisodeId: 'ep_current',
        patientName: 'Paciente Actual',
        rut: '11.111.111-1',
        diagnosis: 'Fractura de cadera',
        admissionDate: '2026-12-22',
      },
      {
        role: 'incoming',
        clinicalEpisodeId: 'ep_in_1',
        patientName: 'Paciente Entrante Uno',
        rut: '22.222.222-2',
        diagnosis: 'Apendicitis aguda',
        admissionDate: '2026-12-28',
      },
    ]);

    // Adding a second competing incoming claimant yields 3 participants -> split across 2 docs with same runId.
    twoWayDiff.conflicts.push({
      code: 'principal-bed-collision',
      bedId: 'H5C1',
      clinicalEpisodeId: 'ep_in_2',
      patientName: 'Paciente Entrante Dos',
      rut: '33.333.333-3',
      reason: 'Segundo episodio sobre la misma cama',
    });

    const threeWayDrafts = buildSyncIncidentsFromDiff({
      runId: 'run-three-way',
      record,
      diff: twoWayDiff,
    });
    expect(threeWayDrafts).toHaveLength(2);
    expect(threeWayDrafts[0].patients).toHaveLength(2);
    expect(threeWayDrafts[1].patients).toHaveLength(1);
    expect(threeWayDrafts[0].runId).toBe('run-three-way');
    expect(threeWayDrafts[1].runId).toBe('run-three-way');
    expect(threeWayDrafts[0].incidentId).not.toBe(threeWayDrafts[1].incidentId);
  });

  it('captures skipped admissions/moves with both blocking and incoming patients, plus previousDayEdits omissions', () => {
    const record = makeRecord({
      R1: makePatient({ bedId: 'R1', clinicalEpisodeId: 'ep_r1', patientName: 'Paciente R1' }),
      H5C1: makePatient({
        bedId: 'H5C1',
        clinicalEpisodeId: 'ep_h5',
        patientName: 'Ocupante H5C1',
      }),
    });
    const diff = createEmptyCensusImportDiff(true);
    diff.admissions.push({
      bedId: 'H5C1',
      isCma: false,
      patient: makePatient({
        bedId: 'H5C1',
        clinicalEpisodeId: 'ep_incoming_h5',
        patientName: 'Entrante H5C1',
        rut: '22.222.222-2',
        pathology: 'Colecistitis aguda',
      }),
    });
    diff.moves.push({
      fromBedId: 'H6C1',
      toBedId: 'R1',
      patientName: 'Trasladado Interno',
      rut: '33.333.333-3',
      source: {
        encounterId: 'ep_moving',
        run: '33.333.333-3',
        firstGivenName: 'Trasladado',
        firstFamilyName: 'Interno',
        diagnosis: 'Sepsis abdominal',
        admissionDatetime: '2026-12-26T10:00:00-06:00',
      } as never,
    });
    diff.previousDayEdits = [
      {
        day: '2026-12-27',
        reason: 'discharge-day-correction',
        patientNames: ['Paciente Historico'],
        recordExists: true,
        withinEditingWindow: true,
        isSigned: true,
      },
    ];

    const drafts = buildSyncIncidentsFromCommitOutcome({
      runId: 'run-commit',
      record,
      diff,
      skipped: [
        { kind: 'admission', bedId: 'H5C1', reason: 'Cama ocupada' },
        { kind: 'move', bedId: 'R1', reason: 'Cama destino ocupada' },
      ],
      hasHistoricalFollowUp: true,
    });
    expect(drafts.map(d => d.code)).toEqual([
      'sync-skipped-operation',
      'sync-skipped-operation',
      'historical-discharge-unconfirmed',
    ]);
    // Skipped admission captures BOTH blocking occupant and incoming patient.
    expect(drafts[0].patients.map(p => p.clinicalEpisodeId)).toEqual(['ep_h5', 'ep_incoming_h5']);
    // Skipped move captures BOTH destination occupant and moving patient.
    expect(drafts[1].patients.map(p => p.clinicalEpisodeId)).toEqual(['ep_r1', 'ep_moving']);
    // Unapplied previousDayEdit produces a historical incident even without requires_fresh_capture.
    expect(drafts[2].patients[0]?.patientName).toBe('Paciente Historico');
    expect(drafts.every(d => d.outcome === 'partial')).toBe(true);

    const failure = buildSyncApplyFailureIncident({
      runId: 'run-fail',
      censusDate: '2026-12-28',
    });
    expect(failure).toMatchObject({
      code: 'sync-apply-failed',
      outcome: 'blocked',
      patients: [],
      resolvesId: null,
    });
  });

  it('records pending historical admissions alongside historical discharges and never copies an unrelated bed occupant', () => {
    // H5C1 is now occupied by a DIFFERENT patient than the D-1 admission subject and discharged patient.
    const record = makeRecord({
      H5C1: makePatient({
        bedId: 'H5C1',
        clinicalEpisodeId: 'ep_unrelated_occupant',
        patientName: 'Ocupante Nuevo No Relacionado',
        rut: '99.999.999-9',
      }),
      R2: makePatient({
        bedId: 'R2',
        clinicalEpisodeId: 'ep_moved_adm',
        patientName: 'Paciente Movido D-1',
        rut: '44.444.444-4',
        pathology: 'Pancreatitis aguda',
        admissionDate: '2026-12-27',
      }),
    });
    const diff = createEmptyCensusImportDiff(true);
    diff.discharges.push({
      bedId: 'H5C1',
      patientName: 'Paciente Egresado Ayer',
      rut: '55.555.555-5',
      encounterId: 'ep_discharged_d1',
      correctedDay: '2026-12-27',
    } as never);
    diff.previousDayEdits = [
      {
        day: '2026-12-27',
        reason: 'discharge-day-correction',
        patientNames: ['Paciente Egresado Ayer'],
        recordExists: true,
        withinEditingWindow: true,
        isSigned: false,
      },
      {
        day: '2026-12-27',
        reason: 'admission-night-shift-correction',
        patientNames: ['Paciente Movido D-1', 'Paciente Solo En Subject'],
        recordExists: true,
        withinEditingWindow: true,
        isSigned: false,
        admissionSubjects: [
          {
            kind: 'principal',
            bedId: 'H5C1',
            clinicalEpisodeId: 'ep_moved_adm',
            rut: '44.444.444-4',
          },
          {
            kind: 'principal',
            bedId: 'H5C1',
            clinicalEpisodeId: 'ep_not_in_record',
            rut: '66.666.666-6',
          },
        ],
      },
    ];

    const drafts = buildSyncIncidentsFromCommitOutcome({
      runId: 'run-hist-both',
      record,
      diff,
      skipped: [],
      hasHistoricalFollowUp: true,
    });

    // 1 historical discharge + 2 historical admission subjects (discharge-day-correction edit not duplicated).
    expect(drafts).toHaveLength(3);
    expect(drafts[0].patients[0]).toMatchObject({
      clinicalEpisodeId: 'ep_discharged_d1',
      patientName: 'Paciente Egresado Ayer',
      rut: '55.555.555-5',
    });
    // Found the moved patient in R2 by episode identity instead of copying H5C1's unrelated occupant.
    expect(drafts[1].patients[0]).toMatchObject({
      clinicalEpisodeId: 'ep_moved_adm',
      patientName: 'Paciente Movido D-1',
      rut: '44.444.444-4',
      diagnosis: 'Pancreatitis aguda',
    });
    // Subject not found anywhere in record uses its own saved details, NEVER H5C1's unrelated occupant.
    expect(drafts[2].patients[0]).toMatchObject({
      clinicalEpisodeId: 'ep_not_in_record',
      patientName: 'Paciente Solo En Subject',
      rut: '66.666.666-6',
    });
    expect(
      drafts.flatMap(d => d.patients).some(p => p.clinicalEpisodeId === 'ep_unrelated_occupant')
    ).toBe(false);
  });

  it('links resolved incidents across runs while keeping still-unresolved conflicts open', () => {
    const record = makeRecord({
      H5C1: makePatient({ bedId: 'H5C1', clinicalEpisodeId: 'ep_a', patientName: 'Paciente A' }),
      H5C2: makePatient({ bedId: 'H5C2', clinicalEpisodeId: 'ep_b', patientName: 'Paciente B' }),
    });
    const previewDiff = createEmptyCensusImportDiff(true);
    previewDiff.conflicts.push(
      {
        code: 'occupied-local-bed',
        bedId: 'H5C1',
        clinicalEpisodeId: 'ep_in_a',
        patientName: 'Entrante A',
        rut: '22.222.222-2',
        reason: 'Ocupada',
      },
      {
        code: 'occupied-local-bed',
        bedId: 'H5C2',
        clinicalEpisodeId: 'ep_in_b',
        patientName: 'Entrante B',
        rut: '33.333.333-3',
        reason: 'Ocupada',
      }
    );

    const previewDrafts = buildSyncIncidentsFromDiff({
      runId: 'run-resolve-1',
      record,
      diff: previewDiff,
    });
    rememberPreviewSyncIncidents(previewDrafts);

    // Run 1 resolves H5C1, while H5C2 remains in conflict.
    const run1Resolutions = consumeResolvedSyncIncidents({
      runId: 'run-resolve-1',
      censusDate: '2026-12-28',
      remainingConflicts: [previewDiff.conflicts[1]],
      skipped: [],
      hasHistoricalFollowUp: false,
    });

    expect(run1Resolutions).toHaveLength(1);
    expect(run1Resolutions[0]).toMatchObject({
      code: 'sync-conflict-resolved',
      outcome: 'resolved',
      bedId: 'H5C1',
      resolvesId: previewDrafts[0].incidentId,
    });
    expect(run1Resolutions[0].incidentId).not.toBe(previewDrafts[0].incidentId);

    // Run 2 (new runId) finally resolves H5C2 -> still links back to the ORIGINAL run-1 incidentId.
    const run2Resolutions = consumeResolvedSyncIncidents({
      runId: 'run-resolve-2',
      censusDate: '2026-12-28',
      remainingConflicts: [],
      skipped: [],
      hasHistoricalFollowUp: false,
    });
    expect(run2Resolutions).toHaveLength(1);
    expect(run2Resolutions[0]).toMatchObject({
      runId: 'run-resolve-2',
      code: 'sync-conflict-resolved',
      outcome: 'resolved',
      bedId: 'H5C2',
      resolvesId: previewDrafts[1].incidentId,
    });

    // After all open incidents are resolved, subsequent commits produce no duplicate resolutions.
    expect(
      consumeResolvedSyncIncidents({
        runId: 'run-resolve-3',
        censusDate: '2026-12-28',
        remainingConflicts: [],
        skipped: [],
        hasHistoricalFollowUp: false,
      })
    ).toEqual([]);

    const manualResolution = buildSyncIncidentResolution({
      runId: 'run-manual',
      priorIncident: previewDrafts[1],
    });
    expect(manualResolution.resolvesId).toBe(previewDrafts[1].incidentId);
  });

  it('masks patient name and RUT in Excel export rows by default and reveals them when opted in', () => {
    const incident: SyncIncidentRecord = {
      id: 'si_0123456789abcdef',
      runId: 'run-export',
      censusDate: '2026-12-28',
      occurredAt: '2026-12-28T15:30:00.000Z',
      actorUid: 'user_nurse',
      code: 'principal-bed-collision',
      outcome: 'blocked',
      bedId: 'H5C1',
      bedType: 'Media',
      patients: [
        {
          role: 'current',
          clinicalEpisodeId: 'ep_current',
          patientName: 'Paciente Uno Prueba',
          rut: '11.111.111-1',
          diagnosis: 'Neumonía',
          admissionDate: '2026-12-20',
        },
      ],
      resolvesId: null,
    };

    const maskedRows = buildSyncIncidentsExportRows([incident], false);
    expect(maskedRows).toHaveLength(1);
    expect(maskedRows[0][8]).toBe('P. U. P.');
    expect(maskedRows[0][9]).toBe('***1-1');
    expect(maskedRows[0][10]).toBe('ep_current');

    const fullRows = buildSyncIncidentsExportRows([incident], true);
    expect(fullRows[0][8]).toBe('Paciente Uno Prueba');
    expect(fullRows[0][9]).toBe('11.111.111-1');
  });
});
