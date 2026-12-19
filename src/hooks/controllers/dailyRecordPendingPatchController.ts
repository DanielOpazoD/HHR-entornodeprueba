import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import { resolveAccreditedClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import { arePatchValuesDeepEqual } from '@/utils/patchValueEquality';
import { applyPatches, pathsOverlap, readPatchPath } from '@/utils/patchUtils';
import { isPlainObject } from '@/utils/recordGuards';
import { isSameEpisodeForExplicitCensusPatch } from '@/services/repositories/explicitLocalCensusPatchPolicy';
import { isClinicalAuthorityBedField } from '@/services/storage/dailyRecordAuthorityContract';
import { buildSyncMutationIdentity } from '@/services/storage/sync/syncMutationIdentity';
import { onSessionChange } from '@/services/session/sessionStorageTransition';
import { authoringSessionScope } from '@/services/session/authoringSession';
import {
  DAILY_RECORD_STORE_CHANGED_EVENT,
  type DailyRecordStoreChangedEventDetail,
} from '@/services/storage/indexeddb/indexedDbRecordEvents';
import { PENDING_DAILY_RECORD_PATCH_STORAGE_KEY } from '@/shared/storage/pendingDailyRecordPatchKey';

export { PENDING_DAILY_RECORD_PATCH_STORAGE_KEY };
export const PENDING_DAILY_RECORD_PATCH_TTL_MS = 5 * 60 * 1000;

interface PendingPatchEntry {
  id: string;
  patch: DailyRecordPatch;
  episodeByBed: Record<string, string>;
  createdAt: number;
  expiresAt: number;
  mutationId: string;
  clientId: string;
  tabId: string;
  ownerKey?: string;
}

type PendingPatchStore = Record<string, PendingPatchEntry[]>;

const pendingPatchRegistry = new Map<string, Map<string, PendingPatchEntry>>();
let pendingPatchSequence = 0;

const isTrackableExplicitCensusPath = (path: string): boolean => {
  const parts = path.split('.');
  const [root, bedId, field] = parts;
  return Boolean(
    parts.length === 3 && root === 'beds' && bedId && field && isClinicalAuthorityBedField(field)
  );
};

const filterTrackableExplicitCensusPatch = (patch: DailyRecordPatch): DailyRecordPatch => {
  const tracked: DailyRecordPatch = {};
  for (const path of Object.keys(patch)) {
    if (isTrackableExplicitCensusPath(path)) tracked[path] = patch[path];
  }
  return tracked;
};

const normalizePersistedEntry = (value: unknown, now: number): PendingPatchEntry | undefined => {
  if (!isPlainObject(value)) {
    return undefined;
  }

  const patch = isPlainObject(value.patch)
    ? filterTrackableExplicitCensusPatch(value.patch as DailyRecordPatch)
    : {};
  if (Object.keys(patch).length === 0) {
    return undefined;
  }

  const id = typeof value.id === 'string' && value.id ? value.id : undefined;
  const expiresAt = typeof value.expiresAt === 'number' ? value.expiresAt : 0;
  const createdAt = typeof value.createdAt === 'number' ? value.createdAt : now;
  const mutationId =
    typeof value.mutationId === 'string' && value.mutationId ? value.mutationId : id;
  const clientId = typeof value.clientId === 'string' && value.clientId ? value.clientId : '';
  const tabId = typeof value.tabId === 'string' && value.tabId ? value.tabId : '';
  const ownerKey =
    typeof value.ownerKey === 'string' && value.ownerKey.trim() ? value.ownerKey.trim() : undefined;

  if (!id || !mutationId || expiresAt <= now) {
    return undefined;
  }

  return {
    id,
    patch,
    episodeByBed: isPlainObject(value.episodeByBed)
      ? Object.fromEntries(
          Object.entries(value.episodeByBed).filter(
            (pair): pair is [string, string] => typeof pair[1] === 'string' && !!pair[1].trim()
          )
        )
      : {},
    createdAt,
    expiresAt,
    mutationId,
    clientId,
    tabId,
    ...(ownerKey ? { ownerKey } : {}),
  };
};

const isOwnedByCurrentSession = (entry: PendingPatchEntry): boolean => {
  const activeScope = authoringSessionScope();
  // When an active session scope is known, never surface entries stamped by another user or session.
  if (activeScope && entry.ownerKey && entry.ownerKey !== activeScope) {
    return false;
  }
  return true;
};

const writePersistedStore = (store: PendingPatchStore): void => {
  try {
    if (typeof localStorage === 'undefined') {
      return;
    }

    if (Object.keys(store).length === 0) {
      localStorage.removeItem(PENDING_DAILY_RECORD_PATCH_STORAGE_KEY);
      return;
    }

    localStorage.setItem(PENDING_DAILY_RECORD_PATCH_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Best-effort hydration guard; IndexedDB/outbox remains the durable source
    // of retryable writes when localStorage is unavailable.
  }
};

const readPersistedStore = (): PendingPatchStore => {
  try {
    if (typeof localStorage === 'undefined') {
      return {};
    }

    const rawStore = localStorage.getItem(PENDING_DAILY_RECORD_PATCH_STORAGE_KEY);
    if (!rawStore) {
      return {};
    }

    const parsed = JSON.parse(rawStore);
    if (!isPlainObject(parsed)) {
      localStorage.removeItem(PENDING_DAILY_RECORD_PATCH_STORAGE_KEY);
      return {};
    }

    const now = Date.now();
    let mutated = false;
    const store = Object.entries(parsed).reduce<PendingPatchStore>((acc, [date, entries]) => {
      if (!Array.isArray(entries)) {
        mutated = true;
        return acc;
      }
      const normalizedEntries = entries
        .map(entry => normalizePersistedEntry(entry, now))
        .filter((entry): entry is PendingPatchEntry => Boolean(entry));
      if (normalizedEntries.length !== entries.length) {
        mutated = true;
      }
      if (normalizedEntries.length > 0) {
        acc[date] = normalizedEntries;
      } else if (entries.length === 0) {
        mutated = true;
      }
      return acc;
    }, {});
    if (mutated) {
      writePersistedStore(store);
    }
    return store;
  } catch {
    try {
      localStorage.removeItem(PENDING_DAILY_RECORD_PATCH_STORAGE_KEY);
    } catch {
      // Ignore storage cleanup failures.
    }
    return {};
  }
};

const getMemoryEntriesForDate = (date: string): PendingPatchEntry[] =>
  Array.from(pendingPatchRegistry.get(date)?.values() ?? []);

const writeMemoryEntriesForDate = (date: string, entries: PendingPatchEntry[]): void => {
  if (entries.length === 0) {
    pendingPatchRegistry.delete(date);
    return;
  }
  pendingPatchRegistry.set(date, new Map(entries.map(entry => [entry.id, entry])));
};

const writePersistedEntriesForDate = (date: string, entries: PendingPatchEntry[]): void => {
  const store = readPersistedStore();
  if (entries.length === 0) {
    delete store[date];
  } else {
    store[date] = entries;
  }
  writePersistedStore(store);
};

const getPendingEntriesForDate = (date: string): PendingPatchEntry[] => {
  const now = Date.now();
  const memoryEntries = getMemoryEntriesForDate(date)
    .map(entry => normalizePersistedEntry(entry, now))
    .filter((entry): entry is PendingPatchEntry =>
      Boolean(entry && isOwnedByCurrentSession(entry))
    );
  const persistedEntries = (readPersistedStore()[date] ?? []).filter(isOwnedByCurrentSession);
  const entriesById = new Map<string, PendingPatchEntry>();

  [...memoryEntries, ...persistedEntries].forEach(entry => {
    entriesById.set(entry.id, entry);
  });

  const entries = Array.from(entriesById.values());
  writeMemoryEntriesForDate(date, entries);
  const persistedChanged =
    entries.length !== persistedEntries.length ||
    entries.some((entry, index) => persistedEntries[index]?.id !== entry.id);
  if (persistedChanged) {
    writePersistedEntriesForDate(date, entries);
  }
  return entries;
};

const removePendingEntry = (date: string, id: string): void => {
  const entries = getPendingEntriesForDate(date).filter(entry => entry.id !== id);
  writeMemoryEntriesForDate(date, entries);
  writePersistedEntriesForDate(date, entries);
};

// Keep the authored path for outbox release. Only the display follows a transfer.
// On a second read the original bed may already belong to a different patient.
const pendingTarget = (
  entry: PendingPatchEntry,
  path: string,
  incoming: DailyRecord,
  previous: DailyRecord,
  matchesEpisode = isSameEpisodeForExplicitCensusPatch
): string | undefined => {
  const [, bedId, field] = path.split('.');
  if (!bedId || !field) return;
  const episode = entry.episodeByBed[bedId];
  const original = previous.beds[bedId];
  const matches = (id: string) =>
    episode
      ? resolveAccreditedClinicalEpisodeId(incoming.beds[id]) === episode
      : matchesEpisode(incoming.beds[id], original);
  if (matches(bedId)) return path;
  const targets = Object.keys(incoming.beds).filter(matches);
  const target = targets[0];
  if (targets.length !== 1 || !target || !resolveAccreditedClinicalEpisodeId(incoming.beds[target]))
    return;
  return `beds.${target}.${field}`;
};

export const registerPendingDailyRecordPatch = (
  date: string,
  patch: DailyRecordPatch,
  base?: DailyRecord | null
): (() => void) => {
  const trackedPatch = filterTrackableExplicitCensusPatch(patch);
  if (Object.keys(trackedPatch).length === 0) {
    return () => {};
  }

  const now = Date.now();
  const mutationIdentity = buildSyncMutationIdentity();
  const episodeByBed: Record<string, string> = {};
  for (const path of Object.keys(trackedPatch)) {
    const [, bed] = path.split('.');
    const id = bed && resolveAccreditedClinicalEpisodeId(base?.beds[bed]);
    if (bed && id) episodeByBed[bed] = id;
  }
  const ownerKey = authoringSessionScope() || undefined;
  const entry: PendingPatchEntry = {
    episodeByBed,
    id: `${mutationIdentity.mutationId}_${++pendingPatchSequence}`,
    patch: trackedPatch,
    createdAt: now,
    expiresAt: now + PENDING_DAILY_RECORD_PATCH_TTL_MS,
    ...mutationIdentity,
    ...(ownerKey ? { ownerKey } : {}),
  };
  const entries = [...getPendingEntriesForDate(date), entry];
  writeMemoryEntriesForDate(date, entries);
  writePersistedEntriesForDate(date, entries);

  return () => removePendingEntry(date, entry.id);
};

// Every admission and logout: the next person must never see this person's unconfirmed overlay.
// Only the overlay is forgotten. What the edit wrote to its row and outbox task is left to the
// session cleanup (SAVE-03), as is the shared copy in localStorage, which a reload of the same
// session still needs.
onSessionChange(() => {
  pendingPatchRegistry.clear();
});

// A stopped day write released after the nurse window gave its fields back to the stored day
// (SAVE-04): its unconfirmed overlay goes with them, so the census shows the server's values.
if (typeof window !== 'undefined') {
  window.addEventListener(DAILY_RECORD_STORE_CHANGED_EVENT, event => {
    const { operation, dates, paths } =
      (event as CustomEvent<DailyRecordStoreChangedEventDetail>).detail ?? {};
    if (operation !== 'release' || !paths?.length) return;
    for (const date of dates ?? []) {
      const entries = getPendingEntriesForDate(date).flatMap(entry => {
        const patch = Object.fromEntries(
          Object.entries(entry.patch).filter(
            ([path]) => !paths.some(released => pathsOverlap(released, path))
          )
        ) as DailyRecordPatch;
        return Object.keys(patch).length ? [{ ...entry, patch }] : [];
      });
      writeMemoryEntriesForDate(date, entries);
      writePersistedEntriesForDate(date, entries);
    }
  });
}

export const clearPendingDailyRecordPatchesForTests = (): void => {
  pendingPatchRegistry.clear();
  writePersistedStore({});
};

export const wouldReplacePendingDailyRecordIdentity = (
  date: string,
  incomingRecord: DailyRecord,
  previousRecord: DailyRecord
): boolean =>
  getPendingEntriesForDate(date).some(({ patch }) =>
    Object.keys(patch).some(path => {
      const [, bedId] = path.split('.');
      if (!bedId) {
        return false;
      }
      return !isSameEpisodeForExplicitCensusPatch(
        incomingRecord.beds[bedId],
        previousRecord.beds[bedId]
      );
    })
  );

const collectPendingExplicitCensusPatch = (
  date: string,
  incomingRecord: DailyRecord,
  previousRecord: DailyRecord | undefined,
  matchesEpisode: typeof isSameEpisodeForExplicitCensusPatch
): DailyRecordPatch => {
  const pendingPatches = getPendingEntriesForDate(date);
  if (pendingPatches.length === 0 || !previousRecord) {
    return {};
  }

  const resolvedPatch: Record<string, unknown> = {};
  for (const entry of pendingPatches) {
    for (const [path, value] of Object.entries(entry.patch)) {
      const target = pendingTarget(entry, path, incomingRecord, previousRecord, matchesEpisode);
      if (target) resolvedPatch[target] = value;
    }
  }

  return resolvedPatch as DailyRecordPatch;
};

export const releaseConfirmedPendingDailyRecordPatches = (
  date: string,
  incomingRecord: DailyRecord,
  previousRecord: DailyRecord | undefined
): void => {
  const pendingPatches = getPendingEntriesForDate(date);
  if (pendingPatches.length === 0 || !previousRecord) {
    return;
  }

  let changed = false;
  const nextEntries = pendingPatches.flatMap(entry => {
    const patch: Record<string, unknown> = {};
    for (const [path, value] of Object.entries(entry.patch)) {
      const target = pendingTarget(entry, path, incomingRecord, previousRecord);
      if (!target || arePatchValuesDeepEqual(readPatchPath(incomingRecord, target), value)) {
        changed = true;
        continue;
      }
      // Older entries did not record the episode. Pin it before reusing the original bed.
      const source = path.split('.')[1];
      if (target !== path && source && !entry.episodeByBed[source]) {
        const destination = target.split('.')[1];
        const episode =
          destination && resolveAccreditedClinicalEpisodeId(incomingRecord.beds[destination]);
        if (episode) {
          entry.episodeByBed[source] = episode;
          changed = true;
        }
      }
      patch[path] = value;
    }
    return Object.keys(patch).length ? [{ ...entry, patch: patch as DailyRecordPatch }] : [];
  });

  if (!changed) return;
  writeMemoryEntriesForDate(date, nextEntries);
  writePersistedEntriesForDate(date, nextEntries);
};

export const applyPendingExplicitCensusPatch = (
  date: string,
  incomingRecord: DailyRecord,
  previousRecord: DailyRecord | undefined,
  matchesEpisode = isSameEpisodeForExplicitCensusPatch
): DailyRecord => {
  const patch = collectPendingExplicitCensusPatch(
    date,
    incomingRecord,
    previousRecord,
    matchesEpisode
  );
  if (Object.keys(patch).length === 0) {
    return incomingRecord;
  }

  return applyPatches(incomingRecord, patch);
};
