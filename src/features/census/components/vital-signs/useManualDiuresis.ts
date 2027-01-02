/** Diuresis added in HHR to a stay: kept for the session by encounter, saved in its balance. */
import { useContext, useSyncExternalStore } from 'react';
import { AuthContext } from '@/context/AuthContext';
import {
  addManualDiuresis,
  mergeManualDiuresis,
  voidManualDiuresis,
  type ManualDiuresis,
} from '@/services/repositories/fluidBalanceArchive';
import { onSessionChange, sessionEpochGuard } from '@/services/session/sessionStorageTransition';
import { canSaveFluidBalance } from '@/shared/access/operationalAccessPolicy';

const NONE: readonly ManualDiuresis[] = [];
const entries = new Map<string, readonly ManualDiuresis[]>();
const listeners = new Set<() => void>();
const announce = () => listeners.forEach(listener => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
onSessionChange(() => {
  entries.clear();
  announce();
});

/** Joins what was read: a read that started before an entry was added never takes it off. */
export const keepManualDiuresis = (encounterId: string, found: readonly ManualDiuresis[]): void => {
  if (!found.length) return;
  entries.set(encounterId, mergeManualDiuresis(entries.get(encounterId) ?? NONE, found));
  announce();
};

export const useManualDiuresis = (encounterId = '') => {
  const canEdit = canSaveFluidBalance(useContext(AuthContext)?.role) && Boolean(encounterId);
  const kept = useSyncExternalStore(subscribe, () => entries.get(encounterId) ?? NONE);
  const keep = async (change: Promise<ManualDiuresis[]>) => {
    const isSameSession = sessionEpochGuard();
    const found = await change;
    if (isSameSession()) keepManualDiuresis(encounterId, found);
  };
  return {
    entries: kept,
    canEdit,
    /** Repeating it with the same `id` never saves it twice. */
    add: (entry: Pick<ManualDiuresis, 'id' | 'at' | 'ml'>) =>
      keep(addManualDiuresis(encounterId, entry)),
    remove: (id: string) => keep(voidManualDiuresis(encounterId, id)),
  };
};
