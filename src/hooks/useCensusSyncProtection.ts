import { useSyncExternalStore } from 'react';

export const SYNC_READ_ONLY_MESSAGE =
  'Eloísa está sincronizando. Espera a que termine para editar.';
// Inline diagnosis is debounced. Submit an already typed edit before taking the snapshot.
type Flush = () => boolean | void | Promise<boolean | void>;
const drafts = new Set<Flush>();
export const registerPendingCensusEdit = (flush: Flush) => {
  drafts.add(flush);
  return () => {
    drafts.delete(flush);
  };
};
export const flushPendingCensusEdits = () =>
  drafts.size
    ? Promise.allSettled([...drafts].map(async flush => flush())).then(
        results =>
          !drafts.size &&
          results.every(result => result.status === 'fulfilled' && result.value !== false)
      )
    : null;

const listeners = new Set<() => void>();
const owners = new Set<symbol>();
const notify = () => listeners.forEach(listener => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const isCensusSyncProtected = () => owners.size > 0;
export const useCensusSyncProtection = () =>
  useSyncExternalStore(subscribe, isCensusSyncProtected, () => false);

// Capture, review and persistence overlap. The last owner releases manual editing in this
// tab, even when the user leaves the census before the clinical worker finishes.
export const protectCensusDuringSync = () => {
  const owner = Symbol();
  owners.add(owner);
  if (owners.size === 1) notify();
  return () => {
    if (owners.delete(owner) && !owners.size) notify();
  };
};
