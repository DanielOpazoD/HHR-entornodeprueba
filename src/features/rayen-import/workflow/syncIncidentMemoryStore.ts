import type { SyncIncidentDraft } from '@/types/domain/syncIncident';
import type { ConflictEntry } from '../contracts/censusImportDiff';
import type { SkippedOp } from '../domain/applyCensusImportDiff';
import { buildSyncIncidentResolution, classifySyncConflictCode } from '../domain/syncIncident';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_REMEMBERED_DATES = 10;
const MAX_OPEN_INCIDENTS_PER_DATE = 64;
const openIncidentsByDate = new Map<string, Map<string, SyncIncidentDraft>>();

const openIncidentSlotKey = (draft: SyncIncidentDraft): string =>
  `${draft.bedId ?? ''}|${draft.code}`;

/**
 * Remembers unresolved incidents keyed by censusDate (not only runId) so a conflict that survives
 * one run and is resolved in a later run still emits a `'resolved'` entry linked to the original
 * incidentId.
 */
export const rememberPreviewSyncIncidents = (drafts: readonly SyncIncidentDraft[]): void => {
  for (const draft of drafts) {
    if (draft.outcome === 'resolved' || !ISO_DATE_RE.test(draft.censusDate)) continue;
    let bySlot = openIncidentsByDate.get(draft.censusDate);
    if (!bySlot) {
      bySlot = new Map<string, SyncIncidentDraft>();
      openIncidentsByDate.set(draft.censusDate, bySlot);
    } else {
      openIncidentsByDate.delete(draft.censusDate);
      openIncidentsByDate.set(draft.censusDate, bySlot);
    }
    const slot = openIncidentSlotKey(draft);
    if (!bySlot.has(slot) && bySlot.size < MAX_OPEN_INCIDENTS_PER_DATE) {
      bySlot.set(slot, draft);
    }
  }
  while (openIncidentsByDate.size > MAX_REMEMBERED_DATES) {
    const oldestDate = openIncidentsByDate.keys().next().value;
    if (oldestDate === undefined) break;
    openIncidentsByDate.delete(oldestDate);
  }
};

export const clearPreviewSyncIncidents = (censusDate?: string): void => {
  if (censusDate === undefined) {
    openIncidentsByDate.clear();
    return;
  }
  openIncidentsByDate.delete(censusDate);
};

const isPriorIncidentStillUnresolved = (
  prior: SyncIncidentDraft,
  remainingConflicts: readonly ConflictEntry[],
  skipped: readonly SkippedOp[],
  hasHistoricalFollowUp: boolean
): boolean => {
  if (prior.code === 'historical-discharge-unconfirmed' && hasHistoricalFollowUp) {
    return true;
  }
  if (prior.bedId) {
    if (skipped.some(item => item.bedId === prior.bedId)) return true;
    return remainingConflicts.some(conflict => conflict.bedId === prior.bedId);
  }
  return remainingConflicts.some(conflict => classifySyncConflictCode(conflict) === prior.code);
};

/**
 * Checks open incidents remembered for `censusDate`: removes only those no longer present in
 * `remainingConflicts`/`skipped`/historical follow-ups and emits append-only `'resolved'` drafts
 * linked to each original incidentId, while keeping still-unresolved incidents open for later runs.
 */
export const consumeResolvedSyncIncidents = ({
  runId,
  censusDate,
  remainingConflicts,
  skipped,
  hasHistoricalFollowUp,
}: {
  runId: string;
  censusDate: string;
  remainingConflicts: readonly ConflictEntry[];
  skipped: readonly SkippedOp[];
  hasHistoricalFollowUp: boolean;
}): SyncIncidentDraft[] => {
  const bySlot = openIncidentsByDate.get(censusDate);
  if (!bySlot || bySlot.size === 0) return [];
  const resolutions: SyncIncidentDraft[] = [];
  for (const [slot, prior] of [...bySlot.entries()]) {
    if (
      !isPriorIncidentStillUnresolved(prior, remainingConflicts, skipped, hasHistoricalFollowUp)
    ) {
      resolutions.push(buildSyncIncidentResolution({ runId, priorIncident: prior }));
      bySlot.delete(slot);
    }
  }
  if (bySlot.size === 0) {
    openIncidentsByDate.delete(censusDate);
  }
  return resolutions;
};
