import { guardUnsavedChanges } from '@/shared/runtime/guardUnsavedChanges';
import { useEffect } from 'react';

/**
 * Syncs tool dirty state with its container (drawer exit confirmation) and arms a
 * `beforeunload` guard while unsaved form data exists.
 */
export const useToolDirtyGuard = (dirty: boolean, onDirtyChange?: (dirty: boolean) => void) => {
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => (dirty ? guardUnsavedChanges() : undefined), [dirty]);
};
