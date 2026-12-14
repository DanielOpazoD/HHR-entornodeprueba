import { guardUnsavedChanges } from '@/shared/runtime/guardUnsavedChanges';
import { useSyncExternalStore } from 'react';

export const SYNC_READ_ONLY_MESSAGE =
  'Eloísa está sincronizando. Espera a que termine para editar.';
// The snapshot must wait for both edits and writes that have already started.
type Flush = () => boolean | void | Promise<boolean | void>;
const edits = new Set<Flush>();
export const registerPendingCensusEdit = (flush: Flush) => {
  const release = guardUnsavedChanges();
  edits.add(flush);
  return () => {
    edits.delete(flush);
    release?.();
  };
};
// Register the original promise so preflight never submits a second mutation.
export const trackCensusWrite = (write: Promise<void>) => {
  const unregister = registerPendingCensusEdit(() => write);
  void write.then(unregister, unregister);
  return write;
};

export const flushPendingCensusEdits = () =>
  edits.size
    ? Promise.allSettled([...edits].map(async flush => flush())).then(
        results =>
          !edits.size &&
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
