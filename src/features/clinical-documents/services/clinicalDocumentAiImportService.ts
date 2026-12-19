import {
  ClinicalDocumentAiImportRequestSchema,
  ClinicalDocumentAiImportResponseSchema,
  type ClinicalDocumentAiImportPayload,
} from '@/shared/contracts/serverless';
import { resolveSantiagoHttpEndpoint } from '@/services/firebase-runtime/santiagoHttpEndpoint';
import type { ApplicationOutcome } from '@/shared/contracts/applicationOutcomeTypes';
import {
  createApplicationSuccess,
  createClinicalAiFailedOutcome,
  postClinicalAiJson,
} from '@/features/clinical-documents/services/clinicalAiHttpClient';

const AI_IMPORT_TIMEOUT_MS = 30_000;

const resolveEndpoint = (): string =>
  import.meta.env.VITE_CLINICAL_DOCUMENT_AI_IMPORT_ENDPOINT ||
  resolveSantiagoHttpEndpoint('clinicalAiSantiago', '/clinical-document-import');

export const transformClinicalDocumentAiImportText = async (
  sourceText: string
): Promise<ApplicationOutcome<ClinicalDocumentAiImportPayload | null>> => {
  let request: unknown;
  try {
    request = ClinicalDocumentAiImportRequestSchema.parse({ sourceText });
  } catch (error) {
    return createClinicalAiFailedOutcome(
      error instanceof Error ? error.message : 'No se pudo transformar el documento con IA.'
    );
  }

  return postClinicalAiJson<ClinicalDocumentAiImportPayload>({
    endpoint: resolveEndpoint(),
    body: request,
    timeoutMs: AI_IMPORT_TIMEOUT_MS,
    timeoutMessage: 'La transformación con IA tardó demasiado en responder. Intenta nuevamente.',
    notFoundMessage:
      'El endpoint local de IA no está disponible. Reinicia el servidor de desarrollo e intenta nuevamente.',
    fallbackErrorMessage: 'No se pudo transformar el documento con IA.',
    parseResponse: payload => {
      const parsed = ClinicalDocumentAiImportResponseSchema.parse(payload);
      if (!parsed.available) {
        return createClinicalAiFailedOutcome(parsed.message || 'La IA no está configurada.');
      }
      if (!parsed.document) {
        return createClinicalAiFailedOutcome('La IA no devolvió una epicrisis de traslado válida.');
      }
      return createApplicationSuccess(parsed.document);
    },
  });
};
