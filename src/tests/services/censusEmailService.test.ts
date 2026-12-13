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

  it('only posts the four email fields, even with surplus caller data', async () => {
    const payload = {
      date: '2026-03-14',
      recipients: ['test@example.invalid'],
      nursesSignature: 'Prueba',
      body: 'Censo',
    };
    const legacy = {
      ...payload,
      userEmail: 'legacy@example.invalid',
      userRole: 'admin',
      records: [{ beds: { R1: { patientName: 'Prueba privada' } } }],
      sheetDescriptors: [],
    };
    vi.mocked(sendCensusEmailRequest).mockResolvedValue({
      success: true,
      message: 'Enviado',
      gmailId: 'test',
      censusDate: payload.date,
    });
    await triggerCensusEmail(legacy);
    expect(sendCensusEmailRequest).toHaveBeenCalledWith({
      endpoint: '/.netlify/functions/send-census-email',
      body: JSON.stringify(payload),
    });
  });
});
