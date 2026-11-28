import type { DailyRecordReadPort } from '@/application/ports/dailyRecordPort';
import { getPreviousDay } from '@/utils/clinicalDayUtils';

export type PreviousCensusRead =
  | { status: 'available'; date: string }
  | { status: 'missing' }
  | { status: 'unavailable' };

export type CensusCopySource =
  | Exclude<PreviousCensusRead, { status: 'unavailable' }>
  | { status: 'loading' }
  | { status: 'unavailable'; retry: () => void };

export const readPreviousCensus = async (
  selectedDate: string,
  reader: Pick<DailyRecordReadPort, 'getLocalForDate' | 'getForDateWithMeta'>
): Promise<PreviousCensusRead> => {
  const date = getPreviousDay(selectedDate);
  // A device read failure still allows the server to answer.
  const local = await reader.getLocalForDate(date).catch(() => null);
  if (local?.date === date) return { status: 'available', date };
  try {
    const remote = await reader.getForDateWithMeta(date);
    if (remote.record?.date === date) return { status: 'available', date };
    if (
      remote.date === date &&
      !remote.record &&
      remote.serverConfirmed &&
      remote.conflictSummary?.kind === 'remote_missing'
    )
      return { status: 'missing' };
  } catch {
    // A failed read has the same retry path as an unconfirmed server response.
  }
  return { status: 'unavailable' };
};
