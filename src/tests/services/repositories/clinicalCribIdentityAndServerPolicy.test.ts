import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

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

describe('PR 8: clinical crib identity in server patch policy', () => {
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
