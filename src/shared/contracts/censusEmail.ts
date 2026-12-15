import { MAX_CENSUS_EMAIL_RECIPIENTS, isValidEmail } from './censusEmailRecipients';
import * as z from 'zod/mini';
import type { CensusExportRecord } from '@/shared/contracts/censusExportRecord';
import type { CensusWorkbookSheetDescriptor } from '@/shared/contracts/censusWorkbookContracts';

const CensusWorkbookSheetDescriptorSchema = z.custom<CensusWorkbookSheetDescriptor>();
const CensusExportRecordArraySchema = z.custom<CensusExportRecord[]>(
  (value): value is CensusExportRecord[] =>
    Array.isArray(value) &&
    value.every(
      item =>
        typeof item === 'object' && item !== null && 'date' in item && typeof item.date === 'string'
    )
);

export interface CensusEmailSendPayload {
  date: string;
  recipients?: string[];
  nursesSignature?: string;
  body?: string;
}

// Accept previous clients while the server builds the attachment from Firestore.
export interface CensusEmailRequestPayload extends CensusEmailSendPayload {
  records?: CensusExportRecord[];
  shareLink?: string;
  sheetDescriptors?: CensusWorkbookSheetDescriptor[];
}

const CensusEmailRecipientsSchema = z.custom<string[]>(
  (value): value is string[] =>
    Array.isArray(value) &&
    value.length <= MAX_CENSUS_EMAIL_RECIPIENTS &&
    value.every(item => typeof item === 'string' && isValidEmail(item.trim()))
);

export const CensusEmailRequestPayloadSchema: z.ZodMiniType<CensusEmailRequestPayload> = z.object({
  date: z.string(),
  records: z.optional(CensusExportRecordArraySchema),
  recipients: z.optional(CensusEmailRecipientsSchema),
  nursesSignature: z.optional(z.string()),
  body: z.optional(z.string()),
  shareLink: z.optional(z.string()),
  sheetDescriptors: z.optional(z.array(CensusWorkbookSheetDescriptorSchema)),
});

export const CensusEmailResponseSchema = z.object({
  success: z.boolean(),
  message: z.string(),
  gmailId: z.string(),
  censusDate: z.optional(z.string()),
  workbookCutoffMs: z.optional(z.number()),
});

export type CensusEmailResponse = z.infer<typeof CensusEmailResponseSchema>;
