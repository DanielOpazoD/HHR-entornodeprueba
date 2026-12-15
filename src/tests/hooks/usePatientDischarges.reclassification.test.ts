// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ApplyDailyRecordPatch,
  PersistDailyRecord,
} from '@/application/shared/dailyRecordCoreContracts';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { useAuditContext } from '@/context/AuditContext';
import { usePatientDischarges } from '@/features/census/hooks/usePatientDischarges';
import type { PatientData } from '@/types/domain/patient';
import { DataFactory } from '@/tests/factories/DataFactory';

vi.mock('@/context/AuditContext', () => ({
  useAuditContext: vi.fn(),
}));

vi.mock('@/domain/patient/patientFactory', () => ({
  createEmptyPatient: (bedId: string) => ({
    bedId,
    patientName: '',
    firstSeenDate: undefined,
    rut: '',
    location: '',
  }),
}));

describe('usePatientDischarges reclassification', () => {
  let mockRecord: DailyRecord;
  let mockSaveAndUpdate: PersistDailyRecord;
  let mockPatchRecord: ApplyDailyRecordPatch;
  const mockLogEvent = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useAuditContext).mockReturnValue({
      logEvent: mockLogEvent,
      logPatientDischarge: vi.fn(),
      userId: 'auditor@hospital.cl',
    } as unknown as ReturnType<typeof useAuditContext>);
    mockSaveAndUpdate = vi.fn().mockResolvedValue(undefined) as PersistDailyRecord;
    mockPatchRecord = vi.fn().mockResolvedValue(undefined) as ApplyDailyRecordPatch;
    mockRecord = DataFactory.createMockDailyRecord('2024-12-28', {
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Test Patient',
          rut: '12345678-9',
          pathology: 'Test Diagnosis',
          age: '30',
          location: 'Room 1',
        } as PatientData,
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
  });

  it('converts a home discharge into CMA in one movement patch', async () => {
    const originalData = {
      bedId: 'R1',
      patientName: 'Test Patient',
      rut: '12345678-9',
      birthDate: '1980-01-01',
      biologicalSex: 'Femenino',
      clinicalEpisodeId: 'episode-discharge',
    } as PatientData;
    const recordWithDischarge = DataFactory.createMockDailyRecord('2026-01-01', {
      ...mockRecord,
      discharges: [
        DataFactory.createMockDischarge({
          id: 'discharge-1',
          bedId: 'R1',
          bedName: 'R1',
          bedType: 'Cama',
          patientName: 'Test Patient',
          rut: '12345678-9',
          diagnosis: 'Test Diagnosis',
          age: '44',
          time: '10:20',
          status: 'Vivo',
          dischargeType: 'Domicilio (Habitual)',
          clinicalEpisodeId: 'episode-discharge',
          originalData,
        }),
      ],
    });

    const { result } = renderHook(() =>
      usePatientDischarges(recordWithDischarge, mockSaveAndUpdate, undefined, mockPatchRecord)
    );

    act(() => {
      result.current.convertDischargeToCma('discharge-1');
    });

    expect(mockPatchRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        discharges: [
          expect.objectContaining({
            id: 'discharge-1',
            deletedAt: expect.any(String),
            deletedReason: 'converted_to_cma',
          }),
        ],
        cma: [
          expect.objectContaining({
            id: 'reclassified:discharge-1:cma',
            patientName: 'Test Patient',
            rut: '12345678-9',
            age: '44',
            birthDate: '1980-01-01',
            biologicalSex: 'Femenino',
            originalBedId: 'R1',
            dischargeTime: '10:20',
            interventionType: 'Cirugía Mayor Ambulatoria',
            clinicalEpisodeId: 'episode-discharge',
            movementProvenance: expect.objectContaining({
              source: 'reclassified',
              previousMovementId: 'discharge-1',
              previousClassification: 'discharge',
              classifiedBy: 'auditor@hospital.cl',
            }),
          }),
        ],
      })
    );
    await waitFor(() =>
      expect(mockLogEvent).toHaveBeenCalledWith(
        'PATIENT_DISCHARGE_RECLASSIFIED',
        'patient',
        'reclassified:discharge-1:cma',
        expect.objectContaining({
          from: 'Alta domicilio',
          to: 'CMA',
          lineageId: 'discharge-1',
        }),
        '12345678-9',
        '2024-12-28'
      )
    );
  });

  it('does not persist or audit competing reclassifications of the same discharge twice', async () => {
    let resolvePersistence: (() => void) | undefined;
    mockPatchRecord = vi.fn(
      () =>
        new Promise<void>(resolve => {
          resolvePersistence = resolve;
        })
    ) as ApplyDailyRecordPatch;
    const recordWithDischarge = DataFactory.createMockDailyRecord('2026-01-01', {
      ...mockRecord,
      discharges: [
        DataFactory.createMockDischarge({
          id: 'discharge-concurrent',
          bedId: 'R1',
          bedName: 'R1',
          bedType: 'Cama',
          patientName: 'Test Patient',
          rut: '12345678-9',
          diagnosis: 'Test Diagnosis',
          time: '10:20',
          status: 'Vivo',
          dischargeType: 'Domicilio (Habitual)',
          originalData: mockRecord.beds.R1,
        }),
      ],
    });
    const { result } = renderHook(() =>
      usePatientDischarges(recordWithDischarge, mockSaveAndUpdate, undefined, mockPatchRecord)
    );

    act(() => {
      result.current.convertDischargeToCma('discharge-concurrent');
      result.current.convertDischargeToTransfer('discharge-concurrent');
    });
    expect(mockPatchRecord).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolvePersistence?.();
      await Promise.resolve();
    });
    expect(mockLogEvent).toHaveBeenCalledTimes(1);
    expect(mockLogEvent).toHaveBeenCalledWith(
      'PATIENT_DISCHARGE_RECLASSIFIED',
      'patient',
      'reclassified:discharge-concurrent:cma',
      expect.any(Object),
      '12345678-9',
      '2024-12-28'
    );
  });

  it.each(['throw', 'reject', 'audit'] as const)(
    'reintenta solo si falló el guardado (%s)',
    async failure => {
      const discharge = DataFactory.createMockDischarge({
        id: 'retry',
        status: 'Vivo',
        dischargeType: 'Domicilio (Habitual)',
        bedId: 'R1',
        clinicalEpisodeId: 'demo',
        originalData: mockRecord.beds.R1,
      });
      const record = { ...mockRecord, discharges: [discharge] };
      const error = new Error('Fallo simulado');
      if (failure === 'throw')
        vi.mocked(mockPatchRecord).mockImplementationOnce(() => {
          throw error;
        });
      if (failure === 'reject') vi.mocked(mockPatchRecord).mockRejectedValueOnce(error);
      if (failure === 'audit')
        mockLogEvent.mockImplementationOnce(() => {
          throw error;
        });
      const { result } = renderHook(() =>
        usePatientDischarges(record, mockSaveAndUpdate, undefined, mockPatchRecord)
      );
      await act(async () => result.current.convertDischargeToCma('retry'));
      expect(mockLogEvent).toHaveBeenCalledTimes(failure === 'audit' ? 1 : 0);
      await act(async () => result.current.convertDischargeToTransfer('retry'));
      expect(mockPatchRecord).toHaveBeenCalledTimes(failure === 'audit' ? 1 : 2);
      expect(mockLogEvent).toHaveBeenCalledTimes(1);
      expect(mockSaveAndUpdate).not.toHaveBeenCalled();
      const keys = vi
        .mocked(mockPatchRecord)
        .mock.calls.map(([patch]) => Object.keys(patch).sort());
      expect(keys).toEqual(
        failure === 'audit'
          ? [['cma', 'discharges']]
          : [
              ['cma', 'discharges'],
              ['discharges', 'transfers'],
            ]
      );
    }
  );

  it('converts a home discharge into transfer in one movement patch', () => {
    const recordWithDischarge = DataFactory.createMockDailyRecord('2026-01-01', {
      ...mockRecord,
      discharges: [
        DataFactory.createMockDischarge({
          id: 'discharge-transfer',
          bedId: 'R1',
          bedName: 'R1',
          bedType: 'Cama',
          patientName: 'Test Patient',
          rut: '12345678-9',
          diagnosis: 'Test Diagnosis',
          time: '10:20',
          status: 'Vivo',
          dischargeType: 'Domicilio (Habitual)',
          clinicalEpisodeId: 'episode-transfer',
        }),
      ],
      transfers: [],
    });
    const { result } = renderHook(() =>
      usePatientDischarges(recordWithDischarge, mockSaveAndUpdate, undefined, mockPatchRecord)
    );

    act(() => result.current.convertDischargeToTransfer('discharge-transfer'));

    expect(mockPatchRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        discharges: [
          expect.objectContaining({
            id: 'discharge-transfer',
            deletedReason: 'converted_to_transfer',
          }),
        ],
        transfers: [
          expect.objectContaining({
            patientName: 'Test Patient',
            evacuationMethod: '',
            receivingCenter: '',
            clinicalEpisodeId: 'episode-transfer',
          }),
        ],
      })
    );
  });
});
