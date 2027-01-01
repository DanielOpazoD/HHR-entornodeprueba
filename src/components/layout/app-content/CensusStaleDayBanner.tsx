import React from 'react';
import { CalendarClock } from 'lucide-react';

import { formatDateForDisplay } from '@/utils/dateDisplayUtils';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';

interface CensusStaleDayBannerProps {
  /** The day currently being viewed (YYYY-MM-DD). */
  currentDateString: string;
  /** Active clinical day (YYYY-MM-DD, 08:00/09:00 shift rollover). */
  clinicalToday: string;
  /** Direct jump back to the active clinical day. */
  onGoToClinicalToday?: () => void;
}

/**
 * Thin "third bar" that sits directly under the date strip (the white bar) whenever
 * the census is parked on a day other than the clinical "today" — a continuous,
 * non-modal cue in smaller type. Renders nothing when already on the clinical day, so
 * the night shift working its own clinical day before the rollover never sees it.
 *
 * Shares the responsive chrome offset; layered below the date strip. Its fixed one-line height
 * (`h-7`) is what the census table header adds to its own sticky offset, so neither covers the other.
 */
export const CensusStaleDayBanner: React.FC<CensusStaleDayBannerProps> = ({
  currentDateString,
  clinicalToday,
  onGoToClinicalToday,
}) => {
  if (!clinicalToday || currentDateString === clinicalToday) {
    return null;
  }

  const viewedLabel = formatDateForDisplay(currentDateString);
  const todayLabel = formatDateForDisplay(clinicalToday);

  return (
    <div
      data-app-top-bar
      data-stale-day-banner
      role="status"
      aria-live="polite"
      style={{ zIndex: LAYER_Z_INDEX.staleDayNotice }}
      className="sticky top-[var(--hhr-chrome-height)] flex h-7 items-center gap-2 border-b border-slate-200 bg-slate-50 px-4 text-slate-600 print:hidden"
    >
      <CalendarClock size={13} className="shrink-0 text-slate-500" aria-hidden="true" />
      <p className="flex-1 truncate text-[11px] leading-tight">
        Estás viendo el <span className="font-semibold">{viewedLabel}</span>. El día de hoy es{' '}
        <span className="font-semibold">{todayLabel}</span>.
      </p>
      {onGoToClinicalToday ? (
        <button
          type="button"
          onClick={onGoToClinicalToday}
          className="shrink-0 rounded px-2 py-0.5 text-[11px] font-semibold text-teal-700 transition-colors hover:bg-teal-50 hover:text-teal-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
        >
          Volver a hoy
        </button>
      ) : null}
    </div>
  );
};
