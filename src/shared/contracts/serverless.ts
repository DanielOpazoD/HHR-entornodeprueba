import * as z from 'zod/mini';

export const ServerlessErrorResponseSchema = z.object({
  error: z.string(),
});

export const ClinicalDocumentAiImportPayloadSchema = z.object({
  antecedentes: z.string(),
  historiaEvolucionClinica: z.string(),
  examenesComplementarios: z.string(),
  diagnosticosEgreso: z.string(),
  planEgreso: z.string(),
});

export type ClinicalDocumentAiImportPayload = z.infer<typeof ClinicalDocumentAiImportPayloadSchema>;

export const ClinicalDocumentAiImportRequestSchema = z.object({
  sourceText: z.string(),
});

export const ClinicalDocumentAiImportResponseSchema = z.object({
  available: z.boolean(),
  provider: z.optional(z.string()),
  model: z.optional(z.string()),
  document: z.optional(ClinicalDocumentAiImportPayloadSchema),
  message: z.optional(z.string()),
});

export const ClinicalAttachmentNameSuggestionRequestSchema = z.object({
  attachment: z.object({
    originalFileName: z.string(),
    displayName: z.string(),
    fileKind: z.string(),
    contentType: z.optional(z.string()),
    documentType: z.optional(z.string()),
    admissionDate: z.optional(z.string()),
    sourceDailyRecordDate: z.optional(z.string()),
  }),
  document: z.optional(
    z.object({
      id: z.optional(z.string()),
      documentType: z.optional(z.string()),
      admissionDate: z.optional(z.string()),
      sourceDailyRecordDate: z.optional(z.string()),
    })
  ),
});

export const ClinicalAttachmentNameSuggestionResponseSchema = z.object({
  available: z.boolean(),
  provider: z.optional(z.string()),
  model: z.optional(z.string()),
  suggestedName: z.optional(z.string()),
  message: z.optional(z.string()),
});

export const getServerlessErrorMessage = (payload: unknown, fallbackMessage: string): string => {
  const parsed = ServerlessErrorResponseSchema.safeParse(payload);
  return parsed.success ? parsed.data.error : fallbackMessage;
};
