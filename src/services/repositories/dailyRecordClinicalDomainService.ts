import type { PatientData } from '@/types/domain/patient';

import { BEDS } from '@/constants/beds';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';

import { clonePatient, createEmptyPatient } from '@/domain/patient/patientFactory';
import { parsePatientDataWithDefaults } from '@/schemas/zodSchemas';
import {
  inheritPatientHandoffNotes,
  inheritPatientMedicalHandoff,
} from '@/services/repositories/dailyRecordHandoffDomainService';
import { normalizePatientUpcForBed } from '@/shared/census/upcBedPolicy';
import { RAYEN_OWNED_CLINICAL_FIELDS } from '@/types/domain/rayenClinicalFields';

const hasCarryoverIdentity = (patient: PatientData): boolean =>
  Boolean((patient.patientName?.trim() || patient.rut?.trim()) && patient.admissionDate?.trim());

const resetCarryoverCudyr = (patient: PatientData): void => {
  patient.cudyr = undefined;
  if (patient.clinicalCrib) {
    patient.clinicalCrib.cudyr = undefined;
  }
};

const resetCarryoverRayenClinicalFields = (patient: PatientData): void => {
  RAYEN_OWNED_CLINICAL_FIELDS.forEach(field => {
    if (field === 'devices') {
      patient.devices = [];
      return;
    }
    delete patient[field];
  });

  if (patient.clinicalCrib) {
    resetCarryoverRayenClinicalFields(patient.clinicalCrib);
  }
};

const shouldClonePreviousPatient = (prevPatient: PatientData): boolean =>
  Boolean(prevPatient.isBlocked || hasCarryoverIdentity(prevPatient));

export const preparePatientForCarryover = (
  sourcePatient: PatientData,
  targetBedId = sourcePatient.bedId
): PatientData => {
  const clonedPatient = parsePatientDataWithDefaults(clonePatient(sourcePatient), targetBedId);
  resetCarryoverCudyr(clonedPatient);
  resetCarryoverRayenClinicalFields(clonedPatient);
  inheritPatientHandoffNotes(clonedPatient, sourcePatient);
  inheritPatientMedicalHandoff(clonedPatient, sourcePatient);

  if (clonedPatient.clinicalCrib && sourcePatient.clinicalCrib) {
    inheritPatientHandoffNotes(clonedPatient.clinicalCrib, sourcePatient.clinicalCrib);
    inheritPatientMedicalHandoff(clonedPatient.clinicalCrib, sourcePatient.clinicalCrib);
  }

  return normalizePatientUpcForBed(clonedPatient, targetBedId);
};

export const buildEmptyClinicalBeds = (): Record<string, PatientData> => {
  const initialBeds: Record<string, PatientData> = {};
  BEDS.forEach(bed => {
    initialBeds[bed.id] = createEmptyPatient(bed.id);
  });
  return initialBeds;
};

export const buildClinicalBedsFromPreviousRecord = (
  initialBeds: Record<string, PatientData>,
  prevRecord: DailyRecord
): Record<string, PatientData> => {
  const nextBeds = { ...initialBeds };

  BEDS.forEach(bed => {
    const prevPatient = prevRecord.beds[bed.id];
    if (!prevPatient) return;

    if (shouldClonePreviousPatient(prevPatient)) {
      nextBeds[bed.id] = preparePatientForCarryover(prevPatient);
    } else {
      const currentBed = nextBeds[bed.id];
      if (currentBed) {
        currentBed.bedMode = prevPatient.bedMode || currentBed.bedMode;
        currentBed.hasCompanionCrib = prevPatient.hasCompanionCrib || false;
      }
    }

    const targetBed = nextBeds[bed.id];
    if (prevPatient.location && bed.isExtra && targetBed) {
      targetBed.location = prevPatient.location;
    }
  });

  return nextBeds;
};

// Admission checks and master sync both require a name and a document.
// A crib can qualify independently of its parent.
export const collectIdentifiedPatients = (record: DailyRecord) => {
  const entries: { path: string; patient: PatientData }[] = [];
  const add = (path: string, patient?: PatientData) => {
    if (patient?.patientName?.trim() && patient.rut?.trim()) entries.push({ path, patient });
  };
  for (const [id, patient] of Object.entries(record.beds ?? {})) {
    add(`beds.${id}`, patient);
    if (patient.clinicalCrib) add(`beds.${id}.clinicalCrib`, patient.clinicalCrib);
  }
  return entries;
};

const CLINICAL_EVENT_PATH = /^beds\.([^.]+)\.(?:clinicalCrib\.)?clinicalEvents(?:\.|$)/;

/** One bed's clinical events alone: written as they come, without structural normalization. */
export const isClinicalEventsOnlyDailyRecordPatch = (patch: DailyRecordPatch): boolean => {
  let bedId: string | undefined;
  let hasEvents = false;
  for (const path of Object.keys(patch)) {
    if (path === 'lastUpdated' || path === 'dateTimestamp') continue;
    if (!path.startsWith('beds.')) return false;
    const [, id, field] = path.split('.');
    if (!id) continue;
    if (bedId && bedId !== id) return false;
    bedId = id;
    if (field === undefined) continue;
    if (!CLINICAL_EVENT_PATH.test(path)) return false;
    hasEvents = true;
  }
  return hasEvents;
};
