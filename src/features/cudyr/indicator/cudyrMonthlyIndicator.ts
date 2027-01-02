import type { CudyrReportDataset } from '@/types/domain/cudyrReport';
import { getClinicalCalendarDateISO } from '@/utils/clinicalTimeZone';
import { calendarDayAtUtcNoon } from '@/utils/clinicalDateUtils';
import { getPreviousDay } from '@/utils/clinicalDayUtils';
import { resolveCudyrPendingStatus } from '@/domain/cudyr/cudyrPending';
import { cudyrReportTotals } from '@/services/cudyr/cudyrReportModel';
import { cudyrArchiveCoverage } from '@/services/cudyr/cudyrArchiveCoverage';
import { cudyrCensusAccepted } from '@/services/cudyr/cudyrCensusApproval';

/** Calendar month selected in HHR; today and future nights never contribute. */
export const cudyrMonthlyIndicatorRange = (date: string, now = new Date()) => {
  const month = date.slice(0, 7);
  const from = month + '-01';
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0))
    .toISOString()
    .slice(0, 10);
  const yesterday = getPreviousDay(getClinicalCalendarDateISO(now));
  const to = last < yesterday ? last : yesterday;
  return to < from ? null : { from, to };
};

export const buildCudyrMonthlyIndicator = (data: CudyrReportDataset, now = new Date()) => {
  const range = cudyrMonthlyIndicatorRange(data.from, now);
  const end = range && range.to < data.to ? range.to : data.to;
  const rows = data.rows.filter(row => range && row.date >= range.from && row.date <= end);
  const totals = cudyrReportTotals(rows);
  const evaluated = data.coverage.filter(
    day =>
      range &&
      day.date <= end &&
      resolveCudyrPendingStatus(day.date, new Date(data.generatedAt)).phase === 'overdue'
  );
  const archive = cudyrArchiveCoverage(data, new Date(data.generatedAt)).filter(
    day => range && day.date <= end
  );
  const partial = Boolean(
    data.issues.length ||
    totals.review ||
    archive.some(day => day.state === 'pending') ||
    evaluated.some(day => day.state !== 'disponible' || !cudyrCensusAccepted(day))
  );
  return {
    percentage: totals.eligible ? Math.round((100 * totals.categorized) / totals.eligible) : null,
    eligible: totals.eligible,
    categorized: totals.categorized,
    through: evaluated.at(-1)?.date,
    quality: data.officialSnapshot && !partial ? 'Oficial' : 'Provisional',
  };
};

const INDICATOR_SYNC_STORAGE_KEY = 'hhr_cudyr_indicator_sync_v1';
let rememberedIndicatorSync:
  { scope: string; day: string; months: Record<string, string> } | undefined;

/** First finished sync per month/day, retained across remounts and a tab reload. No clinical data. */
export const cudyrIndicatorFirstSync = (
  scope: string,
  month: string,
  day: string,
  completedAt: string
) => {
  const valid = (value: string) =>
    Number.isFinite(Date.parse(value)) && getClinicalCalendarDateISO(new Date(value)) === day;
  if (!scope) return '';
  if (rememberedIndicatorSync?.scope !== scope || rememberedIndicatorSync.day !== day) {
    rememberedIndicatorSync = { scope, day, months: {} };
    try {
      const saved = JSON.parse(sessionStorage.getItem(INDICATOR_SYNC_STORAGE_KEY) || 'null');
      if (
        saved?.scope === scope &&
        saved.day === day &&
        saved.months &&
        typeof saved.months === 'object' &&
        !Array.isArray(saved.months)
      ) {
        for (const [key, value] of Object.entries(saved.months).slice(-12))
          if (/^\d{4}-\d{2}$/.test(key) && typeof value === 'string' && valid(value))
            rememberedIndicatorSync.months[key] = value;
      }
    } catch {
      /* Storage is optional; the in-memory stamp still avoids repeated refreshes. */
    }
  }
  if (!rememberedIndicatorSync.months[month] && valid(completedAt)) {
    rememberedIndicatorSync.months[month] = completedAt;
    const monthKeys = Object.keys(rememberedIndicatorSync.months);
    if (monthKeys.length > 12 && monthKeys[0] !== undefined)
      delete rememberedIndicatorSync.months[monthKeys[0]];
    try {
      sessionStorage.setItem(INDICATOR_SYNC_STORAGE_KEY, JSON.stringify(rememberedIndicatorSync));
    } catch {
      /* Quota failures do not block the indicator. */
    }
  }
  return rememberedIndicatorSync.months[month] || '';
};

export const CUDYR_INDICATOR_START = '2026-08';
export type CudyrIndicatorSummary = ReturnType<typeof buildCudyrMonthlyIndicator>;
export interface CudyrIndicatorRead {
  summary: CudyrIndicatorSummary | null;
  busy: boolean;
  error: string;
}

/** Only the cleaned history is offered; future months never appear. */
export const cudyrIndicatorMonths = (now: Date) => {
  const last = getClinicalCalendarDateISO(now).slice(0, 7);
  const months: string[] = [];
  for (let month = CUDYR_INDICATOR_START; month <= last;) {
    months.push(month);
    const next = calendarDayAtUtcNoon(`${month}-01`);
    next.setUTCMonth(next.getUTCMonth() + 1);
    month = next.toISOString().slice(0, 7);
  }
  return months;
};

/** Weighted patient-day compliance, never a mean of rounded monthly rates. */
export const cudyrIndicatorAnnual = (
  months: string[],
  throughMonth: string,
  reads: Record<string, CudyrIndicatorRead>
) => {
  const included = months.filter(
    month => month.slice(0, 4) === throughMonth.slice(0, 4) && month <= throughMonth
  );
  const results = included.map(month => reads[month]);
  const eligible = results.reduce((sum, read) => sum + (read?.summary?.eligible || 0), 0);
  const categorized = results.reduce((sum, read) => sum + (read?.summary?.categorized || 0), 0);
  const missing = results.some(read => !read?.summary);
  return {
    included,
    from: included[0],
    eligible,
    categorized,
    percentage: missing || !eligible ? null : Math.round((100 * categorized) / eligible),
    missing,
    busy: results.some(read => !read || read.busy),
    error: results.some(read => Boolean(read?.error)),
    provisional: results.some(read => Boolean(read?.error) || read?.summary?.quality !== 'Oficial'),
  };
};
