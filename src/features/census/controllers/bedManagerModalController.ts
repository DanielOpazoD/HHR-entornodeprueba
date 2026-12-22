import type { BedDefinition } from '@/types/domain/beds';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { BedBlockSchema } from '@/features/census/domain/inputSchemas';
import {
  failWithCode,
  ok,
  type ControllerResult,
} from '@/features/census/controllers/controllerResult';

export interface BedManagerModalState {
  blockingBedId: string | null;
  editingBedId: string | null;
  reason: string;
  error: string | null;
}

export interface BedManagerBedClickInput {
  bedId: string;
  isBlocked: boolean;
  isOccupied?: boolean;
  blockedReason?: string | null;
}

export type BedManagerReasonValidationErrorCode = 'INVALID_REASON';

export const BED_BLOCK_QUICK_REASONS = ['Aislamiento', 'Mantención', 'Aseo terminal'] as const;

export const INITIAL_BED_MANAGER_MODAL_STATE: BedManagerModalState = {
  blockingBedId: null,
  editingBedId: null,
  reason: '',
  error: null,
};

export const hasBedManagerDialogOpen = (state: BedManagerModalState): boolean =>
  state.blockingBedId !== null || state.editingBedId !== null;

export const resolveBedManagerBedClick = (
  previousState: BedManagerModalState,
  input: BedManagerBedClickInput
): BedManagerModalState => {
  if (input.isBlocked) {
    return {
      ...previousState,
      blockingBedId: null,
      editingBedId: input.bedId,
      reason: input.blockedReason || '',
      error: null,
    };
  }

  if (input.isOccupied) {
    return previousState;
  }

  return {
    ...previousState,
    blockingBedId: input.bedId,
    editingBedId: null,
    reason: '',
    error: null,
  };
};

export const patchBedManagerReason = (
  previousState: BedManagerModalState,
  reason: string
): BedManagerModalState => ({
  ...previousState,
  reason,
  error: null,
});

export const patchBedManagerError = (
  previousState: BedManagerModalState,
  error: string | null
): BedManagerModalState => ({
  ...previousState,
  error,
});

export const closeBedManagerBlockingDialog = (
  previousState: BedManagerModalState
): BedManagerModalState => ({
  ...previousState,
  blockingBedId: null,
  reason: '',
  error: null,
});

export const closeBedManagerEditingDialog = (
  previousState: BedManagerModalState
): BedManagerModalState => ({
  ...previousState,
  editingBedId: null,
  reason: '',
  error: null,
});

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

export interface BedManagerBlockedGridItem {
  id: string;
  name: string;
  isBlocked: boolean;
  isOccupied: boolean;
  blockedReason?: string;
}

export const resolveBlockedBedsGridItems = (
  beds: BedDefinition[],
  recordBeds: DailyRecord['beds'] | null | undefined
): BedManagerBlockedGridItem[] =>
  beds
    .filter(bed => !bed.isExtra)
    .map(bed => {
      const patient = recordBeds?.[bed.id];
      return {
        id: bed.id,
        name: bed.name,
        isBlocked: Boolean(patient?.isBlocked),
        isOccupied: Boolean(
          patient?.patientName?.trim() || patient?.clinicalCrib?.patientName?.trim()
        ),
        blockedReason: patient?.blockedReason || '',
      };
    });
