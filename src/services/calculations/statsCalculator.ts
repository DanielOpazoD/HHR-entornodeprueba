import { BEDS, HOSPITAL_CAPACITY } from '@/constants/beds';
import type { PatientData } from '@/types/domain/patient';

export interface CensusStatistics {
  occupiedBeds: number;
  occupiedCribs: number; // Nested patients only
  clinicalCribsCount: number; // Occupied independent and nested cribs
  companionCribs: number; // Legacy healthy newborns
  totalCribsUsed: number; // Includes empty positions configured as cribs
  totalHospitalized: number; // All census patients, regardless of location
  blockedBeds: number;
  serviceCapacity: number;
  availableCapacity: number;
}

export const calculateStats = (beds: Record<string, PatientData>): CensusStatistics => {
  let occupiedBeds = 0;
  let blockedBeds = 0;
  let mainPatients = 0;
  let independentCribs = 0;
  let occupiedIndependentCribs = 0;
  let occupiedCribs = 0;
  let companionCribs = 0;

  for (const bed of BEDS) {
    const data = beds[bed.id];
    if (!data) continue;

    // UEA and virtual CMA locations keep patients in the census without using a ward bed.
    const countsAsBed = bed.activationMode !== 'occupied';
    if (data.isBlocked) {
      if (countsAsBed) blockedBeds++;
      continue;
    }

    const hasPatient = Boolean(data.patientName?.trim());
    if (hasPatient) mainPatients++;
    if (data.bedMode === 'Cuna') {
      independentCribs++;
      if (hasPatient) occupiedIndependentCribs++;
    } else if (countsAsBed && hasPatient) {
      occupiedBeds++;
    }

    if (data.clinicalCrib?.patientName?.trim()) {
      occupiedCribs++;
    } else if (data.hasCompanionCrib) {
      companionCribs++;
    }
  }

  return {
    occupiedBeds,
    occupiedCribs,
    clinicalCribsCount: occupiedIndependentCribs + occupiedCribs,
    companionCribs,
    totalCribsUsed: independentCribs + occupiedCribs + companionCribs,
    totalHospitalized: mainPatients + occupiedCribs,
    blockedBeds,
    serviceCapacity: HOSPITAL_CAPACITY,
    availableCapacity: HOSPITAL_CAPACITY - blockedBeds - occupiedBeds,
  };
};
