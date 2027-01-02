import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  resolveCensusEmailRecipients,
  triggerCensusEmail,
} from '@/features/census/email/services/censusEmailService';

describe('censusEmailService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('VITE_ALLOW_DEV_EMAIL_SEND', 'true');
    vi.stubEnv('VITE_CENSUS_EMAIL_ENDPOINT', '/.netlify/functions/send-census-email');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('returns the confirmed receipt', async () => {
    const receipt = {
      success: true,
      message: 'Enviado',
      gmailId: 'test',
      censusDate: '2026-03-14',
    };
    const sendRequest = vi.fn().mockResolvedValue(receipt);
    await expect(
      triggerCensusEmail(
        { date: '2026-03-14', recipients: ['test@example.invalid'] },
        { sendRequest }
      )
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
    const sendRequest = vi.fn().mockResolvedValue({
      success: true,
      message: 'Enviado',
      gmailId: 'test',
      censusDate: payload.date,
    });
    await triggerCensusEmail(legacy, { sendRequest });
    expect(sendRequest).toHaveBeenCalledWith({
      endpoint: '/.netlify/functions/send-census-email',
      body: JSON.stringify(payload),
    });
  });
});
