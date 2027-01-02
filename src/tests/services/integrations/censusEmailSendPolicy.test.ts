import { describe, expect, it } from 'vitest';

import { assertCensusEmailSendingAllowed } from '@/features/census/email/services/censusEmailService';

describe('censusEmailSendPolicy', () => {
  it('throws in development when sending is disabled', () => {
    expect(() =>
      assertCensusEmailSendingAllowed({
        isDevelopment: true,
        allowDevelopmentEmailSend: false,
        disabledMessage: 'disabled',
        endpoint: 'http://localhost:8080',
      })
    ).toThrow('disabled');
  });

  it('does not throw in development when sending is explicitly enabled', () => {
    expect(() =>
      assertCensusEmailSendingAllowed({
        isDevelopment: true,
        allowDevelopmentEmailSend: true,
        disabledMessage: 'disabled',
        endpoint: 'http://localhost:8080',
      })
    ).not.toThrow();
  });

  it('does not throw outside development mode', () => {
    expect(() =>
      assertCensusEmailSendingAllowed({
        isDevelopment: false,
        allowDevelopmentEmailSend: false,
        disabledMessage: 'disabled',
        endpoint: 'https://api.example.com',
      })
    ).not.toThrow();
  });
});
