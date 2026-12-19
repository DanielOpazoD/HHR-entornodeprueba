import {
  ClinicalAttachmentNameSuggestionRequestSchema,
  ClinicalAttachmentNameSuggestionResponseSchema,
} from '@/shared/contracts/serverless';
import { resolveSantiagoHttpEndpoint } from '@/services/firebase-runtime/santiagoHttpEndpoint';
import type { ApplicationOutcome } from '@/shared/contracts/applicationOutcomeTypes';
import {
  createApplicationSuccess,
  createClinicalAiFailedOutcome,
  postClinicalAiJson,
} from '@/features/clinical-documents/services/clinicalAiHttpClient';

const ATTACHMENT_NAME_SUGGESTION_TIMEOUT_MS = 20_000;

const resolveEndpoint = (): string =>
  import.meta.env.VITE_CLINICAL_ATTACHMENT_NAME_SUGGESTION_ENDPOINT ||
  resolveSantiagoHttpEndpoint('clinicalAiSantiago', '/clinical-attachment-name');

export const suggestClinicalAttachmentDisplayName = async (
  input: unknown
): Promise<ApplicationOutcome<string | null>> => {
  let request: unknown;
  try {
    request = ClinicalAttachmentNameSuggestionRequestSchema.parse(input);
  } catch (error) {
    return createClinicalAiFailedOutcome(
      error instanceof Error ? error.message : 'No se pudo sugerir un nombre con IA.'
    );
  }

  return postClinicalAiJson<string>({
    endpoint: resolveEndpoint(),
    body: request,
    timeoutMs: ATTACHMENT_NAME_SUGGESTION_TIMEOUT_MS,
    timeoutMessage: 'La sugerencia de nombre con IA tardó demasiado en responder.',
    notFoundMessage: 'El endpoint local de IA no está disponible.',
    fallbackErrorMessage: 'No se pudo sugerir un nombre con IA.',
    parseResponse: payload => {
      const parsed = ClinicalAttachmentNameSuggestionResponseSchema.parse(payload);
      if (!parsed.available) {
        return createClinicalAiFailedOutcome(parsed.message || 'La IA no está configurada.');
      }
      if (!parsed.suggestedName) {
        return createClinicalAiFailedOutcome('La IA no devolvió un nombre válido.');
      }
      return createApplicationSuccess(parsed.suggestedName);
    },
  });
};
