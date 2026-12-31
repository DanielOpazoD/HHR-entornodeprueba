import { getClinicalCalendarDateISO } from '@/utils/clinicalTimeZone';
import { getNextDay, getPreviousDay } from '@/utils/clinicalDayUtils';
import { resolveCudyrPendingStatus } from '@/domain/cudyr/cudyrPending';
import { cudyrArchiveCoverage } from '@/services/cudyr/cudyrArchiveCoverage';
import type { CudyrReportDataset } from '@/types/domain/cudyrReport';

// Only the previous night can cross the deadline today in Rapa Nui.
export const monthlyRecoveryWindow = (month: string, now = new Date()) => {
  if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('Mes inválido.');
  const from = month + '-01';
  const yesterday = getPreviousDay(getClinicalCalendarDateISO(now));
  const closed =
    resolveCudyrPendingStatus(yesterday, now).phase === 'overdue'
      ? yesterday
      : getPreviousDay(yesterday);
  if (closed < from) return null;
  const last = closed.startsWith(month)
    ? closed
    : new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0))
        .toISOString()
        .slice(0, 10);
  return { from, last, next: getNextDay(last) };
};

export const pendingCudyrRecoveryPlan = (data: CudyrReportDataset, now: Date) => {
  if (
    (data.readIncomplete ?? data.issues.length > 0) ||
    data.coverage.some(day => day.state === 'error')
  )
    throw new Error(
      'No se pudo verificar el archivo de HHR. Reintente antes de consultar Eloísa. ' +
        data.issues.slice(0, 3).join(' ')
    );
  if (data.officialSnapshot) {
    return { dates: [], censusDates: [], reportMonths: [] };
  }
  // Policy v3 persisted day statuses distinguish true missing Eloísa evidence (`needsEloisa`)
  // from already-conforme days or non-Eloísa blockers (human review / census missing).
  if (data.policyVersion === 3 && data.dayStatuses) {
    const entries = Object.values(data.dayStatuses)
      .filter(status => status.date >= data.from && status.date <= data.to)
      .sort((a, b) => a.date.localeCompare(b.date));
    const dates = entries
      .filter(status => status.state === 'pending' && status.needsEloisa && !status.dirty)
      .map(status => status.date);
    const complete = new Set(
      entries
        .filter(status => status.state === 'conforme' || status.archiveState === 'complete')
        .map(status => status.date)
    );
    const censusDates = [...new Set(dates.flatMap(date => [date, getNextDay(date)]))]
      .filter(date => !complete.has(date))
      .sort();
    const reportMonths = [
      ...new Set(dates.flatMap(date => [date.slice(0, 7), getNextDay(date).slice(0, 7)])),
    ].sort();
    return { dates, censusDates, reportMonths };
  }
  const coverage = cudyrArchiveCoverage({ ...data, issues: [] }, now);
  const days = coverage.filter(d => d.state === 'pending');
  const dates = days.map(day => day.date);
  const complete = new Set(coverage.filter(d => d.state === 'complete').map(d => d.date));
  // Neighbor evidence can establish the previous night's census, but verified days stay untouched.
  const censusDates = [...new Set(dates.flatMap(date => [date, getNextDay(date)]))]
    .filter(date => !complete.has(date))
    .sort();
  const reportMonths = [
    ...new Set(dates.flatMap(date => [date.slice(0, 7), getNextDay(date).slice(0, 7)])),
  ].sort();
  return { dates, censusDates, reportMonths };
};
