import { getClinicalCalendarDateISO } from '@/utils/clinicalTimeZone';

/** Año Nuevo 2027: solo estos dos días del calendario del hospital (Rapa Nui). */
const NEW_YEAR_CELEBRATION_DAYS: ReadonlySet<string> = new Set(['2026-12-31', '2027-01-01']);

export const isNewYearCelebrationDay = (now: Date = new Date()): boolean =>
  NEW_YEAR_CELEBRATION_DAYS.has(getClinicalCalendarDateISO(now));
