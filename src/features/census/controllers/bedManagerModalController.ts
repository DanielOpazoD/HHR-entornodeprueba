import { BedBlockSchema } from '@/features/census/domain/inputSchemas';
import {
  failWithCode,
  ok,
  type ControllerResult,
} from '@/features/census/controllers/controllerResult';

export type BedManagerReasonValidationErrorCode = 'INVALID_REASON';

export const BED_BLOCK_QUICK_REASONS = ['Aislamiento', 'Mantención', 'Aseo terminal'] as const;

export const validateBedManagerReason = (
  reason: string
): ControllerResult<string, BedManagerReasonValidationErrorCode> => {
  const trimmed = reason.trim();
  const parsed = BedBlockSchema.safeParse({ reason: trimmed });
  if (!parsed.success) {
    return failWithCode('INVALID_REASON', parsed.error.issues[0]?.message || 'Motivo inválido');
  }

  return ok(trimmed);
};
