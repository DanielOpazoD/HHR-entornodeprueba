import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PatientData } from '@/types/domain/patient';
import { Specialty } from '@/types/domain/patientClassification';
import {
  buildCudyr,
  buildPatient,
  firestoreMock,
  indexedDbFacadeMock,
  mockDate,
  mockRecord,
  Repository,
  resetDailyRecordRepositoryLifecycleState,
} from '@/tests/services/repositories/DailyRecordRepository.lifecycle-support';

describe('DailyRecordRepository initialization and bootstrap flows', () => {
  beforeEach(() => {
    resetDailyRecordRepositoryLifecycleState();
  });

  it('returns existing record if initializeDay finds one', async () => {
    indexedDbFacadeMock.getRecordForDateStrict.mockResolvedValue(mockRecord);
    const result = await Repository.initializeDay(mockDate);
    expect(result).toMatchObject({
      ...mockRecord,
      beds: expect.any(Object),
    });
  });

  it('creates new record and copies from previous day if available', async () => {
    const prevRecord = {
      ...mockRecord,
      date: '2024-12-31',
      nursesNightShift: ['Nurse A', 'Nurse B'],
      handoffNightReceives: ['Receiver A', 'Receiver B'],
      handoffSharedChecklist: {
        crashCartReviewDate: '2024-12-30',
        crashCartCode: '00123456',
      },
      beds: { R1: buildPatient({ patientName: 'Patient X', admissionDate: '2024-12-30' }) },
    };

    indexedDbFacadeMock.getRecordForDateStrict.mockImplementation(async date =>
      date === '2024-12-31' ? prevRecord : null
    );
    firestoreMock.getRecordFromFirestore.mockResolvedValueOnce(null);

    const result = await Repository.initializeDay(mockDate, '2024-12-31');

    expect(result.date).toBe(mockDate);
    expect(result.nursesDayShift).toEqual(['', '']);
    expect(result.beds.R1.patientName).toBe('Patient X');
    expect(result.handoffSharedChecklist).toEqual(prevRecord.handoffSharedChecklist);
    expect(result.handoffSharedChecklist).not.toBe(prevRecord.handoffSharedChecklist);
  });

  it('returns semantic initialization outcome through initializeDayDetailed', async () => {
    const prevRecord = {
      ...mockRecord,
      date: '2024-12-31',
      beds: {
        R1: buildPatient({
          patientName: 'Paciente legacy',
          status: 'ESTADO_INVALIDO',
        } as unknown as Partial<PatientData>),
      },
    };

    indexedDbFacadeMock.getRecordForDateStrict.mockImplementation(async date => {
      if (date === mockDate) return null;
      if (date === '2024-12-31') return prevRecord;
      return null;
    });

    const result = await Repository.initializeDayDetailed(mockDate, '2024-12-31');

    expect(result.outcome).toBe('repaired');
    expect(result.sourceMigrationRulesApplied.length).toBeGreaterThan(0);
  });

  it('falls back to firestore during initialization if not found locally', async () => {
    indexedDbFacadeMock.getRecordForDateStrict.mockResolvedValueOnce(null);
    firestoreMock.getRecordFromFirestore.mockResolvedValueOnce(mockRecord);

    const result = await Repository.initializeDay(mockDate);
    expect(result).toMatchObject({
      ...mockRecord,
      beds: expect.any(Object),
    });
    expect(indexedDbFacadeMock.saveRecord).not.toHaveBeenCalled();
  });

  it('does not enrich an existing remote day from the copy source', async () => {
    const copySourceRecord = {
      ...mockRecord,
      date: '2024-12-31',
      beds: {
        R1: buildPatient({
          bedId: 'R1',
          patientName: 'Paciente remoto',
          cie10Code: 'I48.0',
          cie10Description: 'Fibrilacion auricular',
        }),
      },
    };
    const remoteRecord = {
      ...mockRecord,
      date: mockDate,
      beds: {
        R1: buildPatient({
          bedId: 'R1',
          patientName: 'Paciente remoto',
          cie10Code: undefined,
          cie10Description: undefined,
        }),
      },
    };

    indexedDbFacadeMock.getRecordForDateStrict.mockImplementation(async date =>
      date === '2024-12-31' ? copySourceRecord : null
    );
    let mockDateFetchCount = 0;
    firestoreMock.getRecordFromFirestore.mockImplementation(async date => {
      if (date === '2024-12-31') return null;
      if (date === mockDate) {
        mockDateFetchCount += 1;
        return mockDateFetchCount >= 2 ? remoteRecord : null;
      }
      return null;
    });

    const result = await Repository.initializeDay(mockDate, '2024-12-31');

    expect(result.beds.R1.cie10Code).toBeUndefined();
    expect(result.beds.R1.cie10Description).toBeUndefined();
    expect(indexedDbFacadeMock.saveRecord).not.toHaveBeenCalled();
  });

  it('creates a fresh record when Firestore has no record', async () => {
    indexedDbFacadeMock.getRecordForDateStrict.mockResolvedValueOnce(null);
    firestoreMock.getRecordFromFirestore.mockResolvedValueOnce(null);

    const result = await Repository.initializeDay(mockDate);

    expect(result.date).toBe(mockDate);
    expect(result.beds).toBeDefined();
  });

  it('creates a fresh record if no previous day exists', async () => {
    indexedDbFacadeMock.getRecordForDateStrict.mockResolvedValue(null);
    firestoreMock.getRecordFromFirestore.mockResolvedValue(null);
    indexedDbFacadeMock.getPreviousDayRecord.mockResolvedValue(null);

    const result = await Repository.initializeDay(mockDate);
    expect(result.date).toBe(mockDate);
    expect(result.beds).toBeDefined();
  });

  it('handles firestore errors during initializeDay gracefully', async () => {
    const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    indexedDbFacadeMock.getRecordForDateStrict.mockResolvedValue(null);
    firestoreMock.getRecordFromFirestore.mockRejectedValue(new Error('FS Error'));

    await expect(Repository.initializeDay(mockDate)).rejects.toThrow('FS Error');
    expect(indexedDbFacadeMock.saveRecord).not.toHaveBeenCalled();
    consoleSpy.mockRestore();
  });

  it('resets CUDYR when copying from previous day', async () => {
    const prevRecord = {
      ...mockRecord,
      date: '2024-12-31',
      beds: {
        R1: buildPatient({
          patientName: 'Patient X',
          admissionDate: '2024-12-30',
          cudyr: buildCudyr({ changeClothes: 2 }),
        }),
      },
    };

    indexedDbFacadeMock.getRecordForDateStrict.mockImplementation(async date =>
      date === '2024-12-31' ? prevRecord : null
    );
    firestoreMock.getRecordFromFirestore.mockResolvedValueOnce(null);

    const result = await Repository.initializeDay(mockDate, '2024-12-31');

    expect(result.beds.R1.patientName).toBe('Patient X');
    expect(result.beds.R1.cudyr).toBeUndefined();
  });

  it('rejects invalid date format on initializeDay copyFromDate', async () => {
    await expect(Repository.initializeDay('2026-02-19', '19-02-2026')).rejects.toThrow(
      /Invalid date format/
    );
  });

  it('copies CIE-10 fields and resets CUDYR from previous day', async () => {
    const prevDate = '2026-01-17';
    const nextDate = '2026-01-18';
    const prevRecord = {
      ...mockRecord,
      date: prevDate,
      lastUpdated: `${prevDate}T00:00:00.000Z`,
      beds: {
        R1: buildPatient({
          bedId: 'R1',
          patientName: 'Test Patient',
          rut: '12345678-9',
          age: '30',
          pathology: 'Test Pathology',
          cie10Code: 'A00.0',
          cie10Description: 'Cólera debido a Vibrio cholerae 01, biotipo cholerae',
          admissionDate: '2026-01-10',
          hasWristband: true,
          cudyr: buildCudyr({ changeClothes: 1, mobilization: 1 }),
        }),
      },
    };

    indexedDbFacadeMock.getRecordForDateStrict.mockImplementation(async date =>
      date === prevDate ? prevRecord : null
    );
    firestoreMock.getRecordFromFirestore.mockResolvedValueOnce(null);

    const newRecord = await Repository.initializeDay(nextDate, prevDate);

    const copiedPatient = newRecord.beds.R1;
    expect(copiedPatient).toBeDefined();
    expect(copiedPatient.patientName).toBe('Test Patient');
    expect(copiedPatient.cie10Code).toBe('A00.0');
    expect(copiedPatient.cie10Description).toBe(
      'Cólera debido a Vibrio cholerae 01, biotipo cholerae'
    );
    expect(copiedPatient.cudyr).toBeUndefined();
  });

  it('copies CIE-10 fields and resets CUDYR for nested clinical cribs', async () => {
    const prevDate = '2026-01-17';
    const nextDate = '2026-01-18';
    const prevRecord = {
      ...mockRecord,
      date: prevDate,
      lastUpdated: `${prevDate}T00:00:00.000Z`,
      beds: {
        R2: buildPatient({
          bedId: 'R2',
          patientName: 'Mother',
          rut: '12345678-9',
          age: '25',
          pathology: 'Postpartum',
          specialty: Specialty.GINECOBSTETRICIA,
          admissionDate: '2026-01-15',
          hasWristband: true,
          cudyr: buildCudyr({ changeClothes: 2, mobilization: 2 }),
          clinicalCrib: buildPatient({
            bedId: 'R2',
            bedMode: 'Cuna',
            patientName: 'Sick Baby',
            rut: '23456789-0',
            age: '0',
            pathology: 'Neonatal Jaundice',
            cie10Code: 'P55',
            cie10Description: 'Enfermedad hemolítica del recién nacido',
            specialty: Specialty.PEDIATRIA,
            admissionDate: '2026-01-15',
            hasWristband: true,
            cudyr: buildCudyr({ changeClothes: 1, mobilization: 1 }),
          }),
        }),
      },
    };

    indexedDbFacadeMock.getRecordForDateStrict.mockImplementation(async date =>
      date === prevDate ? prevRecord : null
    );
    firestoreMock.getRecordFromFirestore.mockResolvedValueOnce(null);

    const newRecord = await Repository.initializeDay(nextDate, prevDate);

    const copiedParent = newRecord.beds.R2;
    expect(copiedParent).toBeDefined();
    const copiedCrib = copiedParent.clinicalCrib;
    expect(copiedCrib).toBeDefined();
    expect(copiedCrib?.patientName).toBe('Sick Baby');
    expect(copiedCrib?.cie10Code).toBe('P55');
    expect(copiedCrib?.cie10Description).toBe('Enfermedad hemolítica del recién nacido');
    expect(copiedParent.cudyr).toBeUndefined();
    expect(copiedCrib?.cudyr).toBeUndefined();
  });
});
