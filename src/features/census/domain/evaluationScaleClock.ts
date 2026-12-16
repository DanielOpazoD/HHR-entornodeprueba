import { clinicalWallTimestamp, mainlandWallClockInstant } from '@/utils/clinicalTimeFormat';

/*
 * Braden and Downton applications keep the clock Eloísa printed, mainland Chile (TIME-02), because
 * their stored identity depends on it. Measured 2026-11-03 on 392 stored applications: 127 keep the
 * history JSON's `YYYY-MM-DDTHH:MM:SS[.ff]` without offset and 265 keep the scale report's
 * `DD-MM-YYYY H:MM:SS ±HH:MM` with its offset. Screens and cadences read them here, on the hospital
 * clock. The history JSON itself is read by rayen-import's fichaMedicoHistoryClock.
 */
/** Rapa Nui wall clock (`YYYY-MM-DDTHH:MM:SS`) of a stored application, or null. */
export const evaluationScaleStampInRapaNui = (recordedAt: string | undefined): string | null => {
  const value = (recordedAt ?? '').trim();
  const [, repDay, repMonth, repYear, repHour, repMinSec, repSignHr, repTzMin] =
    /^(\d{2})-(\d{2})-(\d{4}) (\d{1,2}):(\d{2}:\d{2}) ?([+-]\d{2}):?(\d{2})$/.exec(value) ?? [];
  const [, naiveStamp] = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d+)?$/.exec(value) ?? [];
  const instant =
    repDay && repMonth && repYear && repHour && repMinSec && repSignHr && repTzMin
      ? Date.parse(
          `${repYear}-${repMonth}-${repDay}T${repHour.padStart(2, '0')}:${repMinSec}${repSignHr}:${repTzMin}`
        )
      : naiveStamp
        ? mainlandWallClockInstant(Date.parse(`${naiveStamp}Z`))
        : NaN;
  return Number.isFinite(instant) ? clinicalWallTimestamp(instant) : null;
};
