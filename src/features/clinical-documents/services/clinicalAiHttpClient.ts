import { getServerlessErrorMessage } from '@/shared/contracts/serverless';
import { resolveCurrentUserAuthHeaders } from '@/services/auth/authRequestHeaders';
import {
  createApplicationFailed,
  createApplicationIssue,
  createApplicationSuccess,
} from '@/shared/contracts/applicationOutcomeFactories';
import type { ApplicationOutcome } from '@/shared/contracts/applicationOutcomeTypes';
import { fetchWithTimeout } from '@/utils/fetchWithTimeout';

const isJsonResponse = (response: Response): boolean =>
  response.headers.get('content-type')?.toLowerCase().includes('application/json') ?? false;

const readServerlessPayload = async (
  response: Response,
  notFoundMessage: string
): Promise<unknown> => {
  if (isJsonResponse(response)) {
    try {
      return await response.json();
    } catch {
      return { error: 'No se pudo leer la respuesta del servicio de IA.' };
    }
  }
  if (response.status === 404) {
    return { error: notFoundMessage };
  }
  return { error: 'No se pudo leer la respuesta del servicio de IA.' };
};

export const createClinicalAiFailedOutcome = <T>(message: string): ApplicationOutcome<T | null> =>
  createApplicationFailed(
    null,
    [
      createApplicationIssue('remote_blocked', message, {
        userSafeMessage: message,
        retryable: true,
      }),
    ],
    { userSafeMessage: message, retryable: true }
  );

export const postClinicalAiJson = async <TResult>({
  endpoint,
  body,
  timeoutMs,
  timeoutMessage,
  notFoundMessage,
  fallbackErrorMessage,
  parseResponse,
}: {
  endpoint: string;
  body: unknown;
  timeoutMs: number;
  timeoutMessage: string;
  notFoundMessage: string;
  fallbackErrorMessage: string;
  parseResponse: (payload: unknown) => ApplicationOutcome<TResult | null>;
}): Promise<ApplicationOutcome<TResult | null>> => {
  try {
    const authHeaders = await resolveCurrentUserAuthHeaders();
    const response = await fetchWithTimeout(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders,
      },
      body: JSON.stringify(body),
      timeoutMs,
      timeoutMessage,
    });
    const payload = await readServerlessPayload(response, notFoundMessage);

    if (!response.ok) {
      return createClinicalAiFailedOutcome(
        getServerlessErrorMessage(payload, fallbackErrorMessage)
      );
    }

    return parseResponse(payload);
  } catch (error) {
    return createClinicalAiFailedOutcome(
      error instanceof Error ? error.message : fallbackErrorMessage
    );
  }
};

export { createApplicationSuccess };
