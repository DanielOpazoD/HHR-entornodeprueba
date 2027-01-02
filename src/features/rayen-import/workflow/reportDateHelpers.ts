/**
 * Persisted record timestamps identify a UTC calendar date. Live clinical-day resolution remains
 * in Rapa Nui through censusSyncTarget, independently of the device clock.
 */

import { getNextDay } from '@/utils/clinicalDayUtils';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { resolveCensusSyncTarget, type CensusSyncTarget } from '@/shared/census/censusSyncTarget';

export const HISTORICAL_SYNC_UNSUPPORTED_MESSAGE =
  'La sincronización con Eloísa solo está disponible para el censo del día actual. Para corregir egresos de días previos, sincroniza desde el censo de hoy.';

const pad = (n: number): string => String(n).padStart(2, '0');

/** The record's date as ISO YYYY-MM-DD for the egreso report range (accepts ISO or DD/MM/YYYY). */
export const toIsoReportDate = (record: DailyRecord): string => {
  // Use the persisted UTC date, never today's date or the device's local calendar.
  if (typeof record.dateTimestamp === 'number' && Number.isFinite(record.dateTimestamp)) {
    const fromTimestamp = new Date(record.dateTimestamp);
    // clinical-clock-allow instant-calendar-slice: Legacy record.dateTimestamp represents the persisted census calendar day; preserve that report key.
    if (!Number.isNaN(fromTimestamp.getTime())) return fromTimestamp.toISOString().slice(0, 10);
  }
  const raw = (record.date ?? '').trim();
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dmy = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (dmy) return `${dmy[3]}-${pad(Number(dmy[2]))}-${pad(Number(dmy[1]))}`;
  // Fail loud rather than silently reconciling egresos for "today": a malformed census date is a
  // data bug, and syncing the wrong day would file discharges against the wrong record.
  throw new Error(`Fecha de censo inválida para la sincronización: "${record.date}"`);
};

/** Administrative evidence spans the selected day through today's Rapa Nui calendar, inclusive. */
export const syncReportRange = (
  dateStart: string,
  target: CensusSyncTarget
): { dateStart: string; dateEnd: string } => {
  if (target.kind === 'historical') {
    throw new Error(HISTORICAL_SYNC_UNSUPPORTED_MESSAGE);
  }
  if (
    target.kind !== 'current' ||
    target.lookbackDays === null ||
    (dateStart > target.clinicalDay && dateStart !== target.calendarDay)
  ) {
    throw new Error('El intervalo administrativo solicitado no es válido.');
  }
  return { dateStart, dateEnd: getNextDay(target.calendarDay) };
};

/** Resolves the temporal target and report interval as one fallible operation. */
export const resolveSyncReportRequest = (
  record: DailyRecord,
  now: Date = new Date()
): { target: CensusSyncTarget; range: { dateStart: string; dateEnd: string } } => {
  const reportDate = toIsoReportDate(record);
  const target = resolveCensusSyncTarget(reportDate, now);
  if (target.kind === 'historical') {
    throw new Error(HISTORICAL_SYNC_UNSUPPORTED_MESSAGE);
  }
  if (target.kind !== 'current') {
    throw new Error('Selecciona una fecha de censo válida para el día actual.');
  }
  return { target, range: syncReportRange(reportDate, target) };
};
