import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';

import {
  buildLocalPersistenceRuntimeSnapshot,
  shouldExposeDatabaseFallbackToUi,
} from '@/services/storage/indexeddb/indexedDbCoreSupport';

describe('indexedDbRuntimeModeController', () => {
  it('hides only intentional local override fallback from recovery UI', () => {
    expect(
      shouldExposeDatabaseFallbackToUi({ fallbackMode: true, localOverrideActive: false })
    ).toBe(true);
    expect(
      shouldExposeDatabaseFallbackToUi({ fallbackMode: true, localOverrideActive: true })
    ).toBe(false);
    expect(
      shouldExposeDatabaseFallbackToUi({ fallbackMode: false, localOverrideActive: true })
    ).toBe(false);
  });

  it('builds the local persistence snapshot without coupling callers to core state', () => {
    expect(
      buildLocalPersistenceRuntimeSnapshot({
        indexedDbAvailable: true,
        isUsingMock: true,
      })
    ).toEqual({
      indexedDbAvailable: true,
      fallbackMode: true,
      runtimeState: 'recoverable',
    });
  });
});
