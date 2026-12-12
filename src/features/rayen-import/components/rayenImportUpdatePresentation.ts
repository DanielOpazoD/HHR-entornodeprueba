import type { PatientData } from '@/types/domain/patient';
import type { UpdateEntry } from '../contracts/censusImportDiff';

/** An attached newborn may arrive as a change to the mother's bed, not a standalone admission. */
export const summarizePatientUpdates = (updates: readonly UpdateEntry[]) => {
  const cribPlacements: { bedId: string; patientName: string }[] = [];
  let count = 0;
  for (const entry of updates) {
    const crib = entry.changes.find(change => change.field === 'clinicalCrib');
    const before = crib?.from as PatientData | undefined;
    const after = crib?.to as PatientData | undefined;
    if (
      after?.patientName?.trim() &&
      (!before?.patientName?.trim() ||
        (before.clinicalEpisodeId &&
          after.clinicalEpisodeId &&
          before.clinicalEpisodeId !== after.clinicalEpisodeId))
    ) {
      cribPlacements.push({ bedId: entry.bedId, patientName: after.patientName });
    } else {
      count++;
    }
  }
  return { count, cribPlacements };
};
