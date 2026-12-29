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
  clearPreviewSyncIncidents,
  consumeResolvedSyncIncidents,
  rememberPreviewSyncIncidents,
  resolveSyncIncidentBedType,
} from '@/features/rayen-import/domain/syncIncident';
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

  it('captures skipped ops, unconfirmed historical discharges and apply failures', () => {
    const record = makeRecord({
      R1: makePatient({ bedId: 'R1', clinicalEpisodeId: 'ep_r1', patientName: 'Paciente R1' }),
    });
    const diff = createEmptyCensusImportDiff(true);
    diff.discharges.push({
      bedId: 'R1',
      patientName: 'Paciente R1',
      rut: '11.111.111-1',
      encounterId: 'ep_r1',
      correctedDay: '2026-12-27',
    } as never);

    const drafts = buildSyncIncidentsFromCommitOutcome({
      runId: 'run-commit',
      record,
      diff,
      skipped: [{ kind: 'move', bedId: 'R1', reason: 'Cama destino ocupada' }],
      historicalRequiresFreshCapture: true,
    });
    expect(drafts.map(d => d.code)).toEqual([
      'sync-skipped-operation',
      'historical-discharge-unconfirmed',
    ]);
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

  it('appends linked resolved incidents only for preview conflicts no longer remaining after commit', () => {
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
      runId: 'run-resolve',
      record,
      diff: previewDiff,
    });
    rememberPreviewSyncIncidents('run-resolve', previewDrafts);

    // H5C1 was resolved, H5C2 remains in conflict.
    const resolutions = consumeResolvedSyncIncidents({
      runId: 'run-resolve',
      remainingConflicts: [previewDiff.conflicts[1]],
      skipped: [],
      historicalRequiresFreshCapture: false,
    });

    expect(resolutions).toHaveLength(1);
    expect(resolutions[0]).toMatchObject({
      code: 'sync-conflict-resolved',
      outcome: 'resolved',
      bedId: 'H5C1',
      resolvesId: previewDrafts[0].incidentId,
    });
    expect(resolutions[0].incidentId).not.toBe(previewDrafts[0].incidentId);

    // Second consumption for the same run yields empty (consumed once).
    expect(
      consumeResolvedSyncIncidents({
        runId: 'run-resolve',
        remainingConflicts: [],
        skipped: [],
        historicalRequiresFreshCapture: false,
      })
    ).toEqual([]);

    const manualResolution = buildSyncIncidentResolution({
      runId: 'run-2',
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
