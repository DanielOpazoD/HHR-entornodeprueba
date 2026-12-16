import { isMovementDeleted } from '@/domain/movements/movementTombstonePolicy';
import type { ConflictResolutionTraceContext } from '@/services/repositories/conflictResolutionTrace';
import {
  hasSameComparableValue,
  indexItemsById,
} from '@/services/repositories/conflictResolutionUtils';

const indexMovementsByExplicitId = <T>(raw: unknown): Map<string, T> | null => {
  const items = raw == null ? [] : Array.isArray(raw) ? (raw as T[]) : null;
  if (!items) return null;
  const byId = new Map<string, T>();
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || !('id' in item)) {
      return null;
    }
    const rawId = (item as { id?: unknown }).id;
    const id =
      typeof rawId === 'string'
        ? rawId.trim()
        : typeof rawId === 'number' && Number.isFinite(rawId)
          ? String(rawId)
          : '';
    if (!id || byId.has(id)) return null;
    byId.set(id, item);
  }
  return byId;
};

/**
 * Three-way per-item reconciliation for movement lists (`discharges`, `transfers`, `cma`) under
 * SAVE-02. Edits, additions, or removals on distinct movement IDs combine cleanly without losing
 * either writer's work; any conflicting edit to the same movement ID (or any entry lacking a
 * unique explicit ID) returns `null` so the caller fails closed into conflict review.
 */
export const reconcileMovementListThreeWay = <T = Record<string, unknown>>(
  baseRaw: unknown,
  storedRaw: unknown,
  incomingRaw: unknown
): T[] | null => {
  const base = indexMovementsByExplicitId<T>(baseRaw);
  const stored = indexMovementsByExplicitId<T>(storedRaw);
  const incoming = indexMovementsByExplicitId<T>(incomingRaw);
  if (!base || !stored || !incoming) return null;

  const unionOrder = new Set([...stored.keys(), ...incoming.keys()]);
  const merged: T[] = [];
  for (const id of unionOrder) {
    const baseItem = base.get(id);
    const storedItem = stored.get(id);
    const incomingItem = incoming.get(id);
    // If both sides edited the same movement they must agree, including on removal.
    if (
      hasSameComparableValue(incomingItem, baseItem) ||
      hasSameComparableValue(storedItem, incomingItem)
    ) {
      if (storedItem !== undefined) merged.push(storedItem);
    } else if (hasSameComparableValue(storedItem, baseItem)) {
      if (incomingItem !== undefined) merged.push(incomingItem);
    } else {
      return null;
    }
  }

  return merged;
};

const chooseMovementByPolicy = <T>(remote: T, local: T, preferLocal: boolean): T => {
  const remoteDeleted = isMovementDeleted(remote);
  const localDeleted = isMovementDeleted(local);

  if (remoteDeleted && !localDeleted) return remote;
  if (localDeleted && !remoteDeleted) return local;
  return preferLocal ? local : remote;
};

export const mergeMovementArrayById = <T>(
  remote: T[] = [],
  local: T[] = [],
  preferLocal: boolean,
  traceContext?: ConflictResolutionTraceContext,
  path = ''
): T[] => {
  traceContext?.add({
    path,
    strategy: 'merge_array_by_id',
    winner: 'merged',
    reason: preferLocal
      ? 'local_changed_path_preserve_remote_tombstones'
      : 'remote_snapshot_priority_preserve_local_movements',
  });
  // Collapse duplicates within each snapshot before deciding which side wins a deletion.
  const merged = indexItemsById<T | undefined>(remote);
  for (const [id, item] of indexItemsById(local)) {
    const stored = merged.get(id);
    merged.set(
      id,
      stored && item ? chooseMovementByPolicy(stored, item, preferLocal) : (item ?? stored)
    );
  }
  return Array.from(merged.values()).filter((item): item is T => item !== undefined);
};
