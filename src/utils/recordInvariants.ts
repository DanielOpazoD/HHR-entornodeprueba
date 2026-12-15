import type { DailyRecordBedLayoutState } from '@/types/domain/dailyRecordSlices';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import { BEDS, EXTRA_BEDS } from '@/constants/beds';
import { createEmptyPatient } from '@/domain/patient/patientFactory';

const extraBedIds = new Set(EXTRA_BEDS.map(bed => bed.id));

export const normalizeDailyRecordInvariants = <T extends DailyRecordBedLayoutState>(
  record: T
): { record: T; patches: DailyRecordPatch } => {
  const patches: DailyRecordPatch = {};

  const updatedBeds = record.beds ? { ...record.beds } : {};
  let bedsModified = !record.beds;

  // Ensure all standard beds exist
  BEDS.forEach(bed => {
    if (!updatedBeds[bed.id]) {
      const empty = createEmptyPatient(bed.id);
      updatedBeds[bed.id] = empty;
      patches[`beds.${bed.id}`] = empty;
      bedsModified = true;
    }
  });

  // Copy only patients whose bed or crib needs a correction.
  Object.entries(updatedBeds).forEach(([bedId, patient]) => {
    if (!patient) return;

    const crib = patient.clinicalCrib;
    const fixCrib = crib && crib.bedId !== bedId;
    if (patient.bedId === bedId && !fixCrib) return;

    const updatedPatient = { ...patient, bedId };
    if (patient.bedId !== bedId) patches[`beds.${bedId}.bedId`] = bedId;
    if (fixCrib) {
      updatedPatient.clinicalCrib = { ...crib, bedId };
      patches[`beds.${bedId}.clinicalCrib.bedId`] = bedId;
    }
    updatedBeds[bedId] = updatedPatient;
    bedsModified = true;
  });

  // Validate extra beds
  let updatedActiveExtraBeds = record.activeExtraBeds;
  let extraBedsModified = false;

  if (Array.isArray(record.activeExtraBeds)) {
    const filtered = record.activeExtraBeds.filter(id => extraBedIds.has(id));
    if (filtered.length !== record.activeExtraBeds.length) {
      updatedActiveExtraBeds = filtered;
      patches['activeExtraBeds'] = filtered;
      extraBedsModified = true;
    }
  } else if (record.activeExtraBeds) {
    updatedActiveExtraBeds = [];
    patches['activeExtraBeds'] = [];
    extraBedsModified = true;
  }

  if (!bedsModified && !extraBedsModified) {
    return { record, patches };
  }

  return {
    record: {
      ...record,
      beds: updatedBeds,
      activeExtraBeds: updatedActiveExtraBeds,
    } as T,
    patches,
  };
};
