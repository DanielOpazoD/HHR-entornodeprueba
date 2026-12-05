import * as z from 'zod/mini';
import type { TransferPaperworkDraft } from '@/types/domain/movements';

const revisionSchema = z.string().check(z.minLength(1), z.maxLength(200));
const timestampSchema = z.string().check(z.minLength(1), z.maxLength(50));
const reviewSchema = z.object({
  revision: revisionSchema,
  reviewedAt: timestampSchema,
});
const sentSchema = z.extend(reviewSchema, { sentAt: timestampSchema });

export const TransferPaperworkDraftSchema: z.ZodMiniType<TransferPaperworkDraft, unknown> =
  z.object({
    version: z.literal(1),
    updatedAt: timestampSchema,
    templateVersions: z.record(z.string(), z.string()),
    values: z.record(z.string(), z.string()),
    documents: z.optional(
      z.record(
        z.string(),
        z.object({
          review: z.optional(reviewSchema),
          sent: z.optional(sentSchema),
          sentHistory: z.optional(z.array(sentSchema).check(z.maxLength(5))),
        })
      )
    ),
  });

export const TransferPaperworkMapSchema = z.record(z.string(), TransferPaperworkDraftSchema);

export const PreparedTransferPaperworkMapSchema = z.record(
  z.string(),
  z.object({
    subject: z.string().check(z.minLength(1), z.maxLength(800)),
    draft: TransferPaperworkDraftSchema,
  })
);
