import type { CudyrSupplementMatrix } from '@/types/domain/cudyrSupplement';
import type { ArchivedCudyrSupplement } from '@/services/cudyr/cudyrSupplementService';
import { calendarStampInClinicalTimeZone } from '@/utils/clinicalTimeZone';
import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';

/** One-based positions shared by source annotations and export validation. */
export const CUDYR_SOURCE_COLUMNS = {
  exclusion: 4,
  admission: 6,
  firstDay: 9,
} as const;

export interface CudyrSourceSheet {
  month: string;
  reportId?: string;
  /** Export-only aliases for the same verified source binary; never persisted to HHR. */
  equivalentReportIds?: string[];
  file: ArchivedCudyrSupplement['file'];
  matrix: CudyrSupplementMatrix & {
    merges: string[];
    widths: Array<number | undefined>;
    heights: Array<number | undefined>;
    formats: Record<string, string>;
  };
}

/**
 * Full year and 24-hour clock, always in Rapa Nui, independently of the browser locale.
 * Calendar-only dates are labels: never convert them through UTC or shift the census day.
 */
export const cudyrExcelMoment = (value: string) => {
  if (!value) return 'No informado';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return formatDateDDMMYYYY(value);
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  const stamp = calendarStampInClinicalTimeZone(date);
  return `${formatDateDDMMYYYY(stamp.iso)} ${stamp.hhmm}`;
};

/** Only for explanatory date text, never identifiers, patient data or original category values. */
export const cudyrExcelDateText = (value: string) =>
  value
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, formatDateDDMMYYYY)
    .replace(/\b(\d{2})\/(\d{2})\/(\d{4})\b/g, '$1-$2-$3');
