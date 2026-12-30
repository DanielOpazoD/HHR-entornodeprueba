import type { DailyRecord } from '@/types/domain/dailyRecord';
import { tombstoneMovementById } from '@/domain/movements/movementTombstonePolicy';
import { DischargeType, TransferData, type IeehData } from '@/types/domain/movements';
import { getTransferCenterLabel } from '@/features/census/controllers/censusTransfersTableController';
import {
  getSavedMovementPaperwork,
  invalidateTransferPaperworkReview,
} from '@/features/census/controllers/transferPaperworkSubject';
import { resolveTransferPaperworkPackSummary } from '@/features/census/services/transfer-paperwork/catalogSummary';

interface UpdateDischargeMovementInput {
  record: DailyRecord;
  id: string;
  status: 'Vivo' | 'Fallecido';
  dischargeType?: string;
  dischargeTypeOther?: string;
  time?: string;
  movementDate?: string;
  ieehData?: IeehData;
  diagnosis?: string;
}

interface DeleteMovementInput {
  record: DailyRecord;
  id: string;
}

interface UpdateTransferMovementInput {
  record: DailyRecord;
  id: string;
  updates: Partial<TransferData>;
  updatedAt?: string;
}

const resolveUpdatedMovementDateSource = (
  previousDate: string | undefined,
  previousSource: 'official' | 'manual' | undefined,
  nextDate: string | undefined
): 'official' | 'manual' | undefined => {
  if (nextDate === undefined) return previousSource;
  return nextDate.trim() !== (previousDate || '').trim() ? 'manual' : previousSource;
};

const updateTransferDestination = (
  transfer: TransferData,
  updates: Partial<TransferData>,
  updatedAt?: string
): TransferData => {
  const movementDateSource = resolveUpdatedMovementDateSource(
    transfer.movementDate,
    transfer.movementDateSource,
    updates.movementDate
  );
  const next = {
    ...transfer,
    ...updates,
    ...(movementDateSource !== undefined ? { movementDateSource } : {}),
  };
  if (updates.receivingCenter === undefined && updates.receivingCenterOther === undefined) {
    return next;
  }
  const previousCenter = getTransferCenterLabel(transfer);
  if (!previousCenter.trim()) return next;
  const oldPackId = resolveTransferPaperworkPackSummary(previousCenter)?.id;
  const nextPackId = resolveTransferPaperworkPackSummary(getTransferCenterLabel(next))?.id;
  if (oldPackId === nextPackId) return next;

  const paperwork = { ...next.paperwork };
  const changedAt = updatedAt || new Date().toISOString();
  for (const packId of [oldPackId, nextPackId]) {
    if (!packId) continue;
    const draft = paperwork[packId] ?? getSavedMovementPaperwork(transfer, packId);
    if (draft) paperwork[packId] = invalidateTransferPaperworkReview(draft, changedAt);
  }
  return Object.keys(paperwork).length ? { ...next, paperwork } : next;
};

export const resolveUpdateDischargeMovement = ({
  record,
  id,
  status,
  dischargeType,
  dischargeTypeOther,
  time,
  movementDate,
  ieehData,
  diagnosis,
}: UpdateDischargeMovementInput): DailyRecord => {
  const discharges = record.discharges.map(discharge =>
    discharge.id === id
      ? {
          ...discharge,
          status,
          dischargeType:
            status === 'Vivo'
              ? ((dischargeType ?? discharge.dischargeType) as DischargeType | undefined)
              : undefined,
          dischargeTypeOther:
            status === 'Vivo' && dischargeType === 'Otra'
              ? dischargeTypeOther
              : status === 'Vivo' &&
                  dischargeType === undefined &&
                  discharge.dischargeType === 'Otra'
                ? discharge.dischargeTypeOther
                : undefined,
          movementDate: movementDate ?? discharge.movementDate,
          ...(resolveUpdatedMovementDateSource(
            discharge.movementDate,
            discharge.movementDateSource,
            movementDate
          ) !== undefined
            ? {
                movementDateSource: resolveUpdatedMovementDateSource(
                  discharge.movementDate,
                  discharge.movementDateSource,
                  movementDate
                ),
              }
            : {}),
          time: time ?? discharge.time,
          ieehData: ieehData ?? discharge.ieehData,
          diagnosis: diagnosis ?? discharge.diagnosis,
        }
      : discharge
  );

  return {
    ...record,
    discharges,
  };
};

export const resolveDeleteDischargeMovement = ({
  record,
  id,
}: DeleteMovementInput): DailyRecord => ({
  ...record,
  discharges: tombstoneMovementById(record.discharges, id),
});

export const resolveUpdateTransferMovement = ({
  record,
  id,
  updates,
  updatedAt,
}: UpdateTransferMovementInput): DailyRecord => ({
  ...record,
  transfers: record.transfers.map(transfer =>
    transfer.id === id ? updateTransferDestination(transfer, updates, updatedAt) : transfer
  ),
});

export const resolveDeleteTransferMovement = ({
  record,
  id,
}: DeleteMovementInput): DailyRecord => ({
  ...record,
  transfers: tombstoneMovementById(record.transfers, id),
});
