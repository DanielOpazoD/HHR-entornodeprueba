import { useEffect, useState } from 'react';

interface UseAuthenticatedStorageUrlParams {
  storagePath?: string | null;
  fallbackUrl?: string | null;
  loadBlob: (storagePath: string) => Promise<Blob>;
}

interface AuthenticatedStorageUrlState {
  url: string | null;
  loading: boolean;
  error: string | null;
}

/**
 * Resolves a Firebase Storage object through an authenticated SDK `getBlob` call
 * and manages the lifecycle of its in-memory `ObjectURL` (revoking on change or
 * unmount). Falls back to a legacy URL only when `storagePath` is absent so
 * revoked Storage rules can never be bypassed through a stale bearer link.
 */
export const useAuthenticatedStorageUrl = ({
  storagePath,
  fallbackUrl,
  loadBlob,
}: UseAuthenticatedStorageUrlParams): AuthenticatedStorageUrlState => {
  const normalizedPath = storagePath?.trim() || '';
  const [resolved, setResolved] = useState<{
    path: string;
    url: string | null;
    error: string | null;
  }>({ path: '', url: null, error: null });

  useEffect(() => {
    if (!normalizedPath) {
      return;
    }

    let cancelled = false;
    let objectUrl: string | null = null;

    loadBlob(normalizedPath)
      .then(blob => {
        if (cancelled) return;
        if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
          setResolved({ path: normalizedPath, url: null, error: null });
          return;
        }
        objectUrl = URL.createObjectURL(blob);
        setResolved({ path: normalizedPath, url: objectUrl, error: null });
      })
      .catch(() => {
        if (cancelled) return;
        setResolved({
          path: normalizedPath,
          url: null,
          error: 'No se pudo cargar el archivo clínico.',
        });
      });

    return () => {
      cancelled = true;
      if (objectUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [loadBlob, normalizedPath]);

  if (!normalizedPath) {
    return {
      url: fallbackUrl?.trim() || null,
      loading: false,
      error: null,
    };
  }

  const isSettledForCurrentPath = resolved.path === normalizedPath;
  return {
    url: isSettledForCurrentPath ? resolved.url : null,
    loading: !isSettledForCurrentPath,
    error: isSettledForCurrentPath ? resolved.error : null,
  };
};
