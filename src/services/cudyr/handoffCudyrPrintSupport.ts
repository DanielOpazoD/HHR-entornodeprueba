import { getCategorization, getCategoryColor } from '@/services/cudyr/CudyrScoreUtils';
import { buildDailyCudyrSummary } from '@/services/cudyr/cudyrSummary';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { CudyrScore } from '@/types/domain/cudyr';
import { resolveNightShiftNurses } from '@/services/staff/dailyRecordStaffing';
import { isCudyrBedPatientEligible } from '@/domain/cudyr/cudyrEligibility';
import {
  type CudyrPatient,
  resolveValidImportedCudyrCategory,
} from '@/domain/evaluationScales/importedCudyr';

export const buildCudyrPrintMetrics = (record: DailyRecord | null) => {
  if (!record) {
    return { occupied: 0, categorized: 0, index: 0 };
  }

  const summary = buildDailyCudyrSummary(record);
  const occupied = summary.occupiedCount;
  const categorized = summary.categorizedCount;

  const index = occupied > 0 ? Math.round((categorized / occupied) * 100) : 0;
  return { occupied, categorized, index };
};

export const resolveResponsibleNightNurses = (record: DailyRecord) =>
  resolveNightShiftNurses(record).filter(nurse => nurse && nurse.trim() !== '');

export const resolveHandoffCudyrPrintDisplay = (
  recordDate: string,
  patient?:
    | (CudyrPatient & {
        bedId?: string;
        bedMode?: string;
        location?: string;
        patientName?: string;
        admissionDate?: string;
        admissionTime?: string;
        isBlocked?: boolean;
        cudyr?: Partial<CudyrScore>;
      })
    | null,
  options?: { bedId?: string; isClinicalCrib?: boolean }
) => {
  const isEligible = isCudyrBedPatientEligible(recordDate, patient, options);
  const importedCategory = resolveValidImportedCudyrCategory(patient, recordDate);
  const hasValidImportedCudyr = Boolean(importedCategory);
  const visibleScores = isEligible && !hasValidImportedCudyr ? patient?.cudyr : undefined;
  const manualCategorization = getCategorization(visibleScores as CudyrScore | undefined);
  const categorization = importedCategory
    ? {
        ...manualCategorization,
        finalCat: importedCategory,
        riskCat: importedCategory.charAt(0),
        depCat: importedCategory.charAt(1),
        badgeColor: getCategoryColor(importedCategory.charAt(0)),
        isCategorized: true,
      }
    : manualCategorization;

  return {
    isEligible,
    hasValidImportedCudyr,
    visibleScores,
    categorization,
  };
};
