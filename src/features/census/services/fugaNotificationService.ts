import { resolveCurrentUserAuthHeaders } from '@/services/auth/authRequestHeaders';
import { resolveSantiagoHttpEndpoint } from '@/services/firebase-runtime/santiagoHttpEndpoint';
import { createScopedLogger } from '@/services/utils/loggerScope';
import { fetchWithTimeout } from '@/utils/fetchWithTimeout';
import * as z from 'zod/mini';

const fugaNotificationResponseSchema = z.object({
  success: z.boolean(),
  message: z.string(),
  gmailId: z.string(),
});

const logger = createScopedLogger('fugaNotificationService');

const FUGA_NOTIFICATION_TIMEOUT_MS = 20_000;

export interface FugaNotificationPayload {
  patientName: string;
  rut: string;
  diagnosis: string;
  bedName: string;
  specialty?: string;
  recordDate: string;
  time: string;
  automaticMessage: string;
  nursesSignature?: string;
  note?: string;
  recipients?: string[];
  testMode?: boolean;
  testRecipient?: string;
}

export interface FugaNotificationResponse {
  success: boolean;
  message: string;
  gmailId: string;
}

export const sendFugaNotification = async (
  payload: FugaNotificationPayload
): Promise<FugaNotificationResponse> => {
  const endpoint =
    import.meta.env.VITE_FUGA_EMAIL_ENDPOINT?.trim() ||
    resolveSantiagoHttpEndpoint('sendFugaNotificationSantiago');

  const authHeaders = await resolveCurrentUserAuthHeaders();

  const response = await fetchWithTimeout(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders,
    },
    body: JSON.stringify(payload),
    timeoutMs: FUGA_NOTIFICATION_TIMEOUT_MS,
    timeoutMessage: 'La notificación de fuga tardó demasiado en responder. Intente nuevamente.',
  });

  if (!response.ok) {
    const errorText = await response.text().catch(error => {
      logger.warn('Failed to read fuga notification error response', error);
      return 'No se pudo enviar la notificación.';
    });
    let message = errorText;
    try {
      const parsed = JSON.parse(errorText) as { error?: unknown };
      if (typeof parsed?.error === 'string' && parsed.error.trim()) {
        message = parsed.error.trim();
      }
    } catch {
      // Plain-text error response
    }
    throw new Error(message || 'No se pudo enviar la notificación.');
  }

  let parsedBody: unknown;
  try {
    parsedBody = await response.json();
  } catch {
    throw new Error('La respuesta del servicio de notificación no es válida.');
  }

  return fugaNotificationResponseSchema.parse(parsedBody);
};
