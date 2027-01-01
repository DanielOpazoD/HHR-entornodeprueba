import { useEffect, useState } from 'react';
import { getClinicalCalendarDateISO } from '@/utils/clinicalTimeZone';

/** Año Nuevo 2027: solo estos dos días del calendario del hospital (Rapa Nui). */
const NEW_YEAR_CELEBRATION_DAYS: ReadonlySet<string> = new Set(['2026-12-31', '2027-01-01']);
const LAST_CELEBRATION_DAY = '2027-01-01';
const DATE_CHECK_MS = 60_000;

export const isNewYearCelebrationDay = (now: Date = new Date()): boolean =>
  NEW_YEAR_CELEBRATION_DAYS.has(getClinicalCalendarDateISO(now));

/**
 * The login can stay open across midnight: the hospital date is read again every minute and
 * when the tab comes back, so the show starts and ends on time. Nothing is watched once the
 * last day is over.
 */
export const useNewYearCelebrationDay = (): boolean => {
  const [celebrating, setCelebrating] = useState(() => isNewYearCelebrationDay());

  useEffect(() => {
    if (getClinicalCalendarDateISO(new Date()) > LAST_CELEBRATION_DAY) return;
    const refresh = () => setCelebrating(isNewYearCelebrationDay());
    const timer = window.setInterval(refresh, DATE_CHECK_MS);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  return celebrating;
};
