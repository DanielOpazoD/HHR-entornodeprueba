import { useEffect, useState } from 'react';
import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import {
  readImage,
  resolveStorageImage,
  type StorageImageKind,
} from '@/services/storage/storageImageSource';

// Only a mounted consumer owns the object URL. Never persist it or reuse it across sessions.
export function useStorageImage(source: string, kind: StorageImageKind, load = readImage) {
  const epoch = useSessionEpoch();
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; url: string } | null>(null);
  const image = resolveStorageImage(source, kind);
  const path = image?.path;
  const bucket = image?.bucket;
  const key = JSON.stringify([epoch, bucket, path, image?.version, attempt]);
  if (loaded && loaded.key !== key) setLoaded(null);

  useEffect(() => {
    if (!bucket || !path) return;
    let active = true;
    let url = '';
    void load(bucket, path)
      .then(blob => {
        if (!active) return;
        url = URL.createObjectURL(blob);
        setLoaded({ key, url });
      })
      .catch(() => {
        if (active) setLoaded({ key, url: '' });
      });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [key, bucket, path, load]);

  return {
    url: image?.direct ?? (loaded?.key === key ? loaded.url : ''),
    failed: !image || (loaded?.key === key && !loaded.url),
    retry: () => setAttempt(previous => previous + 1),
  };
}
