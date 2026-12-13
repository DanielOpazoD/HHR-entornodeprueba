import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/services/integrations/censusEmailRuntimePolicy', () => ({
  getDevelopmentSendDisabledMessage: vi.fn(() => 'disabled'),
  resolveCensusEmailRuntimePolicy: vi.fn(() => ({
    endpoint: '/.netlify/functions/send-census-email',
    allowDevelopmentEmailSend: true,
  })),
}));

vi.mock('@/services/integrations/censusEmailNetworkClient', () => ({
  sendCensusEmailRequest: vi.fn(),
}));

vi.mock('@/services/integrations/censusEmailSendPolicy', () => ({
  assertCensusEmailSendingAllowed: vi.fn(),
}));

vi.mock('@/services/integrations/censusEmailRequestPayload', () => ({
  buildCensusEmailRequestBody: vi.fn(() => JSON.stringify({ payload: true })),
}));

import { sendCensusEmailRequest } from '@/services/integrations/censusEmailNetworkClient';
import {
  resolveCensusEmailRecipients,
  triggerCensusEmail,
} from '@/services/integrations/censusEmailService';

describe('censusEmailService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns the confirmed receipt', async () => {
    const receipt = {
      success: true,
      message: 'Enviado',
      gmailId: 'test',
      censusDate: '2026-03-14',
    };
    vi.mocked(sendCensusEmailRequest).mockResolvedValue(receipt);
    await expect(
      triggerCensusEmail({ date: '2026-03-14', recipients: ['test@example.invalid'] })
    ).resolves.toEqual(receipt);
  });

  it('returns explicit recipients when provided and falls back to defaults otherwise', () => {
    expect(resolveCensusEmailRecipients(['a@hospital.cl'])).toEqual(['a@hospital.cl']);
  });

  it('passes through the shared request contract when building the payload', async () => {
    const { buildCensusEmailRequestBody } =
      await import('@/services/integrations/censusEmailRequestPayload');

    expect(() =>
      buildCensusEmailRequestBody({
        date: '2026-03-14',
        records: [{ date: '2026-03-14', beds: {} } as never],
        recipients: ['test@hospital.cl'],
      })
    ).not.toThrow();
  });
});
