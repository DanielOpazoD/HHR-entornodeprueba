/**
 * Favoritos personales del usuario en Documentos, persistidos localmente
 * (`hhr:library-favorites:v1:{projectId}:{hospitalId}:{uid}`).
 *
 * Nunca contiene PHI y preserva IDs aunque administración los oculte temporalmente,
 * de modo que reaparezcan como favoritos si vuelven a habilitarse.
 */

import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { getActiveHospitalId } from '@/constants/firestorePaths';
import { BOOTSTRAP_PLACEHOLDER_UID } from '@/constants/security';
import { useAuth, type AuthContextType } from '@/context/AuthContext';
import { createLocalStorageSyncStore, type LocalStorageSyncStore } from '@/utils/localStorageStore';
import { isUploadedId } from '../domain/libraryDocuments';
import { getLibraryEntriesForMode } from '../domain/libraryCatalog';
import { resolveLibraryVisibilityProjectId } from '../services/libraryVisibilityService';

const DOCUMENT_ENTRY_ID_SET: ReadonlySet<string> = new Set(
  getLibraryEntriesForMode('documents').map(entry => entry.id)
);

const EMPTY_FAVORITES: readonly string[] = [];
const favoriteStores = new Map<string, LocalStorageSyncStore<readonly string[]>>();

const useOptionalAuth = (): AuthContextType | undefined => {
  try {
    return useAuth();
  } catch {
    return undefined;
  }
};

export const buildLibraryFavoritesStorageKey = (
  hospitalId: string,
  uid: string,
  projectId: string = resolveLibraryVisibilityProjectId()
): string => `hhr:library-favorites:v1:${projectId}:${hospitalId}:${uid}`;

const parseFavorites = (raw: string | null): readonly string[] => {
  if (!raw) return EMPTY_FAVORITES;
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) return EMPTY_FAVORITES;
  const seen = new Set<string>();
  const valid: string[] = [];
  for (const item of parsed) {
    if (
      typeof item === 'string' &&
      (DOCUMENT_ENTRY_ID_SET.has(item) || isUploadedId(item)) &&
      !seen.has(item)
    ) {
      seen.add(item);
      valid.push(item);
    }
  }
  return valid;
};

const getFavoriteStore = (key: string): LocalStorageSyncStore<readonly string[]> => {
  const existing = favoriteStores.get(key);
  if (existing) return existing;
  const store = createLocalStorageSyncStore<readonly string[]>(key, {
    fallback: EMPTY_FAVORITES,
    parse: parseFavorites,
    serialize: value => JSON.stringify(value),
  });
  favoriteStores.set(key, store);
  return store;
};

export const resetLibraryFavoritesRegistryForTests = (): void => {
  favoriteStores.clear();
};

export const useLibraryFavorites = (hospitalId: string = getActiveHospitalId()) => {
  const auth = useOptionalAuth();
  const rawUid = auth?.currentUser?.uid;
  const uid = rawUid && rawUid !== BOOTSTRAP_PLACEHOLDER_UID ? rawUid : 'local';
  const storageKey = buildLibraryFavoritesStorageKey(hospitalId, uid);
  const store = useMemo(() => getFavoriteStore(storageKey), [storageKey]);

  const favoriteList = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getServerSnapshot
  );

  const favoriteIds = useMemo<ReadonlySet<string>>(() => new Set(favoriteList), [favoriteList]);

  const toggleFavorite = useCallback(
    (entryId: string) => {
      if (!DOCUMENT_ENTRY_ID_SET.has(entryId) && !isUploadedId(entryId)) return;
      const current = store.getSnapshot();
      const next = current.includes(entryId)
        ? current.filter(id => id !== entryId)
        : [...current, entryId];
      store.set(next);
    },
    [store]
  );

  return {
    favoriteIds,
    toggleFavorite,
  };
};
