/**
 * Persistencia y suscripción diferida para la visibilidad global de la biblioteca clínica.
 *
 * - Cero lecturas al arranque del censo: Firestore se importa y suscribe solo al
 *   abrir Documentos o Calculadoras UCI.
 * - Caché local en `localStorage` (`hhr:library-visibility:v1:{projectId}:{hospitalId}`)
 *   sin PHI (solo revisión e IDs validados), actualizada únicamente con snapshots
 *   confirmados por servidor. Un error o ausencia desde caché jamás borra la última
 *   configuración válida conocida.
 * - Guardado administrativo transaccional con control de revisión optimista.
 */

import { getSettingsDocPath, SETTINGS_DOCS } from '@/constants/firestorePaths';
import { BOOTSTRAP_PLACEHOLDER_UID } from '@/constants/security';
import { defaultFirebaseConfigRuntimeAdapter } from '@/services/firebase-runtime/firebaseConfigRuntimeAdapter';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { getVisibleAppModules, isAdminAppRole } from '@/shared/access/operationalAccessPolicy';
import { isE2ELocalOnlySyncForced } from '@/shared/runtime/e2eRuntime';
import type { UserRole } from '@/types/authRoleTypes';
import { createLocalStorageSyncStore, type LocalStorageSyncStore } from '@/utils/localStorageStore';
import {
  CLINICAL_LIBRARY_VISIBILITY_SCHEMA_VERSION,
  EMPTY_CLINICAL_LIBRARY_VISIBILITY,
  decodeClinicalLibraryVisibility,
  encodeClinicalLibraryVisibility,
  type ClinicalLibraryVisibility,
  type ClinicalLibraryVisibilitySnapshot,
} from '../domain/libraryVisibility';

export interface ClinicalLibraryVisibilityActor {
  authorized: boolean;
  role?: UserRole;
  uid?: string;
}

export interface ClinicalLibraryVisibilitySnapshotMeta {
  fromCache: boolean;
}

export type CachedVisibilityRecord =
  { hasValue: false } | { hasValue: true; snapshot: ClinicalLibraryVisibilitySnapshot };

export class ClinicalLibraryVisibilityConflictError extends Error {
  override name = 'ClinicalLibraryVisibilityConflictError';

  constructor() {
    super(
      'La configuración de visibilidad cambió en otra sesión. Revisa los cambios antes de guardar.'
    );
  }
}

const CACHE_MISS: CachedVisibilityRecord = { hasValue: false };
const cacheStores = new Map<string, LocalStorageSyncStore<CachedVisibilityRecord>>();
const SYNTHETIC_CHANGED_EVENT = 'hhr-synthetic-clinical-library-visibility-changed';

export const resolveLibraryVisibilityProjectId = (): string => {
  const runtimeProjectId =
    defaultFirebaseConfigRuntimeAdapter.getOptionalApp()?.options?.projectId?.trim() ?? '';
  if (runtimeProjectId) return runtimeProjectId;
  const envProjectId = String(import.meta.env.VITE_FIREBASE_PROJECT_ID || '').trim();
  return envProjectId || 'hhr-pruebas';
};

export const buildLibraryVisibilityCacheKey = (
  hospitalId: string,
  projectId: string = resolveLibraryVisibilityProjectId()
): string => `hhr:library-visibility:v1:${projectId}:${hospitalId}`;

const getCacheStore = (
  hospitalId: string,
  projectId?: string
): LocalStorageSyncStore<CachedVisibilityRecord> => {
  const key = buildLibraryVisibilityCacheKey(hospitalId, projectId);
  const existing = cacheStores.get(key);
  if (existing) return existing;

  const store = createLocalStorageSyncStore<CachedVisibilityRecord>(key, {
    fallback: CACHE_MISS,
    parse: raw => {
      if (!raw) return CACHE_MISS;
      const snapshot = decodeClinicalLibraryVisibility(JSON.parse(raw), {
        allowZeroRevision: true,
      });
      return { hasValue: true, snapshot };
    },
    serialize: value => {
      if (!value.hasValue) return '';
      return JSON.stringify({
        schemaVersion: CLINICAL_LIBRARY_VISIBILITY_SCHEMA_VERSION,
        revision: value.snapshot.revision,
        hiddenEntryIds: [...value.snapshot.hiddenEntryIds],
        hiddenScoreIds: [...value.snapshot.hiddenScoreIds],
      });
    },
  });
  cacheStores.set(key, store);
  return store;
};

export const readCachedClinicalLibraryVisibility = (
  hospitalId: string,
  projectId?: string
): CachedVisibilityRecord => getCacheStore(hospitalId, projectId).getSnapshot();

export const writeCachedClinicalLibraryVisibility = (
  hospitalId: string,
  snapshot: ClinicalLibraryVisibilitySnapshot,
  projectId?: string
): void => {
  getCacheStore(hospitalId, projectId).set({ hasValue: true, snapshot });
};

/** Solo para pruebas que limpian `localStorage` entre ejecuciones. */
export const resetClinicalLibraryVisibilityCacheRegistryForTests = (): void => {
  cacheStores.clear();
};

export const canReadClinicalLibraryVisibility = (actor: ClinicalLibraryVisibilityActor): boolean =>
  actor.authorized &&
  Boolean(actor.uid) &&
  actor.uid !== BOOTSTRAP_PLACEHOLDER_UID &&
  getVisibleAppModules(actor.role).includes('CENSUS');

export const isSyntheticStoreEnabled = (): boolean =>
  typeof window !== 'undefined' &&
  ['127.0.0.1', 'localhost'].includes(window.location.hostname) &&
  isE2ELocalOnlySyncForced();

const syntheticKey = (hospitalId: string) =>
  `hhr-synthetic-clinical-library-visibility:${hospitalId}`;

const readSyntheticVisibility = (hospitalId: string): ClinicalLibraryVisibilitySnapshot => {
  const stored = window.localStorage.getItem(syntheticKey(hospitalId));
  return decodeClinicalLibraryVisibility(stored === null ? undefined : JSON.parse(stored));
};

const compareRevision = (
  current: ClinicalLibraryVisibilitySnapshot,
  expectedRevision: number
): void => {
  if (current.revision !== expectedRevision) {
    throw new ClinicalLibraryVisibilityConflictError();
  }
};

export const loadFirestoreStore = async () => {
  const [firestore, { defaultFirestoreServiceRuntime: runtime }] = await Promise.all([
    import('firebase/firestore'),
    import('@/services/storage/firestore/firestoreServiceRuntime'),
  ]);
  await runtime.ready;
  return { ...firestore, db: runtime.getDb() };
};

export const subscribeClinicalLibraryVisibility = (
  hospitalId: string,
  actor: ClinicalLibraryVisibilityActor,
  onNext: (
    snapshot: ClinicalLibraryVisibilitySnapshot,
    meta: ClinicalLibraryVisibilitySnapshotMeta
  ) => void,
  onError: (error: unknown) => void
): (() => void) => {
  if (!canReadClinicalLibraryVisibility(actor)) {
    onError(new Error('No tienes acceso a la visibilidad de la biblioteca clínica.'));
    return () => undefined;
  }

  const session = guardAuthoringSession();
  if (isSyntheticStoreEnabled()) {
    const publish = () => {
      if (!session.isCurrent()) return;
      try {
        const snapshot = readSyntheticVisibility(hospitalId);
        writeCachedClinicalLibraryVisibility(hospitalId, snapshot);
        onNext(snapshot, { fromCache: false });
      } catch (cause) {
        onError(cause);
      }
    };
    const onStorage = ({ key }: StorageEvent) => {
      if (key === syntheticKey(hospitalId) || key === null) publish();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener(SYNTHETIC_CHANGED_EVENT, publish);
    publish();
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(SYNTHETIC_CHANGED_EVENT, publish);
    };
  }

  let active = true;
  let unsubscribe = () => {};
  const canPublish = () => active && session.isCurrent();
  const reportError = (cause: unknown) => {
    if (canPublish()) onError(cause);
  };

  void loadFirestoreStore()
    .then(({ db, doc, onSnapshot }) => {
      if (!canPublish()) return;
      const ref = doc(
        db,
        getSettingsDocPath(SETTINGS_DOCS.CLINICAL_LIBRARY_VISIBILITY, hospitalId)
      );
      unsubscribe = onSnapshot(
        ref,
        { includeMetadataChanges: true },
        snapshot => {
          if (!canPublish() || snapshot.metadata.hasPendingWrites) return;
          if (snapshot.metadata.fromCache) {
            if (snapshot.exists()) {
              try {
                const decoded = decodeClinicalLibraryVisibility(snapshot.data());
                const confirmedCache = readCachedClinicalLibraryVisibility(hospitalId);
                if (
                  confirmedCache.hasValue &&
                  decoded.revision < confirmedCache.snapshot.revision
                ) {
                  return;
                }
                onNext(decoded, { fromCache: true });
              } catch (cause) {
                reportError(cause);
              }
              return;
            }
            if (typeof navigator !== 'undefined' && !navigator.onLine) {
              reportError(
                new Error('Sin conexión para verificar la visibilidad de documentos y scores.')
              );
            }
            return;
          }
          try {
            const decoded = snapshot.exists()
              ? decodeClinicalLibraryVisibility(snapshot.data())
              : EMPTY_CLINICAL_LIBRARY_VISIBILITY;
            writeCachedClinicalLibraryVisibility(hospitalId, decoded);
            onNext(decoded, { fromCache: false });
          } catch (cause) {
            reportError(cause);
          }
        },
        reportError
      );
    })
    .catch(reportError);

  return () => {
    active = false;
    unsubscribe();
  };
};

export const saveClinicalLibraryVisibility = async (
  hospitalId: string,
  actor: ClinicalLibraryVisibilityActor,
  visibility: ClinicalLibraryVisibility,
  expectedRevision: number
): Promise<ClinicalLibraryVisibilitySnapshot> => {
  if (!canReadClinicalLibraryVisibility(actor) || !isAdminAppRole(actor.role)) {
    throw new Error('Solo una persona administradora puede modificar la visibilidad global.');
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine && !isSyntheticStoreEnabled()) {
    throw new Error('Necesitas conexión para guardar los cambios de visibilidad.');
  }

  const session = guardAuthoringSession();
  session.check();

  const nextRevision = expectedRevision + 1;
  const encoded = encodeClinicalLibraryVisibility(visibility, nextRevision, actor.uid!);
  const saved: ClinicalLibraryVisibilitySnapshot = {
    revision: encoded.revision,
    hiddenEntryIds: encoded.hiddenEntryIds,
    hiddenScoreIds: encoded.hiddenScoreIds,
  };

  if (isSyntheticStoreEnabled()) {
    const saveLocal = () => {
      session.check();
      compareRevision(readSyntheticVisibility(hospitalId), expectedRevision);
      window.localStorage.setItem(
        syntheticKey(hospitalId),
        JSON.stringify({ ...encoded, updatedAt: new Date().toISOString() })
      );
      writeCachedClinicalLibraryVisibility(hospitalId, saved);
      window.dispatchEvent(new Event(SYNTHETIC_CHANGED_EVENT));
      return saved;
    };
    const locks = window.navigator.locks;
    return locks ? locks.request(syntheticKey(hospitalId), saveLocal) : saveLocal();
  }

  const { db, doc, runTransaction, serverTimestamp } = await loadFirestoreStore();
  session.check();
  const ref = doc(db, getSettingsDocPath(SETTINGS_DOCS.CLINICAL_LIBRARY_VISIBILITY, hospitalId));

  await runTransaction(db, async transaction => {
    session.check();
    const currentSnap = await transaction.get(ref);
    session.check();
    const current = currentSnap.exists()
      ? decodeClinicalLibraryVisibility(currentSnap.data())
      : EMPTY_CLINICAL_LIBRARY_VISIBILITY;
    compareRevision(current, expectedRevision);
    transaction.set(ref, { ...encoded, updatedAt: serverTimestamp() });
  });

  session.check();
  writeCachedClinicalLibraryVisibility(hospitalId, saved);
  return saved;
};
