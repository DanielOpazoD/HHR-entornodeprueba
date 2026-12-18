import { describe, it, expect } from 'vitest';
import { calculateStats } from '@/services/calculations/statsCalculator';
import type { PatientData } from '@/types/domain/patient';
import { PatientStatus, Specialty } from '@/types/domain/patientClassification';
import { BEDS, HOSPITAL_CAPACITY, REGULAR_BEDS } from '@/constants/beds';
import { EMPTY_PATIENT } from '@/constants/patient';

describe('statsCalculator', () => {
  const createEmptyBeds = (): Record<string, PatientData> => ({});

  it('retains CMA and UEA patients without counting their locations as hospital beds', () => {
    const beds = Object.fromEntries(
      REGULAR_BEDS.slice(0, 17).map(bed => [
        bed.id,
        { ...EMPTY_PATIENT, bedId: bed.id, patientName: `Paciente ${bed.id}` },
      ])
    );
    for (const bedId of ['CMA_NEO1', 'BOX1', 'BOX4']) {
      beds[bedId] = { ...EMPTY_PATIENT, bedId, patientName: `Paciente ${bedId}` };
    }
    const stats = calculateStats(beds);
    expect(stats.occupiedBeds).toBe(17);
    expect(stats.totalHospitalized).toBe(20);
    expect(stats.serviceCapacity).toBe(18);
    expect(stats.availableCapacity).toBe(1);
  });

  it('ignores blocked UEA and administrative places when calculating capacity', () => {
    const stats = calculateStats({
      BOX2: { ...EMPTY_PATIENT, bedId: 'BOX2', isBlocked: true },
      CMA_R1: { ...EMPTY_PATIENT, bedId: 'CMA_R1', isBlocked: true },
      R1: { ...EMPTY_PATIENT, bedId: 'R1', isBlocked: true },
    });
    expect(stats.blockedBeds).toBe(1);
    expect(stats.availableCapacity).toBe(HOSPITAL_CAPACITY - 1);
  });

  it('should calculate empty hospital stats', () => {
    const stats = calculateStats(createEmptyBeds());
    expect(stats.occupiedBeds).toBe(0);
    expect(stats.totalHospitalized).toBe(0);
    expect(stats.serviceCapacity).toBe(HOSPITAL_CAPACITY);
    expect(stats.availableCapacity).toBe(HOSPITAL_CAPACITY);
  });

  it('should return zero stats for empty canonical bed map', () => {
    const beds: Record<string, PatientData> = {};
    BEDS.forEach(bed => {
      beds[bed.id] = {
        bedId: bed.id,
        isBlocked: false,
        bedMode: 'Cama',
        hasCompanionCrib: false,
        patientName: '',
        rut: '',
        age: '',
        pathology: '',
        specialty: Specialty.MEDICINA,
        status: PatientStatus.ESTABLE,
        admissionDate: '2025-01-01',
        hasWristband: false,
        devices: [],
        surgicalComplication: false,
        isUPC: false,
      };
    });

    const stats = calculateStats(beds);

    expect(stats.occupiedBeds).toBe(0);
    expect(stats.occupiedCribs).toBe(0);
    expect(stats.totalHospitalized).toBe(0);
    expect(stats.blockedBeds).toBe(0);
    expect(stats.companionCribs).toBe(0);
    expect(stats.clinicalCribsCount).toBe(0);
  });

  it('should count occupied beds and blocked beds', () => {
    const beds: Record<string, PatientData> = {
      R1: {
        ...EMPTY_PATIENT,
        bedId: 'R1',
        patientName: 'John',
        isBlocked: false,
        bedMode: 'Cama',
        status: PatientStatus.ESTABLE,
        specialty: Specialty.MEDICINA,
      },
      R2: {
        ...EMPTY_PATIENT,
        bedId: 'R2',
        patientName: '',
        isBlocked: true,
        bedMode: 'Cama',
      },
    };
    const stats = calculateStats(beds);
    expect(stats.occupiedBeds).toBe(1);
    expect(stats.blockedBeds).toBe(1);
    expect(stats.availableCapacity).toBe(HOSPITAL_CAPACITY - 1 - 1);
  });

  it('should handle Cuna mode and nested clinical cribs', () => {
    const beds: Record<string, PatientData> = {
      R1: {
        ...EMPTY_PATIENT,
        bedId: 'R1',
        patientName: 'Mother',
        bedMode: 'Cama',
        clinicalCrib: { ...EMPTY_PATIENT, bedId: 'R1-crib', patientName: 'Baby' },
        hasCompanionCrib: true,
      },
      R2: {
        ...EMPTY_PATIENT,
        bedId: 'R2',
        patientName: 'RN Solo',
        bedMode: 'Cuna',
      },
      R3: {
        ...EMPTY_PATIENT,
        bedId: 'R3',
        patientName: 'Mother 2',
        bedMode: 'Cama',
        hasCompanionCrib: true,
      },
    };
    const stats = calculateStats(beds);

    // R1: 1 Bed + 1 Nested Crib
    // R2: 1 independent crib
    // R3: the legacy flag remains visible until stored records are migrated.
    // R1 is not double-counted because it already has a real nested clinical crib.

    expect(stats.occupiedBeds).toBe(2);
    expect(stats.availableCapacity).toBe(HOSPITAL_CAPACITY - 2);
    expect(stats.occupiedCribs).toBe(1);
    expect(stats.totalHospitalized).toBe(4);
    expect(stats.clinicalCribsCount).toBe(2); // R1 nested + R2 main
    expect(stats.companionCribs).toBe(1);
    expect(stats.totalCribsUsed).toBe(3); // R1 nested + R2 main + R3 legacy
  });

  it('should count empty beds in Cuna mode as crib usage', () => {
    const beds: Record<string, PatientData> = {
      R1: { ...EMPTY_PATIENT, bedId: 'R1', patientName: '', bedMode: 'Cuna' },
    };
    const stats = calculateStats(beds);
    expect(stats.occupiedBeds).toBe(0);
    expect(stats.totalCribsUsed).toBe(1);
  });
});
