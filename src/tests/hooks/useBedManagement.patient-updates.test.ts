// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { PATIENT_CLINICAL_AUDIT_DEBOUNCE_MS } from '@/hooks/useBedAudit';
import { useBedManagement } from '@/hooks/useBedManagement';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { Specialty, PatientStatus } from '@/types/domain/patientClassification';
import { mockAuditContextValue } from '../setup';

vi.mock('@/domain/patient/patientFactory', () => ({
  createEmptyPatient: vi.fn((bedId: string) => ({
    bedId,
    patientName: '',
    rut: '',
    age: '',
    pathology: '',
    specialty: Specialty.MEDICINA,
    status: PatientStatus.ESTABLE,
    admissionDate: '',
    hasWristband: false,
    devices: [],
    surgicalComplication: false,
    isUPC: false,
    isBlocked: false,
    bedMode: 'Cama' as const,
    hasCompanionCrib: false,
  })),
  clonePatient: vi.fn((patient: PatientData, newBedId: string) => ({
    ...patient,
    bedId: newBedId,
  })),
}));

describe('useBedManagement patient updates', () => {
  const mockPatchRecord = vi.fn().mockResolvedValue(undefined);

  const runBedAction = async (action: () => void) => {
    await act(async () => {
      action();
      await Promise.resolve();
    });
  };

  const createMockPatient = (bedId: string, overrides: Partial<PatientData> = {}): PatientData => ({
    bedId,
    patientName: 'Test Patient',
    rut: '12.345.678-9',
    age: '45',
    pathology: 'Test Diagnosis',
    specialty: Specialty.MEDICINA,
    status: PatientStatus.ESTABLE,
    admissionDate: '2025-01-01',
    hasWristband: true,
    devices: [],
    surgicalComplication: false,
    isUPC: false,
    isBlocked: false,
    bedMode: 'Cama',
    hasCompanionCrib: false,
    ...overrides,
  });

  const createMockRecord = (
    beds: Record<string, PatientData> = {},
    date = '2025-01-01'
  ): DailyRecord => ({
    date,
    beds,
    discharges: [],
    transfers: [],
    lastUpdated: `${date}T00:00:00.000Z`,
    nurses: [],
    activeExtraBeds: [],
    cma: [],
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  describe('updatePatient', () => {
    it('updates a single patient field via patchRecord', () => {
      const patient = createMockPatient('R1');
      const record = createMockRecord({ R1: patient });

      const { result } = renderHook(() => useBedManagement(record, mockPatchRecord));

      act(() => {
        result.current.updatePatient('R1', 'age', '50');
      });

      expect(mockPatchRecord).toHaveBeenCalledWith({
        'beds.R1.age': '50',
      });
    });

    it('logs patient admission when patientName is set for the first time', async () => {
      const emptyPatient = createEmptyPatient('R1');
      const record = createMockRecord({ R1: emptyPatient });

      const { result } = renderHook(() => useBedManagement(record, mockPatchRecord));

      await runBedAction(() => result.current.updatePatient('R1', 'patientName', 'New Name'));

      expect(mockAuditContextValue.logPatientAdmission).toHaveBeenCalled();
    });

    it('logs PATIENT_MODIFIED when patientName changes', async () => {
      const patient = createMockPatient('R1', { patientName: 'Old Name' });
      const record = createMockRecord({ R1: patient });

      const { result } = renderHook(() => useBedManagement(record, mockPatchRecord));

      await runBedAction(() => result.current.updatePatient('R1', 'patientName', 'New Name'));

      expect(mockAuditContextValue.logDebouncedEvent).toHaveBeenCalledWith(
        'PATIENT_MODIFIED',
        'patient',
        'R1',
        expect.objectContaining({ patientName: 'New Name' }),
        patient.rut,
        record.date,
        undefined,
        PATIENT_CLINICAL_AUDIT_DEBOUNCE_MS
      );
    });

    it('logs PATIENT_MODIFIED for critical fields', async () => {
      const patient = createMockPatient('R1');
      const record = createMockRecord({ R1: patient });

      const { result } = renderHook(() => useBedManagement(record, mockPatchRecord));

      await runBedAction(() => result.current.updatePatient('R1', 'status', PatientStatus.GRAVE));

      expect(mockAuditContextValue.logDebouncedEvent).toHaveBeenCalledWith(
        'PATIENT_MODIFIED',
        'patient',
        'R1',
        expect.objectContaining({
          changes: expect.objectContaining({
            status: expect.objectContaining({
              old: PatientStatus.ESTABLE,
              new: PatientStatus.GRAVE,
            }),
          }),
        }),
        patient.rut,
        record.date,
        undefined,
        PATIENT_CLINICAL_AUDIT_DEBOUNCE_MS
      );
    });

    it('logs PATIENT_MODIFIED when devices change', async () => {
      const patient = createMockPatient('R1', {
        deviceDetails: { VMI: { installationDate: '2025-01-01' } },
      });
      const record = createMockRecord({ R1: patient });

      const { result } = renderHook(() => useBedManagement(record, mockPatchRecord));

      await runBedAction(() =>
        result.current.updatePatient('R1', 'deviceDetails', {
          VMI: { installationDate: '2025-01-01' },
          CVC: { installationDate: '2025-01-02' },
        })
      );

      expect(mockAuditContextValue.logDebouncedEvent).toHaveBeenCalled();
    });

    it('handles validation failure', () => {
      const patient = createMockPatient('R1');
      const record = createMockRecord({ R1: patient });
      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const { result } = renderHook(() => useBedManagement(record, mockPatchRecord));

      act(() => {
        result.current.updatePatient('R1', 'admissionDate', '2099-01-01');
      });

      expect(mockPatchRecord).not.toHaveBeenCalled();
      expect(consoleSpy).toHaveBeenCalled();
      consoleSpy.mockRestore();
    });

    it('updates multiple patient fields', async () => {
      const patient = createMockPatient('R1');
      const record = createMockRecord({ R1: patient });

      const { result } = renderHook(() => useBedManagement(record, mockPatchRecord));

      await act(async () => {
        result.current.updatePatientMultiple('R1', {
          age: '50',
          pathology: 'New Diagnosis',
        });
      });

      // Un guardado que mezcla campos estructurales y clínicos se divide en dos
      // comandos secuenciales (la separación enforced rechaza el patch mezclado).
      expect(mockPatchRecord).toHaveBeenNthCalledWith(1, {
        'beds.R1.age': '50',
      });
      expect(mockPatchRecord).toHaveBeenNthCalledWith(2, {
        'beds.R1.pathology': 'New Diagnosis',
        'beds.R1.diagnosisManualOverride': true,
        'beds.R1.diagnosisManualOverrideBase': { pathology: patient.pathology },
      });
    });

    it('does not append gineco cleanup fields when updating only medical handoff fields', () => {
      const patient = createMockPatient('R1', {
        specialty: 'Med Interna' as PatientData['specialty'],
        ginecobstetriciaType: 'Obstétrica' as PatientData['ginecobstetriciaType'],
        deliveryRoute: 'Cesárea' as PatientData['deliveryRoute'],
      });
      const record = createMockRecord({ R1: patient });

      const { result } = renderHook(() => useBedManagement(record, mockPatchRecord));

      act(() => {
        result.current.updatePatientMultiple('R1', {
          medicalHandoffNote: 'Evolución especialista',
          medicalHandoffEntries: [
            {
              id: 'entry-1',
              specialty: 'Med Interna',
              note: 'Evolución especialista',
            },
          ] as PatientData['medicalHandoffEntries'],
        });
      });

      expect(mockPatchRecord).toHaveBeenCalledWith({
        'beds.R1.medicalHandoffNote': 'Evolución especialista',
        'beds.R1.medicalHandoffEntries': [
          {
            id: 'entry-1',
            specialty: 'Med Interna',
            note: 'Evolución especialista',
          },
        ],
      });
    });
  });

  describe('clinical crib helpers', () => {
    it('creates the newborn as its own person: no maternal RUN and its own episode (ID-03)', () => {
      const record = createMockRecord({
        R1: createMockPatient('R1', { clinicalEpisodeId: 'ep_mother' }),
      });
      const { result } = renderHook(() => useBedManagement(record, mockPatchRecord));

      act(() => {
        result.current.updateClinicalCrib('R1', 'create');
      });

      expect(mockPatchRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          'beds.R1.clinicalCrib': expect.objectContaining({
            bedMode: 'Cuna',
            patientName: 'RN de Test Patient',
            identityStatus: 'provisional',
            rut: '',
            clinicalEpisodeId: expect.stringMatching(/^ep_/),
          }),
        }),
        expect.objectContaining({ clinicalCribCreate: expect.objectContaining({ bedId: 'R1' }) })
      );
      const crib = vi.mocked(mockPatchRecord).mock.calls[0][0][
        'beds.R1.clinicalCrib'
      ] as PatientData;
      expect(crib.clinicalEpisodeId).not.toBe('ep_mother');
    });

    it('updates multiple clinical crib fields', () => {
      const patient = createMockPatient('R1', {
        clinicalCrib: { patientName: 'Baby', rut: '1-1', bedMode: 'Cuna' } as PatientData,
      });
      const record = createMockRecord({ R1: patient });

      const { result } = renderHook(() => useBedManagement(record, mockPatchRecord));

      act(() => {
        result.current.updateClinicalCribMultiple('R1', {
          patientName: 'New Baby Name',
          age: '1',
        });
      });

      expect(mockPatchRecord).toHaveBeenCalledWith({
        'beds.R1.clinicalCrib.patientName': 'New Baby Name',
        'beds.R1.clinicalCrib.age': '1',
      });
    });

    it('handles updateClinicalCrib remove with confirmed crib authority', async () => {
      const patient = createMockPatient('R1', {
        clinicalCrib: { patientName: 'Baby', rut: '1-1' } as PatientData,
      });
      const record = createMockRecord({ R1: patient });
      const { result } = renderHook(() => useBedManagement(record, mockPatchRecord));

      await act(async () => {
        await result.current.updateClinicalCrib('R1', 'remove', undefined, record.lastUpdated, {
          patientName: 'Baby',
          rut: '1-1',
        });
      });

      expect(mockPatchRecord).toHaveBeenCalledWith(
        { 'beds.R1.clinicalCrib': null },
        {
          consistency: 'remote_confirmed',
          optimisticRemoteConfirmed: true,
          intentionalBedClear: {
            bedId: 'R1',
            target: 'clinicalCrib',
            confirmedLastUpdated: record.lastUpdated,
            confirmedOccupant: {
              patientName: 'Baby',
              rut: '1-1',
            },
          },
        }
      );
    });
  });

  describe('manual identity edits preserve clinical data', () => {
    const createIdentityRecord = () =>
      createMockRecord(
        {
          R1: createMockPatient('R1', {
            patientName: 'Patient A',
            rut: '11.111.111-1',
            documentType: 'RUT',
            clinicalEpisodeId: 'ep_synthetic_1',
            age: '30',
            pathology: 'Old Pathology',
            cie10Code: 'A00',
            cie10Description: 'Old Diagnosis',
            admissionDate: '2026-01-10',
            devices: ['VVP'],
            clinicalEvents: [],
          }),
        },
        '2026-01-18'
      );

    it('keeps diagnosis, specialty, devices and clinicalEpisodeId when correcting RUT or switching to Pasaporte', async () => {
      const record = createIdentityRecord();
      const { result } = renderHook(() => useBedManagement(record, mockPatchRecord));

      await act(async () => {
        result.current.updatePatientMultiple('R1', {
          documentType: 'Pasaporte',
          rut: 'P22222222',
        });
      });

      expect(mockPatchRecord).toHaveBeenCalledTimes(1);
      expect(mockPatchRecord).toHaveBeenCalledWith({
        'beds.R1.documentType': 'Pasaporte',
        'beds.R1.rut': 'P22222222',
        'beds.R1.documentManualOverride': true,
      });
      const [writtenPatch] = mockPatchRecord.mock.calls[0];
      expect(writtenPatch).not.toHaveProperty('beds.R1.pathology');
      expect(writtenPatch).not.toHaveProperty('beds.R1.cie10Code');
      expect(writtenPatch).not.toHaveProperty('beds.R1.cie10Description');
      expect(writtenPatch).not.toHaveProperty('beds.R1.specialty');
      expect(writtenPatch).not.toHaveProperty('beds.R1.devices');
      expect(writtenPatch).not.toHaveProperty('beds.R1.clinicalEpisodeId');
      expect(writtenPatch).not.toHaveProperty('bedTypeOverrides.R1');
    });

    it('cambiar solo el nombre con el MISMO RUT no limpia el diagnóstico (misma persona)', async () => {
      const record = createIdentityRecord();
      const { result } = renderHook(() => useBedManagement(record, mockPatchRecord));

      await act(async () => {
        result.current.updatePatient('R1', 'patientName', 'Different Patient');
      });

      expect(mockPatchRecord).toHaveBeenCalledTimes(1);
      expect(mockPatchRecord).toHaveBeenCalledWith({
        'beds.R1.patientName': 'Different Patient',
      });
      for (const call of mockPatchRecord.mock.calls) {
        expect(call[0]).not.toHaveProperty('beds.R1.pathology');
        expect(call[0]).not.toHaveProperty('beds.R1.clinicalEvents');
        expect(call[0]).not.toHaveProperty('bedTypeOverrides.R1');
      }
    });

    it.each(['updatePatientMultiple', 'updateClinicalCribMultiple'] as const)(
      'rejects all fields of %s when one cannot be saved',
      async method => {
        const record = createIdentityRecord();
        record.beds.R1.clinicalCrib = createMockPatient('R1', { bedMode: 'Cuna' });
        const { result } = renderHook(() => useBedManagement(record, mockPatchRecord));

        await expect(
          result.current[method]('R1', { age: '1', admissionDate: '2999-01-01' })
        ).resolves.toBe(false);
        expect(mockPatchRecord).not.toHaveBeenCalled();
      }
    );

    it('does not reformat unedited names when a form resends the census identity', async () => {
      const record = createIdentityRecord();
      const bed = record.beds.R1;
      bed.patientName = 'ANA DEL MAR';
      bed.clinicalCrib = createMockPatient('R1', {
        bedMode: 'Cuna',
        patientName: 'RN DEL MAR',
      });
      const { result } = renderHook(() => useBedManagement(record, mockPatchRecord));

      await expect(
        result.current.updatePatientMultiple('R1', { patientName: bed.patientName })
      ).resolves.toBe(true);
      await expect(
        result.current.updateClinicalCribMultiple('R1', {
          patientName: bed.clinicalCrib.patientName,
        })
      ).resolves.toBe(true);
      expect(mockPatchRecord).not.toHaveBeenCalled();
    });

    it('uses the crib document type and skips unchanged single fields', async () => {
      const record = createIdentityRecord();
      record.beds.R1.clinicalCrib = createMockPatient('R1', {
        bedMode: 'Cuna',
        documentType: 'Pasaporte',
        rut: 'P1',
        age: '1',
      });
      const { result } = renderHook(() => useBedManagement(record, mockPatchRecord));

      await act(async () => {
        result.current.updateClinicalCrib('R1', 'age', '1');
        result.current.updateClinicalCrib('R1', 'admissionDate', '2999-01-01');
        result.current.updateClinicalCrib('R1', 'rut', ' 123456785 ');
      });

      expect(mockPatchRecord).toHaveBeenCalledTimes(1);
      expect(mockPatchRecord).toHaveBeenCalledWith(
        expect.objectContaining({ 'beds.R1.clinicalCrib.rut': '123456785' })
      );
    });
  });
});
