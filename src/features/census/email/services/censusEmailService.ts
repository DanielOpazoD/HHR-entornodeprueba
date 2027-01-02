import { CENSUS_DEFAULT_RECIPIENTS } from '@/constants/email';
import { resolveCurrentUserAuthHeaders } from '@/services/auth/authRequestHeaders';
import { resolveSantiagoHttpEndpoint } from '@/services/firebase-runtime/santiagoHttpEndpoint';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { createScopedLogger } from '@/services/utils/loggerScope';
import {
  CensusEmailRequestPayloadSchema,
  CensusEmailResponseSchema,
  type CensusEmailResponse,
  type CensusEmailSendPayload,
} from '@/shared/contracts/censusEmail';

// The Function can run for 120 s. A dropped response does not undo a delivery.
const REQUEST_TIMEOUT_MS = 125_000;
const censusEmailSendPolicyLogger = createScopedLogger('CensusEmailSendPolicy');

export class UnconfirmedCensusDelivery extends Error {
  constructor() {
    super('No pudimos confirmar el envío. Revisa los correos enviados antes de repetirlo.');
  }
}

export interface CensusEmailRuntimePolicyInput {
  isDevelopment: boolean;
  allowDevEmailSendRaw?: string;
  endpointRaw?: string;
}

export interface CensusEmailRuntimePolicy {
  endpoint: string;
  allowDevelopmentEmailSend: boolean;
}

export interface SendCensusEmailRequestOptions {
  endpoint: string;
  body: string;
  fetchImpl?: typeof fetch;
}

export const resolveDefaultCensusEmailEndpoint = (): string =>
  resolveSantiagoHttpEndpoint('sendCensusEmailSantiago', '', { allowLocalEmulator: true });

export const resolveCensusEmailRuntimePolicy = ({
  isDevelopment,
  allowDevEmailSendRaw,
  endpointRaw,
}: CensusEmailRuntimePolicyInput): CensusEmailRuntimePolicy => ({
  endpoint: endpointRaw?.trim() || resolveDefaultCensusEmailEndpoint(),
  allowDevelopmentEmailSend:
    isDevelopment && String(allowDevEmailSendRaw || '').toLowerCase() === 'true',
});

export const getDevelopmentSendDisabledMessage = (): string =>
  'El envio de correo esta deshabilitado en desarrollo local. ' +
  'Si necesitas probar el flujo real, ejecuta las funciones y define ' +
  'VITE_ALLOW_DEV_EMAIL_SEND=true (opcionalmente VITE_CENSUS_EMAIL_ENDPOINT).';

export const assertCensusEmailSendingAllowed = ({
  isDevelopment,
  allowDevelopmentEmailSend,
  disabledMessage,
  endpoint,
}: {
  isDevelopment: boolean;
  allowDevelopmentEmailSend: boolean;
  disabledMessage: string;
  endpoint: string;
}): void => {
  if (isDevelopment && !allowDevelopmentEmailSend) {
    censusEmailSendPolicyLogger.warn('Development mode email sending disabled by default');
    throw new Error(disabledMessage);
  }

  if (isDevelopment && allowDevelopmentEmailSend) {
    censusEmailSendPolicyLogger.warn(
      `Development mode email sending enabled. Endpoint: ${endpoint}`
    );
  }
};

// Explicitly allow only email fields, even when a caller passes a larger object.
export const buildCensusEmailRequestBody = (input: CensusEmailSendPayload): string =>
  JSON.stringify(
    CensusEmailRequestPayloadSchema.parse({
      date: input.date,
      recipients: input.recipients,
      nursesSignature: input.nursesSignature,
      body: input.body,
    })
  );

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

export const resolveCensusEmailRecipients = (recipients?: string[]): string[] => {
  const finalRecipients =
    recipients && recipients.length > 0 ? recipients : CENSUS_DEFAULT_RECIPIENTS;

  if (finalRecipients.length === 0) {
    throw new Error(
      'No se especificaron destinatarios para el correo. Configure los destinatarios antes de enviar.'
    );
  }

  return finalRecipients;
};

export const triggerCensusEmail = async (
  params: CensusEmailSendPayload,
  options?: { fetchImpl?: typeof fetch; sendRequest?: typeof sendCensusEmailRequest }
): Promise<CensusEmailResponse> => {
  const { endpoint, allowDevelopmentEmailSend } = resolveCensusEmailRuntimePolicy({
    isDevelopment: import.meta.env.DEV,
    allowDevEmailSendRaw: import.meta.env.VITE_ALLOW_DEV_EMAIL_SEND,
    endpointRaw: import.meta.env.VITE_CENSUS_EMAIL_ENDPOINT,
  });

  assertCensusEmailSendingAllowed({
    isDevelopment: import.meta.env.DEV,
    allowDevelopmentEmailSend,
    disabledMessage: getDevelopmentSendDisabledMessage(),
    endpoint,
  });

  const sendRequest = options?.sendRequest ?? sendCensusEmailRequest;
  return sendRequest({
    endpoint,
    body: buildCensusEmailRequestBody({
      ...params,
      recipients: resolveCensusEmailRecipients(params.recipients),
    }),
    ...(options?.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
};
