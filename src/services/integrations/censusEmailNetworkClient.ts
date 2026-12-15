import { guardAuthoringSession } from '@/services/session/authoringSession';
import { resolveCurrentUserAuthHeaders } from '@/services/auth/authRequestHeaders';
import {
  CensusEmailResponseSchema,
  type CensusEmailResponse,
} from '@/shared/contracts/censusEmail';

// The Function can run for 120 s. A dropped response does not undo a delivery.
const REQUEST_TIMEOUT_MS = 125_000;
export class UnconfirmedCensusDelivery extends Error {
  constructor() {
    super('No pudimos confirmar el envío. Revisa los correos enviados antes de repetirlo.');
  }
}

export interface SendCensusEmailRequestOptions {
  endpoint: string;
  body: string;
  fetchImpl?: typeof fetch;
}

export const sendCensusEmailRequest = async ({
  endpoint,
  body,
  fetchImpl = fetch,
}: SendCensusEmailRequestOptions): Promise<CensusEmailResponse> => {
  const session = guardAuthoringSession();
  const authHeaders = await resolveCurrentUserAuthHeaders();
  session.check();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders },
      body,
      signal: controller.signal,
    }).catch(() => {
      throw new UnconfirmedCensusDelivery();
    });
    if (!response.ok) {
      if (response.status >= 500 || response.status === 408) throw new UnconfirmedCensusDelivery();
      const reason = await response.text().catch(() => '');
      throw new Error(reason || 'No se pudo enviar el correo.');
    }
    const result = CensusEmailResponseSchema.safeParse(await response.json().catch(() => null));
    if (!result.success) throw new UnconfirmedCensusDelivery();
    return result.data;
  } finally {
    clearTimeout(timer);
  }
};
