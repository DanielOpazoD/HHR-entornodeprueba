export const SYNC_STALE_OCCUPANT_DISCARDED_EVENT = 'hhr:sync-stale-occupant-discarded';

export interface SyncStaleOccupantDiscardedDetail {
  date: string;
  bedIds: string[];
  strippedCount: number;
  phase: 'replay' | 'adopt';
}

export const dispatchSyncStaleOccupantDiscarded = (
  detail: SyncStaleOccupantDiscardedDetail
): void => {
  if (typeof window === 'undefined' || detail.strippedCount <= 0) {
    return;
  }

  window.dispatchEvent(
    new CustomEvent<SyncStaleOccupantDiscardedDetail>(SYNC_STALE_OCCUPANT_DISCARDED_EVENT, {
      detail,
    })
  );
};
