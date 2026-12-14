import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { registerPendingCensusEdit } from '@/hooks/useCensusSyncProtection';

// Only the editor owns the draft. The sync preflight gets a decision, never clinical text.
export function useClinicalDraftGuard(
  panel: RefObject<HTMLElement | null>,
  dirty: boolean,
  saving: boolean
) {
  const [review, setReview] = useState<'close' | 'sync' | null>(null);
  const resolveSync = useRef<((allow: boolean) => void) | null>(null);
  const busy = useRef(saving);
  useLayoutEffect(() => {
    busy.current = saving;
  }, [saving]);
  const pending = dirty || saving;
  useLayoutEffect(() => {
    if (!pending) return;
    const unregister = registerPendingCensusEdit(() => {
      if (busy.current || resolveSync.current) return false;
      return new Promise<boolean>(resolve => {
        resolveSync.current = allow => {
          if (allow) unregister();
          resolve(allow);
        };
        setReview('sync');
      });
    });
    const handleClick = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || panel.current?.contains(target)) return;
      // The sync button must run its own preflight. Leave higher priority dialogs alone.
      if (target.closest('button[data-module="rayen-import"], [aria-modal="true"]')) return;
      if (busy.current) return;
      event.preventDefault();
      event.stopPropagation();
      setReview(current => current ?? 'close');
    };
    document.addEventListener('click', handleClick, true);
    return () => {
      document.removeEventListener('click', handleClick, true);
      unregister();
      resolveSync.current?.(false);
      resolveSync.current = null;
    };
  }, [pending, panel]);

  const finish = (allow: boolean) => {
    resolveSync.current?.(allow);
    resolveSync.current = null;
    setReview(null);
  };

  return { pending, review, finish, requestClose: () => setReview('close') };
}
