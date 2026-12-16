import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { PatientRowSaveResult } from './inputCellTypes';
import { useChangedOnRender } from '@/hooks/useChangedOnRender';

/** UI state only: the existing daily-record authority owns persistence and ordering. */
export const usePatientRowSaveState = (scopeKey: string) => {
  const activeRef = useRef<{ scopeKey: string; saving: boolean } | null>(null);
  const [status, setStatus] = useState<'ready' | 'saving' | 'failed'>('ready');

  // A new scope starts ready; a save still running for the old one no longer reports here.
  if (useChangedOnRender([scopeKey], 'updatesOnly')) setStatus('ready');
  useLayoutEffect(() => {
    activeRef.current = { scopeKey, saving: false };
    return () => {
      activeRef.current = null;
    };
  }, [scopeKey]);

  const save = useCallback(
    async (operation: () => PatientRowSaveResult): Promise<boolean> => {
      const active = activeRef.current;
      if (active?.scopeKey !== scopeKey || active.saving) return false;
      active.saving = true;
      setStatus('saving');
      let confirmed = false;
      try {
        confirmed = (await operation()) === true;
      } catch {
        // A rejected save and an unconfirmed result both leave the editor open.
      }
      if (activeRef.current !== active) return false;
      active.saving = false;
      setStatus(confirmed ? 'ready' : 'failed');
      return confirmed;
    },
    [scopeKey]
  );

  return { save, isSaving: status === 'saving', failed: status === 'failed' };
};
