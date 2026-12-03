// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { FirebaseApp } from 'firebase/app';

vi.mock('@/services/firebase-runtime/firebaseConfig', () => ({
  getFunctionsInstance: vi.fn(),
  getRegionalFunctionsInstance: vi.fn(),
}));

import { createFirebaseConfigRuntimeAdapter } from '@/services/firebase-runtime/firebaseConfigRuntimeAdapter';
import { createFunctionsRuntime } from '@/services/firebase-runtime/functionsRuntime';

describe('functionsRuntime projectId resolution', () => {
  it('returns null/undefined safely when firebaseConfig omits optional app exports', () => {
    const adapter = createFirebaseConfigRuntimeAdapter();
    expect(adapter.getOptionalApp()).toBeNull();
    expect(adapter.getOptionalAuth()).toBeNull();
    expect(adapter.getOptionalDb()).toBeNull();

    const runtime = createFunctionsRuntime(adapter);
    expect(runtime.getProjectId?.()).toBeUndefined();
  });

  it('reads projectId from the runtime FirebaseApp when available', () => {
    const adapter = createFirebaseConfigRuntimeAdapter({
      getOptionalApp: () => ({ options: { projectId: 'hhr-pruebas' } }) as FirebaseApp,
    });
    const runtime = createFunctionsRuntime(adapter);
    expect(runtime.getProjectId?.()).toBe('hhr-pruebas');
  });
});
