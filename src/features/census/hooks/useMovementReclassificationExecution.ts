import { useCallback, useRef, type RefObject } from 'react';
import type {
  ApplyDailyRecordPatch,
  PersistDailyRecord,
} from '@/application/shared/dailyRecordCoreContracts';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import {
  selectMovementReclassificationSummary,
  type MovementReclassificationSummary,
  type MovementReclassificationContext,
} from '../controllers/movementTypeConversionPolicy';

type Convert = (
  record: DailyRecord,
  id: string,
  createId: () => string,
  context: MovementReclassificationContext
) => DailyRecord;

type Options = {
  recordRef: RefObject<DailyRecord | null>;
  actor?: string;
  audit: (entry: MovementReclassificationSummary, date: string) => void;
  onAuditError: (action: string, error: unknown) => void;
  onPersistenceError: (action: string, error: unknown) => void;
} & (
  | { patchRecord: ApplyDailyRecordPatch; saveAndUpdate?: never }
  | { patchRecord?: ApplyDailyRecordPatch; saveAndUpdate: PersistDailyRecord }
);

// The six policies own eligibility and provenance. Only changed collections travel together.
function movementPatch(before: DailyRecord, after: DailyRecord): DailyRecordPatch {
  const patch: DailyRecordPatch = {};
  if (before.discharges !== after.discharges) patch.discharges = after.discharges;
  if (before.transfers !== after.transfers) patch.transfers = after.transfers;
  if (before.cma !== after.cma) patch.cma = after.cma;
  return patch;
}

export const useMovementReclassificationExecution = ({
  recordRef,
  actor,
  patchRecord,
  saveAndUpdate,
  audit,
  onAuditError,
  onPersistenceError,
}: Options) => {
  const claimedSources = useRef(new Set<string>());
  return useCallback(
    (id: string, convert: Convert, action: string) => {
      const record = recordRef.current;
      if (!record) return;
      const key = record.date + ':' + id;
      if (claimedSources.current.has(key)) return;
      const updated = convert(record, id, () => crypto.randomUUID(), {
        actor,
        at: new Date().toISOString(),
      });
      if (updated === record) return;
      claimedSources.current.add(key);

      // Release only failed writes. A failed audit must never replay an already saved movement.
      const persist = async () => {
        try {
          if (patchRecord) await patchRecord(movementPatch(record, updated));
          else if (saveAndUpdate) await saveAndUpdate(updated, record);
          else throw new Error('No se configuró el guardado de movimientos.');
        } catch (error) {
          claimedSources.current.delete(key);
          onPersistenceError(action, error);
          return;
        }
        try {
          const summary = selectMovementReclassificationSummary(updated, id);
          if (summary) audit(summary, record.date);
        } catch (error) {
          onAuditError(action, error);
        }
      };
      void persist();
    },
    [recordRef, actor, patchRecord, saveAndUpdate, audit, onAuditError, onPersistenceError]
  );
};
