/**
 * Hook diferido de visibilidad institucional para Documentos y Calculadoras UCI.
 *
 * Solo abre una suscripción Firestore mientras `enabled` es verdadero y existe
 * una sesión clínica autorizada. Lee de inmediato el caché local para evitar
 * parpadeos sin conexión y limpia cualquier estado al cambiar usuario u hospital.
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { getActiveHospitalId } from '@/constants/firestorePaths';
import { useAuth, type AuthContextType } from '@/context/AuthContext';
import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import { isAdminAppRole } from '@/shared/access/operationalAccessPolicy';
import {
  EMPTY_CLINICAL_LIBRARY_VISIBILITY,
  MalformedClinicalLibraryVisibilityError,
  type ClinicalLibraryVisibility,
  type ClinicalLibraryVisibilitySnapshot,
} from '../domain/libraryVisibility';
import {
  canReadClinicalLibraryVisibility,
  readCachedClinicalLibraryVisibility,
  saveClinicalLibraryVisibility,
  subscribeClinicalLibraryVisibility,
  type ClinicalLibraryVisibilityActor,
} from '../services/libraryVisibilityService';

export type LibraryVisibilityStatus = 'idle' | 'loading' | 'cached' | 'ready' | 'degraded';

export interface UseLibraryVisibilityOptions {
  enabled: boolean;
  hospitalId?: string;
  onRemoteSnapshot?: (snapshot: ClinicalLibraryVisibilitySnapshot) => void;
}

export interface UseLibraryVisibilityResult {
  actor: ClinicalLibraryVisibilityActor;
  hospitalId: string;
  scopeKey: string;
  snapshot: ClinicalLibraryVisibilitySnapshot;
  status: LibraryVisibilityStatus;
  hasConfirmedCache: boolean;
  isOnline: boolean;
  isMalformed: boolean;
  notice: string | null;
  canManage: boolean;
  save: (
    next: ClinicalLibraryVisibility,
    expectedRevision?: number
  ) => Promise<ClinicalLibraryVisibilitySnapshot>;
}

const subscribeOnlineStatus = (listener: () => void): (() => void) => {
  if (typeof window === 'undefined') return () => undefined;
  window.addEventListener('online', listener);
  window.addEventListener('offline', listener);
  return () => {
    window.removeEventListener('online', listener);
    window.removeEventListener('offline', listener);
  };
};

const getOnlineSnapshot = (): boolean =>
  typeof navigator === 'undefined' ? true : navigator.onLine;

const getServerOnlineSnapshot = (): boolean => true;

interface InternalVisibilityState {
  scopeKey: string;
  snapshot: ClinicalLibraryVisibilitySnapshot;
  status: LibraryVisibilityStatus;
  hasConfirmedCache: boolean;
  malformedError: boolean;
}

const buildInitialState = (
  scopeKey: string,
  canSync: boolean,
  hospitalId: string
): InternalVisibilityState => {
  if (!canSync) {
    return {
      scopeKey,
      snapshot: EMPTY_CLINICAL_LIBRARY_VISIBILITY,
      status: 'idle',
      hasConfirmedCache: false,
      malformedError: false,
    };
  }
  const cached = readCachedClinicalLibraryVisibility(hospitalId);
  if (cached.hasValue) {
    return {
      scopeKey,
      snapshot: cached.snapshot,
      status: 'cached',
      hasConfirmedCache: true,
      malformedError: false,
    };
  }
  return {
    scopeKey,
    snapshot: EMPTY_CLINICAL_LIBRARY_VISIBILITY,
    status: 'loading',
    hasConfirmedCache: false,
    malformedError: false,
  };
};

const useOptionalAuth = (): AuthContextType | undefined => {
  try {
    return useAuth();
  } catch {
    return undefined;
  }
};

export const useLibraryVisibility = ({
  enabled,
  hospitalId = getActiveHospitalId(),
  onRemoteSnapshot,
}: UseLibraryVisibilityOptions): UseLibraryVisibilityResult => {
  const auth = useOptionalAuth();
  const sessionEpoch = useSessionEpoch();
  const isOnline = useSyncExternalStore(
    subscribeOnlineStatus,
    getOnlineSnapshot,
    getServerOnlineSnapshot
  );

  const actor: ClinicalLibraryVisibilityActor = useMemo(
    () => ({
      authorized: Boolean(auth?.isAuthenticated && auth?.currentUser),
      role: auth?.role,
      uid: auth?.currentUser?.uid,
    }),
    [auth?.currentUser, auth?.isAuthenticated, auth?.role]
  );

  const canSync = canReadClinicalLibraryVisibility(actor);
  const canManage = canSync && isAdminAppRole(actor.role);
  const scopeKey = `${hospitalId}:${actor.uid ?? 'anon'}:${sessionEpoch}`;

  const onRemoteSnapshotRef = useRef(onRemoteSnapshot);
  const latestStateRef = useRef<InternalVisibilityState | null>(null);
  useEffect(() => {
    onRemoteSnapshotRef.current = onRemoteSnapshot;
  }, [onRemoteSnapshot]);

  const [state, setState] = useState<InternalVisibilityState>(() =>
    buildInitialState(scopeKey, canSync, hospitalId)
  );

  const effectiveState =
    state.scopeKey === scopeKey ? state : buildInitialState(scopeKey, canSync, hospitalId);

  useEffect(() => {
    latestStateRef.current = effectiveState;
  }, [effectiveState]);

  useEffect(() => {
    if (!enabled || !canSync) return undefined;

    return subscribeClinicalLibraryVisibility(
      hospitalId,
      actor,
      (snapshot, meta) => {
        const current =
          latestStateRef.current?.scopeKey === scopeKey
            ? latestStateRef.current
            : buildInitialState(scopeKey, canSync, hospitalId);
        if (
          meta.fromCache &&
          current.hasConfirmedCache &&
          snapshot.revision < current.snapshot.revision
        ) {
          return;
        }
        const nextState: InternalVisibilityState = {
          scopeKey,
          snapshot,
          status: meta.fromCache ? 'cached' : 'ready',
          hasConfirmedCache: true,
          malformedError: false,
        };
        latestStateRef.current = nextState;
        setState(nextState);
        onRemoteSnapshotRef.current?.(snapshot);
      },
      cause => {
        const malformedError = cause instanceof MalformedClinicalLibraryVisibilityError;
        setState(previous => {
          const base =
            previous.scopeKey === scopeKey
              ? previous
              : buildInitialState(scopeKey, canSync, hospitalId);
          return {
            ...base,
            status: 'degraded',
            malformedError,
          };
        });
      }
    );
  }, [actor, canSync, enabled, hospitalId, scopeKey]);

  const save = useCallback(
    async (
      next: ClinicalLibraryVisibility,
      expectedRevision: number = effectiveState.snapshot.revision
    ): Promise<ClinicalLibraryVisibilitySnapshot> => {
      const saved = await saveClinicalLibraryVisibility(hospitalId, actor, next, expectedRevision);
      const nextState: InternalVisibilityState = {
        scopeKey,
        snapshot: saved,
        status: 'ready',
        hasConfirmedCache: true,
        malformedError: false,
      };
      latestStateRef.current = nextState;
      setState(nextState);
      return saved;
    },
    [actor, effectiveState.snapshot.revision, hospitalId, scopeKey]
  );

  const notice = useMemo(() => {
    if (effectiveState.malformedError) {
      return 'La configuración de visibilidad tiene un formato inválido; se mantiene la última versión válida.';
    }
    if (!isOnline || effectiveState.status === 'degraded') {
      if (effectiveState.hasConfirmedCache) {
        return 'Sin conexión · aplicando la última visibilidad guardada.';
      }
      return 'Sin conexión · no se pudo verificar si hay elementos ocultos por administración.';
    }
    return null;
  }, [
    effectiveState.hasConfirmedCache,
    effectiveState.malformedError,
    effectiveState.status,
    isOnline,
  ]);

  return {
    actor,
    hospitalId,
    scopeKey,
    snapshot: effectiveState.snapshot,
    status: effectiveState.status,
    hasConfirmedCache: effectiveState.hasConfirmedCache,
    isOnline,
    isMalformed: effectiveState.malformedError,
    notice,
    canManage,
    save,
  };
};
