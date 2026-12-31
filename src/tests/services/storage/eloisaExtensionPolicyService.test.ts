// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_ELOISA_EXTENSION_POLICY,
  normalizeEloisaExtensionPolicy,
  pushEloisaExtensionPolicyToBridge,
} from '@/services/storage/eloisaExtensionPolicyService';

describe('eloisaExtensionPolicyService', () => {
  it('normalizes partial or malformed payloads cleanly to 7-module boolean defaults', () => {
    expect(normalizeEloisaExtensionPolicy(null)).toEqual(DEFAULT_ELOISA_EXTENSION_POLICY);
    expect(
      normalizeEloisaExtensionPolicy({
        revision: 4,
        minVersion: '0.48.976',
        medical: { evolution: false, unknownKey: true },
        nursing: { treatment: false },
      })
    ).toMatchObject({
      schemaVersion: 1,
      revision: 4,
      minVersion: '0.48.976',
      medical: { ...DEFAULT_ELOISA_EXTENSION_POLICY.medical, evolution: false },
      nursing: { ...DEFAULT_ELOISA_EXTENSION_POLICY.nursing, treatment: false },
      unknown: DEFAULT_ELOISA_EXTENSION_POLICY.unknown,
    });
  });

  it('dispatches HHR_RAYEN_EXTENSION_POLICY_SYNC with adminSession and adminPilot gated strictly by isAdmin', () => {
    const postSpy = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
    try {
      pushEloisaExtensionPolicyToBridge(DEFAULT_ELOISA_EXTENSION_POLICY, {
        isAdmin: false,
        adminPilotAllOn: true,
      });
      expect(postSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          type: 'HHR_RAYEN_EXTENSION_POLICY_SYNC',
          adminSession: false,
          adminPilot: false,
        }),
        window.location.origin
      );

      pushEloisaExtensionPolicyToBridge(DEFAULT_ELOISA_EXTENSION_POLICY, {
        isAdmin: true,
        adminPilotAllOn: false,
      });
      expect(postSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          type: 'HHR_RAYEN_EXTENSION_POLICY_SYNC',
          adminSession: true,
          adminPilot: false,
        }),
        window.location.origin
      );

      pushEloisaExtensionPolicyToBridge(DEFAULT_ELOISA_EXTENSION_POLICY, {
        isAdmin: true,
        adminPilotAllOn: true,
      });
      expect(postSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          type: 'HHR_RAYEN_EXTENSION_POLICY_SYNC',
          adminSession: true,
          adminPilot: true,
        }),
        window.location.origin
      );
    } finally {
      postSpy.mockRestore();
    }
  });
});
