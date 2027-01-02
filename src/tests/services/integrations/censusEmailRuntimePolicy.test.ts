import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import type { FirebaseApp } from 'firebase/app';
import { defaultFirebaseConfigRuntimeAdapter } from '@/services/firebase-runtime/firebaseConfigRuntimeAdapter';
import {
  getDevelopmentSendDisabledMessage,
  resolveCensusEmailRuntimePolicy,
  resolveDefaultCensusEmailEndpoint,
} from '@/features/census/email/services/censusEmailService';

describe('censusEmailRuntimePolicy', () => {
  beforeEach(() => {
    vi.spyOn(defaultFirebaseConfigRuntimeAdapter, 'getOptionalApp').mockReturnValue({
      options: { projectId: 'demo-hhr-mail' },
    } as unknown as FirebaseApp);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });
  it('uses default Santiago Gen 2 endpoint when none is provided', () => {
    const policy = resolveCensusEmailRuntimePolicy({
      isDevelopment: false,
    });

    expect(policy.endpoint).toBe(resolveDefaultCensusEmailEndpoint());
    expect(policy.endpoint).toBe(
      'https://southamerica-west1-demo-hhr-mail.cloudfunctions.net/sendCensusEmailSantiago'
    );
    expect(policy.allowDevelopmentEmailSend).toBe(false);
  });

  it('allows overriding endpoint from env', () => {
    const policy = resolveCensusEmailRuntimePolicy({
      isDevelopment: false,
      endpointRaw: 'http://localhost:5001/demo-hhr-mail/southamerica-west1/sendCensusEmailSantiago',
    });

    expect(policy.endpoint).toBe(
      'http://localhost:5001/demo-hhr-mail/southamerica-west1/sendCensusEmailSantiago'
    );
  });

  it('enables dev email send only with explicit opt-in', () => {
    const enabled = resolveCensusEmailRuntimePolicy({
      isDevelopment: true,
      allowDevEmailSendRaw: 'true',
    });
    const disabled = resolveCensusEmailRuntimePolicy({
      isDevelopment: true,
      allowDevEmailSendRaw: 'false',
    });
    const ignoredInProd = resolveCensusEmailRuntimePolicy({
      isDevelopment: false,
      allowDevEmailSendRaw: 'true',
    });

    expect(enabled.allowDevelopmentEmailSend).toBe(true);
    expect(disabled.allowDevelopmentEmailSend).toBe(false);
    expect(ignoredInProd.allowDevelopmentEmailSend).toBe(false);
  });

  it('returns human-friendly development disabled message', () => {
    const message = getDevelopmentSendDisabledMessage();
    expect(message).toContain('deshabilitado');
    expect(message).toContain('VITE_ALLOW_DEV_EMAIL_SEND=true');
  });
});
