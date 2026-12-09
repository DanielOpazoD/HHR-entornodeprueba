import { useEffect, useSyncExternalStore } from 'react';
import {
  getFirestoreSyncState,
  setFirestoreSyncState,
  subscribeToRepositorySyncRuntime,
  type FirestoreSyncState,
} from '@/services/repositories/repositoryConfig';
import { defaultFirebaseConfigRuntimeAdapter } from '@/services/firebase-runtime/firebaseConfigRuntimeAdapter';
import { createScopedLogger } from '@/services/utils/loggerScope';

const isIgnorableWorkerShutdownImportError = (error: unknown): boolean => {
  const message = String(error);
  return message.includes('[vitest-worker]: Closing rpc while "fetch" was pending');
};

const appLogger = createScopedLogger('App');

const resolveSyncedFirestoreState = (
  remoteSyncState: FirestoreSyncState,
  isFirestoreReady: boolean
): FirestoreSyncState => {
  if (remoteSyncState.mode !== 'enabled') {
    return remoteSyncState;
  }

  if (isFirestoreReady) {
    return {
      mode: 'enabled',
      reason: 'ready',
    };
  }

  return {
    mode: 'bootstrapping',
    reason: 'auth_connecting',
  };
};

export const useFirestoreSyncState = (remoteSyncState: FirestoreSyncState): FirestoreSyncState => {
  const repositoryState = useSyncExternalStore(
    subscribeToRepositorySyncRuntime,
    getFirestoreSyncState
  );
  const { mode, reason } = remoteSyncState;
  useEffect(() => {
    let active = true;
    const syncState = () => {
      if (!active) {
        return true;
      }

      try {
        const nextState = resolveSyncedFirestoreState(
          { mode, reason },
          defaultFirebaseConfigRuntimeAdapter.getOptionalDb() !== null
        );
        setFirestoreSyncState(nextState);
        return nextState.mode === 'enabled';
      } catch (error) {
        if (isIgnorableWorkerShutdownImportError(error)) {
          return true;
        }
        appLogger.error('Failed to sync Firestore status', error);
        return true;
      }
    };

    // Only wait for Firestore initialization when remote sync is actually enabled.
    if (syncState() || mode !== 'enabled') return;

    void defaultFirebaseConfigRuntimeAdapter.readyFirestore.then(
      () => {
        syncState();
      },
      () => {
        // firebaseConfig already logs the error. The repositories can use their local copies.
        if (active) setFirestoreSyncState({ mode: 'local_only', reason: 'runtime_unavailable' });
      }
    );

    return () => {
      active = false;
    };
  }, [mode, reason]);

  // Session restrictions take effect during render, including while the publisher is catching up.
  if (remoteSyncState.mode !== 'enabled') {
    return remoteSyncState;
  }

  // Before the sync effect runs on the first render after login, repositoryState still holds the
  // initial 'local_only' default. Derive the live state synchronously so sticky post-remote
  // startup gates never unlock prematurely on transient bootstrapping renders.
  if (repositoryState.mode === 'local_only' && repositoryState.reason !== 'runtime_unavailable') {
    return resolveSyncedFirestoreState(
      remoteSyncState,
      defaultFirebaseConfigRuntimeAdapter.getOptionalDb() !== null
    );
  }

  return repositoryState;
};
