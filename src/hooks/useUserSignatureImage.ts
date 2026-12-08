import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type Context,
} from 'react';
import * as AuthModule from '@/context/AuthContext';
import type { AuthContextType } from '@/context/AuthContext';
import { BOOTSTRAP_PLACEHOLDER_UID } from '@/constants/security';
import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import {
  describeUserSignatureFileProblem,
  userSignatureService,
  type UserSignatureAssetKind,
  type UserSignatureService,
} from '@/services/user-profile/userSignatureService';

export type UserSignatureImage =
  { status: 'none' | 'loading' | 'error'; url: null } | { status: 'ready'; url: string };

const NONE: UserSignatureImage = { status: 'none', url: null };
const LOADING: UserSignatureImage = { status: 'loading', url: null };

// Lightweight in-memory revision signal (no bytes, no persistence) so open document dialogs
// immediately reflect changes saved in UserSignatureDialog without reloading the page.
let assetStoreRevision = 0;
const assetStoreListeners = new Set<() => void>();

export const notifyUserSignatureAssetsChanged = (): void => {
  assetStoreRevision += 1;
  for (const listener of assetStoreListeners) listener();
};

const subscribeToAssetStore = (listener: () => void) => {
  assetStoreListeners.add(listener);
  return () => {
    assetStoreListeners.delete(listener);
  };
};

const getAssetStoreRevision = () => assetStoreRevision;

const loadUserAsset = (
  service: UserSignatureService,
  uid: string,
  kind: UserSignatureAssetKind
): Promise<Blob | null> => (kind === 'signature' ? service.load(uid) : service.load(uid, kind));

const saveUserAsset = (
  service: UserSignatureService,
  uid: string,
  file: File,
  kind: UserSignatureAssetKind
): Promise<void> =>
  kind === 'signature' ? service.save(uid, file) : service.save(uid, file, kind);

const removeUserAsset = (
  service: UserSignatureService,
  uid: string,
  kind: UserSignatureAssetKind
): Promise<void> => (kind === 'signature' ? service.remove(uid) : service.remove(uid, kind));

/**
 * The person's signature (or stamp) as an object URL, held only while the caller is mounted.
 * A session change or another uid drops it in the same render and revokes the URL, so on a
 * shared computer the next person never sees it. A failed read is `error`, never `none`.
 */
export const useUserSignatureImage = (
  uid: string | null | undefined,
  reloadToken = 0,
  service: UserSignatureService = userSignatureService,
  kind: UserSignatureAssetKind = 'signature'
): UserSignatureImage => {
  const epoch = useSessionEpoch();
  const storeRevision = useSyncExternalStore(
    subscribeToAssetStore,
    getAssetStoreRevision,
    getAssetStoreRevision
  );
  const key = uid ? `${uid}|${kind}|${epoch}|${reloadToken}|${storeRevision}` : '';
  const [loaded, setLoaded] = useState<{ key: string; image: UserSignatureImage }>({
    key: '',
    image: NONE,
  });

  useEffect(() => {
    if (!uid) return;
    let active = true;
    let objectUrl: string | null = null;
    loadUserAsset(service, uid, kind).then(
      blob => {
        if (!active) return;
        if (blob) objectUrl = URL.createObjectURL(blob);
        setLoaded({ key, image: objectUrl ? { status: 'ready', url: objectUrl } : NONE });
      },
      () => {
        if (active) setLoaded({ key, image: { status: 'error', url: null } });
      }
    );
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [uid, kind, key, service]);

  if (!uid) return NONE;
  return loaded.key === key ? loaded.image : LOADING;
};

const FALLBACK_AUTH_CONTEXT = createContext<AuthContextType | undefined>(undefined);

const resolveAuthContext = (): Context<AuthContextType | undefined> => {
  try {
    return AuthModule.AuthContext ?? FALLBACK_AUTH_CONTEXT;
  } catch {
    return FALLBACK_AUTH_CONTEXT;
  }
};

/** Resolve the authenticated real user uid (never placeholder uid). */
export const useCurrentSignatureUid = (): string | null => {
  const uid = useContext(resolveAuthContext())?.currentUser?.uid;
  return uid && uid !== BOOTSTRAP_PLACEHOLDER_UID ? uid : null;
};

/** The signed-in person's own signature; nobody else's is ever read. */
export const useCurrentUserSignatureImage = (): UserSignatureImage =>
  useUserSignatureImage(useCurrentSignatureUid());

/** Both signature and professional stamp for a specific uid. */
export const useUserSignatureAssets = (
  uid: string | null | undefined,
  reloadToken = 0,
  service: UserSignatureService = userSignatureService
): { signature: UserSignatureImage; stamp: UserSignatureImage } => {
  const signature = useUserSignatureImage(uid, reloadToken, service, 'signature');
  const stamp = useUserSignatureImage(uid, reloadToken, service, 'stamp');
  return { signature, stamp };
};

/** The signed-in person's own signature and professional stamp; nobody else's is ever read. */
export const useCurrentUserSignatureAssets = (): {
  uid: string | null;
  signature: UserSignatureImage;
  stamp: UserSignatureImage;
} => {
  const uid = useCurrentSignatureUid();
  const { signature, stamp } = useUserSignatureAssets(uid);
  return { uid, signature, stamp };
};

export const useUserSignatureEditor = (
  uid: string,
  service: UserSignatureService = userSignatureService
) => {
  const [reloadTokens, setReloadTokens] = useState<Record<UserSignatureAssetKind, number>>({
    signature: 0,
    stamp: 0,
  });
  const [busyKind, setBusyKind] = useState<UserSignatureAssetKind | null>(null);
  const [messages, setMessages] = useState<Record<UserSignatureAssetKind, string | null>>({
    signature: null,
    stamp: null,
  });

  const signature = useUserSignatureImage(uid, reloadTokens.signature, service, 'signature');
  const stamp = useUserSignatureImage(uid, reloadTokens.stamp, service, 'stamp');

  const run = useCallback(
    async (kind: UserSignatureAssetKind, operation: () => Promise<void>, failure: string) => {
      setBusyKind(kind);
      setMessages(prev => ({ ...prev, [kind]: null }));
      try {
        await operation();
        setReloadTokens(prev => ({ ...prev, [kind]: prev[kind] + 1 }));
        if (service === userSignatureService) {
          notifyUserSignatureAssetsChanged();
        }
      } catch {
        setMessages(prev => ({ ...prev, [kind]: failure }));
      } finally {
        setBusyKind(null);
      }
    },
    [service]
  );

  const saveAsset = useCallback(
    (kind: UserSignatureAssetKind, file: File | undefined) => {
      if (!file) return;
      const problem = describeUserSignatureFileProblem(file, kind);
      if (problem) {
        setMessages(prev => ({ ...prev, [kind]: problem }));
        return;
      }
      const failure =
        kind === 'stamp' ? 'No se pudo guardar el timbre.' : 'No se pudo guardar la firma.';
      void run(kind, () => saveUserAsset(service, uid, file, kind), failure);
    },
    [run, service, uid]
  );

  const removeAsset = useCallback(
    (kind: UserSignatureAssetKind) => {
      const failure =
        kind === 'stamp' ? 'No se pudo eliminar el timbre.' : 'No se pudo eliminar la firma.';
      void run(kind, () => removeUserAsset(service, uid, kind), failure);
    },
    [run, service, uid]
  );

  const saveFile = useCallback(
    (file: File | undefined) => saveAsset('signature', file),
    [saveAsset]
  );

  const removeSignature = useCallback(() => removeAsset('signature'), [removeAsset]);

  return {
    signature,
    stamp,
    busy: busyKind !== null,
    busyKind,
    message: messages.signature ?? messages.stamp,
    signatureMessage: messages.signature,
    stampMessage: messages.stamp,
    saveFile,
    removeSignature,
    saveAsset,
    removeAsset,
  };
};
