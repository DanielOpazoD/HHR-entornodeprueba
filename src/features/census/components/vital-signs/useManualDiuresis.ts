/** Diuresis added in HHR to a stay: kept for the session by encounter, saved in its balance. */
import { useContext, useSyncExternalStore } from 'react';
import { AuthContext } from '@/context/AuthContext';
import {
  addManualDiuresis,
  mergeManualDiuresis,
  readSavedFluidBalance,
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
  /** The entry as it stays saved. A failed answer can hide a change that did arrive, so it looks. */
  const apply = async (
    id: string,
    change: Promise<ManualDiuresis[]>,
    isDone: (entry: ManualDiuresis) => boolean
  ): Promise<ManualDiuresis> => {
    const isSameSession = sessionEpochGuard();
    let failure: unknown;
    const found = await change.catch(async (error: unknown) => {
      failure = error;
      const stored = await readSavedFluidBalance(encounterId).catch(() => null);
      return stored?.manual ?? [];
    });
    if (!isSameSession()) throw new Error('La sesión cambió.');
    keepManualDiuresis(encounterId, found);
    const entry = found.find(item => item.id === id);
    if (!entry || !isDone(entry)) throw failure ?? new Error('No se pudo confirmar.');
    return entry;
  };
  return {
    entries: kept,
    canEdit,
    /** Repeating it with the same `id` never saves it twice: the first one saved is returned. */
    add: (entry: Pick<ManualDiuresis, 'id' | 'at' | 'ml'>) =>
      apply(entry.id, addManualDiuresis(encounterId, entry), () => true),
    remove: async (id: string): Promise<void> => {
      await apply(id, voidManualDiuresis(encounterId, id), entry => entry.isVoided);
    },
  };
};
