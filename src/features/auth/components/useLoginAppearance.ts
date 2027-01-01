import { useEffect, useState } from 'react';
import { resolveSantiagoHttpEndpoint } from '@/services/firebase-runtime/santiagoHttpEndpoint';
import { builtInImage, isUploadedImage, type Scenes } from '@/shared/loginAppearance/model';
import type { LoginBackgroundMode } from '@/hooks/controllers/loginBackgroundModeController';

const endpoint = () =>
  resolveSantiagoHttpEndpoint('eloisaExtensionPolicySantiago', '?surface=login', {
    allowLocalEmulator: true,
  });

/** A missing policy, a cold function or a failed image never delays the form. */
export function useLoginAppearance(mode: LoginBackgroundMode, signingIn: boolean) {
  const [scenes, setScenes] = useState<Scenes | null>(null);
  const [loaded, setLoaded] = useState('');
  useEffect(() => {
    if (
      signingIn ||
      import.meta.env.MODE === 'test' ||
      (import.meta.env.DEV && !import.meta.env.VITE_FUNCTIONS_EMULATOR_HOST)
    )
      return;
    let request: AbortController | undefined;
    const refresh = async () => {
      if (document.hidden || !navigator.onLine) return;
      request?.abort();
      const controller = new AbortController();
      request = controller;
      const timeout = window.setTimeout(() => controller.abort(), 8000);
      try {
        const result = await fetch(endpoint(), {
          credentials: 'omit',
          signal: controller.signal,
          referrerPolicy: 'no-referrer',
        });
        if (!result.ok) return;
        const next: Scenes | null = await result.json();
        if (!controller.signal.aborted && (!next || (next.day?.image && next.night?.image))) {
          setScenes(next);
        }
      } catch {
        // The local scenery is always available.
      } finally {
        window.clearTimeout(timeout);
      }
    };
    void refresh();
    const interval = window.setInterval(refresh, 60000);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('online', refresh);
    return () => {
      request?.abort();
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('online', refresh);
    };
  }, [signingIn]);

  const scene = scenes?.[mode];
  const id = scene?.image ?? '';
  const url = builtInImage(id) ?? (isUploadedImage(id) ? endpoint() + '&image=' + id : '');
  useEffect(() => {
    if (!url || signingIn || loaded === url) return;
    const photo = new Image();
    photo.onload = () => setLoaded(url);
    photo.src = url;
    return () => {
      photo.onload = null;
    };
    // Each successful poll or reconnect supplies a fresh scene. Only an
    // image that still hasn't loaded needs another attempt.
  }, [scene, url, loaded, signingIn]);
  return { scene, image: url && loaded === url ? url : undefined };
}
