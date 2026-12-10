import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { resolveDailyRecordConflictWithTrace } from '@/services/repositories/conflictResolutionMatrix';
import { DataFactory } from '@/tests/factories/DataFactory';

const requireFromHere = createRequire(import.meta.url);
const dailyRecordWritePolicy = requireFromHere(
  '../../../../functions/lib/daily-record/dailyRecordWritePolicy.js'
) as {
  inspectAuthorizedPatch: (params: {
    remoteData: Record<string, unknown>;
    patch: Record<string, unknown>;
    role: string;
  }) => { requiresStructuralAuthority: boolean };
};

describe('PR 8: clinical crib identity in conflict matrix and server patch policy', () => {
  it('blocks stale local clinicalCrib edits when either the crib or mother episode changed', () => {
    const date = '2026-11-05';
    const local = DataFactory.createMockDailyRecord(date, {
      beds: {
        R1: DataFactory.createMockPatient('R1', {
          clinicalEpisodeId: 'ep_mother_a',
          rut: '11.111.111-1',
          clinicalCrib: DataFactory.createMockPatient('R1', {
            bedMode: 'Cuna',
            clinicalEpisodeId: 'legacy_ep_rn_same',
            pathology: 'Diagnóstico local viejo',
            handoffNoteDayShift: 'Nota local vieja',
          }),
        }),
      },
    });
    const remoteNewMotherSameLegacyCrib = DataFactory.createMockDailyRecord(date, {
      beds: {
        R1: DataFactory.createMockPatient('R1', {
          clinicalEpisodeId: 'ep_mother_b',
          rut: '22.222.222-2',
          clinicalCrib: DataFactory.createMockPatient('R1', {
            bedMode: 'Cuna',
            clinicalEpisodeId: 'legacy_ep_rn_same',
            pathology: 'Diagnóstico remoto madre B',
            handoffNoteDayShift: 'Nota remota madre B',
          }),
        }),
      },
    });

    const { record } = resolveDailyRecordConflictWithTrace(remoteNewMotherSameLegacyCrib, local, {
      changedPaths: ['beds.R1.clinicalCrib.pathology', 'beds.R1.clinicalCrib.handoffNoteDayShift'],
    });

    expect(record.beds.R1.clinicalCrib?.pathology).toBe('Diagnóstico remoto madre B');
    expect(record.beds.R1.clinicalCrib?.handoffNoteDayShift).toBe('Nota remota madre B');
  });

  it('allows doctor role to patch beds.<id>.clinicalCrib.isUPC and upcChecklist via inspectAuthorizedPatch', () => {
    const remoteData = {
      beds: {
        R1: {
          clinicalEpisodeId: 'ep-mother-a',
          patientName: 'Madre Sintética',
          isBlocked: false,
          clinicalCrib: {
            clinicalEpisodeId: 'ep-crib-a',
            patientName: 'RN Sintético',
          },
        },
        R2: {
          clinicalEpisodeId: 'ep-mother-no-crib',
          patientName: 'Paciente sin cuna',
          isBlocked: false,
        },
      },
    };

    const upcResult = dailyRecordWritePolicy.inspectAuthorizedPatch({
      remoteData,
      role: 'doctor_urgency',
      patch: {
        'beds.R1.clinicalCrib.isUPC': true,
        'beds.R1.clinicalCrib.upcChecklist': { classification: 'UPC_UCI' },
      },
    });
    expect(upcResult).toEqual({ requiresStructuralAuthority: false });

    // Fails closed if bed has no clinicalCrib
    expect(() =>
      dailyRecordWritePolicy.inspectAuthorizedPatch({
        remoteData,
        role: 'doctor_urgency',
        patch: { 'beds.R2.clinicalCrib.isUPC': true },
      })
    ).toThrow(/clinical crib is not present/i);

    // Non-allowed nested crib fields remain blocked for doctors
    expect(() =>
      dailyRecordWritePolicy.inspectAuthorizedPatch({
        remoteData,
        role: 'doctor_urgency',
        patch: { 'beds.R1.clinicalCrib.patientName': 'Intento no autorizado' },
      })
    ).toThrow(/not allowed/i);
  });
});
