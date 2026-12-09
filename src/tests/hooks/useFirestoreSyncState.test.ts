// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';
import { setFirestoreSyncState } from '@/services/repositories/repositoryConfig';
import { defaultFirebaseConfigRuntimeAdapter } from '@/services/firebase-runtime/firebaseConfigRuntimeAdapter';
import { useFirestoreSyncState } from '@/hooks/useFirestoreSyncState';

describe('useFirestoreSyncState', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    setFirestoreSyncState({ mode: 'local_only', reason: 'auth_unavailable' });
  });

  afterEach(() => {
    cleanup();
    setFirestoreSyncState({ mode: 'enabled', reason: 'ready' });
  });

  it('never exposes stale local_only on the first render when remote sync is enabled and Firestore is initializing', () => {
    vi.spyOn(defaultFirebaseConfigRuntimeAdapter, 'getOptionalDb').mockReturnValue(null);
    vi.spyOn(defaultFirebaseConfigRuntimeAdapter, 'readyFirestore', 'get').mockReturnValue(
      new Promise(() => {})
    );

    const renderedModes: string[] = [];
    renderHook(() => {
      const state = useFirestoreSyncState({ mode: 'enabled', reason: 'ready' });
      renderedModes.push(state.mode);
      return state;
    });

    expect(renderedModes[0]).toBe('bootstrapping');
    expect(renderedModes).not.toContain('local_only');
  });

  it('returns enabled immediately on the first render when Firestore is already warm', () => {
    vi.spyOn(defaultFirebaseConfigRuntimeAdapter, 'getOptionalDb').mockReturnValue({} as never);

    const renderedModes: string[] = [];
    renderHook(() => {
      const state = useFirestoreSyncState({ mode: 'enabled', reason: 'ready' });
      renderedModes.push(state.mode);
      return state;
    });

    expect(renderedModes[0]).toBe('enabled');
  });

  it('preserves local_only when runtime initialization genuinely failed', () => {
    setFirestoreSyncState({ mode: 'local_only', reason: 'runtime_unavailable' });
    vi.spyOn(defaultFirebaseConfigRuntimeAdapter, 'getOptionalDb').mockReturnValue(null);
    vi.spyOn(defaultFirebaseConfigRuntimeAdapter, 'readyFirestore', 'get').mockReturnValue(
      new Promise(() => {})
    );

    const renderedModes: string[] = [];
    renderHook(() => {
      const state = useFirestoreSyncState({ mode: 'enabled', reason: 'ready' });
      renderedModes.push(state.mode);
      return state;
    });

    expect(renderedModes[0]).toBe('local_only');
  });
});
