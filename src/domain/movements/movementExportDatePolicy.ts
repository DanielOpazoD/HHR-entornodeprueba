import type { CMAData, DischargeData, TransferData } from '@/types/domain/movements';
import {
  getActiveCma,
  getActiveDischarges,
  getActiveTransfers,
  getStatisticalDischarges,
} from '@/domain/movements/movementTombstonePolicy';
import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';
import { calendarDateForMovement } from '@/utils/movementCalendarDate';

const ISO_CALENDAR_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_UTC_DAY = 24 * 60 * 60 * 1000;

/**
 * Maximum calendar-day offset allowed when manually editing a movement's date on a census record,
 * and the exact symmetric lookback/lookahead window used by both client and server MINSAL queries
 * so corrected movements are never missed across period boundaries.
 */
export const MOVEMENT_DATE_CORRECTION_WINDOW_DAYS = 14;

/** Validates a real YYYY-MM-DD calendar date (rejects empty strings and impossible days like Feb 31). */
export const isValidIsoCalendarDate = (value?: string | null): boolean => {
  const trimmed = value?.trim();
  if (!trimmed) return false;
  const match = ISO_CALENDAR_DATE_RE.exec(trimmed);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
};

const parseIsoCalendarUtcMs = (value?: string | null): number | null => {
  const trimmed = value?.trim();
  if (!trimmed || !isValidIsoCalendarDate(trimmed)) return null;
  const match = ISO_CALENDAR_DATE_RE.exec(trimmed);
  if (!match) return null;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
};

/** Shifts a valid YYYY-MM-DD date by `deltaDays` in UTC without local-timezone DST drift. */
export const shiftIsoCalendarDate = (isoDate: string, deltaDays: number): string => {
  const utcMs = parseIsoCalendarUtcMs(isoDate);
  if (utcMs === null) return isoDate;
  const shifted = new Date(utcMs + deltaDays * MS_PER_UTC_DAY);
  const year = String(shifted.getUTCFullYear()).padStart(4, '0');
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

/** Checks whether `movementDate` stays within ±`MOVEMENT_DATE_CORRECTION_WINDOW_DAYS` of `recordDate`. */
export const isWithinMovementDateCorrectionWindow = (
  recordDate: string | null | undefined,
  movementDate: string | null | undefined,
  maxDays = MOVEMENT_DATE_CORRECTION_WINDOW_DAYS
): boolean => {
  const recordMs = parseIsoCalendarUtcMs(recordDate);
  const movementMs = parseIsoCalendarUtcMs(movementDate);
  if (recordMs === null || movementMs === null) return false;
  return Math.abs(movementMs - recordMs) <= maxDays * MS_PER_UTC_DAY;
};

/**
 * Whether a discharge or transfer belongs to `recordDate`'s census day for Excel export.
 *
 * - Undated legacy records belong to `recordDate`.
 * - Same calendar date (`movementDate === recordDate`) is included.
 * - Overnight madrugada discharges/transfers on `D+1` (`00:00` up to shift cutoff) remain part of
 *   the `D` clinical shift so night-shift exits are never lost on completed daily sheets.
 * - Any other date (previous days, next-day daytime, or later dates) is excluded from Excel.
 */
export const isDischargeOrTransferIncludedInCensusExportDay = (
  movement: { movementDate?: string; time?: string } | null | undefined,
  recordDate: string | null | undefined
): boolean => {
  const explicitDate = movement?.movementDate?.trim();
  const censusDate = recordDate?.trim();
  if (!explicitDate || !censusDate) return true;
  if (explicitDate === censusDate) return true;
  return explicitDate === calendarDateForMovement(censusDate, movement?.time);
};

/**
 * Whether a CMA (daytime ambulatory hospitalization) record belongs to `recordDate` for Excel export.
 * Undated legacy CMA rows belong to `recordDate`; any explicit date different from `recordDate`
 * excludes the row from that day's exported Excel (local download and automated email).
 */
export const isCmaIncludedInCensusExportDay = (
  movement: { movementDate?: string } | null | undefined,
  recordDate: string | null | undefined
): boolean => {
  const explicitDate = movement?.movementDate?.trim();
  const censusDate = recordDate?.trim();
  if (!explicitDate || !censusDate) return true;
  return explicitDate === censusDate;
};

export const filterDischargesForCensusExport = (
  movements: readonly DischargeData[] | null | undefined,
  recordDate: string | null | undefined
): DischargeData[] =>
  getActiveDischarges(movements).filter(movement =>
    isDischargeOrTransferIncludedInCensusExportDay(movement, recordDate)
  );

export const filterStatisticalDischargesForCensusExport = (
  movements: readonly DischargeData[] | null | undefined,
  recordDate: string | null | undefined
): DischargeData[] =>
  getStatisticalDischarges(movements).filter(movement =>
    isDischargeOrTransferIncludedInCensusExportDay(movement, recordDate)
  );

export const filterTransfersForCensusExport = (
  movements: readonly TransferData[] | null | undefined,
  recordDate: string | null | undefined
): TransferData[] =>
  getActiveTransfers(movements).filter(movement =>
    isDischargeOrTransferIncludedInCensusExportDay(movement, recordDate)
  );

export const filterCmaForCensusExport = (
  movements: readonly CMAData[] | null | undefined,
  recordDate: string | null | undefined
): CMAData[] =>
  getActiveCma(movements).filter(movement => isCmaIncludedInCensusExportDay(movement, recordDate));

export const formatMovementOutsideExportDayNotice = (
  recordDate: string,
  subjectLabel: 'egreso' | 'traslado' | 'registro' = 'registro'
): string =>
  `Fecha distinta al censo (${formatDateDDMMYYYY(recordDate)}): este ${subjectLabel} no aparecerá en el Excel del día.`;
