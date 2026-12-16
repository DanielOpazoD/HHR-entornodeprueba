// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useBedManagement } from '@/hooks/useBedManagement';
import type { ApplyDailyRecordPatch } from '@/application/shared/dailyRecordCoreContracts';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { Specialty, PatientStatus } from '@/types/domain/patientClassification';
import { DataFactory } from '@/tests/factories/DataFactory';

// Mock audit context
vi.mock('../../context/AuditContext', () => ({
  useAuditContext: () => ({
    logDebouncedEvent: vi.fn(),
    userId: 'test-user',
  }),
}));

describe('Manual identity edits preserve clinical data', () => {
  let mockRecord: DailyRecord;
  let patchRecord: ApplyDailyRecordPatch;

  beforeEach(() => {
    mockRecord = DataFactory.createMockDailyRecord('2026-01-18', {
      beds: {
        R1: DataFactory.createMockPatient('R1', {
          patientName: 'Patient A',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: 'ep_synthetic_1',
          age: '30',
          pathology: 'Old Pathology',
          cie10Code: 'A00',
          cie10Description: 'Old Diagnosis',
          specialty: Specialty.MEDICINA,
          status: PatientStatus.ESTABLE,
          admissionDate: '2026-01-10',
          devices: ['VVP'],
          isBlocked: false,
          bedMode: 'Cama',
          hasCompanionCrib: false,
          hasWristband: true,
          surgicalComplication: false,
          isUPC: false,
          clinicalEvents: [],
        }),
      },
      lastUpdated: '2026-01-18T00:00:00.000Z',
    });

    patchRecord = vi.fn().mockResolvedValue(undefined) as ApplyDailyRecordPatch;
  });

  it('keeps diagnosis, specialty, devices and clinicalEpisodeId when correcting RUT or switching to Pasaporte', async () => {
    const { result } = renderHook(() => useBedManagement(mockRecord, patchRecord));

    await act(async () => {
      result.current.updatePatientMultiple('R1', {
        documentType: 'Pasaporte',
        rut: 'P22222222',
      });
    });

    expect(patchRecord).toHaveBeenCalledTimes(1);
    expect(patchRecord).toHaveBeenCalledWith({
      'beds.R1.documentType': 'Pasaporte',
      'beds.R1.rut': 'P22222222',
      'beds.R1.documentManualOverride': true,
    });
    const [writtenPatch] = vi.mocked(patchRecord).mock.calls[0];
    expect(writtenPatch).not.toHaveProperty('beds.R1.pathology');
    expect(writtenPatch).not.toHaveProperty('beds.R1.cie10Code');
    expect(writtenPatch).not.toHaveProperty('beds.R1.cie10Description');
    expect(writtenPatch).not.toHaveProperty('beds.R1.specialty');
    expect(writtenPatch).not.toHaveProperty('beds.R1.devices');
    expect(writtenPatch).not.toHaveProperty('beds.R1.clinicalEpisodeId');
    expect(writtenPatch).not.toHaveProperty('bedTypeOverrides.R1');
  });

  it('cambiar solo el nombre con el MISMO RUT no limpia el diagnóstico (misma persona)', async () => {
    const { result } = renderHook(() => useBedManagement(mockRecord, patchRecord));

    await act(async () => {
      result.current.updatePatient('R1', 'patientName', 'Different Patient');
    });

    expect(patchRecord).toHaveBeenCalledTimes(1);
    expect(patchRecord).toHaveBeenCalledWith({
      'beds.R1.patientName': 'Different Patient',
    });
    for (const call of vi.mocked(patchRecord).mock.calls) {
      expect(call[0]).not.toHaveProperty(`beds.R1.pathology`);
      expect(call[0]).not.toHaveProperty(`beds.R1.clinicalEvents`);
      expect(call[0]).not.toHaveProperty(`bedTypeOverrides.R1`);
    }
  });

  it.each(['updatePatientMultiple', 'updateClinicalCribMultiple'] as const)(
    'rejects all fields of %s when one cannot be saved',
    async method => {
      mockRecord.beds.R1.clinicalCrib = DataFactory.createMockPatient('R1', { bedMode: 'Cuna' });
      const { result } = renderHook(() => useBedManagement(mockRecord, patchRecord));
      await expect(
        result.current[method]('R1', { age: '1', admissionDate: '2999-01-01' })
      ).resolves.toBe(false);
      expect(patchRecord).not.toHaveBeenCalled();
    }
  );

  it('does not reformat unedited names when a form resends the census identity', async () => {
    const bed = mockRecord.beds.R1;
    bed.patientName = 'ANA DEL MAR';
    bed.clinicalCrib = DataFactory.createMockPatient('R1', {
      bedMode: 'Cuna',
      patientName: 'RN DEL MAR',
    });
    const { result } = renderHook(() => useBedManagement(mockRecord, patchRecord));
    await expect(
      result.current.updatePatientMultiple('R1', { patientName: bed.patientName })
    ).resolves.toBe(true);
    await expect(
      result.current.updateClinicalCribMultiple('R1', { patientName: bed.clinicalCrib.patientName })
    ).resolves.toBe(true);
    expect(patchRecord).not.toHaveBeenCalled();
  });

  it('uses the crib document type and skips unchanged single fields', async () => {
    mockRecord.beds.R1.clinicalCrib = DataFactory.createMockPatient('R1', {
      bedMode: 'Cuna',
      documentType: 'Pasaporte',
      rut: 'P1',
      age: '1',
    });
    const { result } = renderHook(() => useBedManagement(mockRecord, patchRecord));
    await act(async () => {
      result.current.updateClinicalCrib('R1', 'age', '1');
      result.current.updateClinicalCrib('R1', 'admissionDate', '2999-01-01');
      result.current.updateClinicalCrib('R1', 'rut', ' 123456785 ');
    });
    expect(patchRecord).toHaveBeenCalledTimes(1);
    expect(patchRecord).toHaveBeenCalledWith(
      expect.objectContaining({ 'beds.R1.clinicalCrib.rut': '123456785' })
    );
  });
});
