import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import type { DailyRecordWriteLease } from '@/services/repositories/dailyRecordWriteCoordinator';
import type { AuthoringSession } from '@/services/session/authoringSession';
import type { SpecialtyManualIntent } from '@/types/domain/specialtyDecision';
import type {
  ClinicalCribCreateRequest,
  IntentionalBedClearRequest,
} from '@/types/domain/intentionalBedClear';

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export interface SaveDailyRecordCommand {
  date: string;
  record: DailyRecord;
  expectedLastUpdated?: string;
  contexts: DailyRecordDomainContext[];
}

export interface SaveDailyRecordOptions {
  /** The session the save began in; captured at the public write boundary. */
  authoringSession: AuthoringSession;
  /** The day used to construct the full save, before edits or later cache refreshes. */
  baseRecord?: DailyRecord;
  /** Backup batch: enqueue locally; publish only after the enclosing transaction commits. */
  deferRemoteSync?: boolean;
  /**
   * Require the exact server-confirmed record after this write.
   * Reserved for a structural Rayen import immediately before its clinical handoff.
   */
  requireConfirmedRecord?: boolean;
  /**
   * Structural Rayen imports are planned from an authoritative remote revision. Commit that CAS
   * before touching the local cache and never feed a rejected plan into the generic auto-merge.
   */
  rayenStructuralWriteGuard?: boolean;
  /** Internal lease for the structural read-plan-write critical section. */
  dailyRecordWriteLease?: DailyRecordWriteLease;
  /**
   * Declares the intent behind a full-record save to the clinical authority. `backup_restore`
   * lets an administrator recreate a deleted day with its Rayen clinical fields intact.
   */
  writeOrigin?: DailyRecordSaveWriteOrigin;
}

export type DailyRecordSaveWriteOrigin = 'direct_save' | 'backup_restore';

export interface PartialUpdateDailyRecordCommand {
  date: string;
  patch: DailyRecordPatch;
  contexts: DailyRecordDomainContext[];
}

export interface PartialUpdateDailyRecordOptions {
  /**
   * Snapshot used to construct this patch. Preserve it through cache refreshes so rebase can
   * distinguish the writer's changes from stale copies. Also supports writes after remote
   * hydration when IndexedDB was cleared or not yet repopulated.
   */
  baseRecord?: DailyRecord | null;
  /**
   * Automated multi-patch jobs capture one record snapshot before their first successful write and
   * skip repeated multi-megabyte snapshots for the remaining patches in the same logical run.
   * Without a policy, direct writes copy at most hourly per device (historySnapshotCadence):
   * 'snapshot' always copies and 'skip' never does.
   */
  historyPolicy?: 'snapshot' | 'skip';
  /**
   * Forces this Rayen clinical patch through an atomic remote policy check before it may enter
   * local persistence/outbox. Reserved for synchronization code; ordinary census edits omit it.
   */
  /**
   * Requires the expected record version to be checked inside the same transaction as the patch.
   * Used by metadata checkpoints that precede an authoritative clinical handoff.
   */
  requireAtomicCas?: boolean;
  /**
   * Reads back the exact remote record accepted by the patch before returning.
   * Callers must fail closed when the confirmed record is unavailable.
   */
  requireConfirmedRecord?: boolean;
  /** Commits remote authority before local persistence, so a rejected CAS cannot queue stale data. */
  requireRemoteAuthorityFirst?: boolean;
  /** Apply the query-cache patch immediately, but roll it back if remote authority rejects it. */
  optimisticRemoteConfirmed?: boolean;
  /** Create-only clinical crib command, bound to the parent episode confirmed by the user. */
  clinicalCribCreate?: ClinicalCribCreateRequest;
  /** User-confirmed replacement of one occupied bed with its canonical empty shape. */
  intentionalBedClear?: IntentionalBedClearRequest;
  specialtyIntent?: SpecialtyManualIntent;
  /** Internal lease for a patch executed inside an existing daily-record write critical section. */
  dailyRecordWriteLease?: DailyRecordWriteLease;
  /** The session the edit began in; captured at the public write boundary. */
  authoringSession: AuthoringSession;
}

const assertDate = (date: string, operation: string): void => {
  if (!date || !ISO_DATE_REGEX.test(date)) {
    throw new Error(`[RepositoryContract] Invalid date format for ${operation}: "${date}"`);
  }
};

export const createSaveDailyRecordCommand = (
  record: DailyRecord,
  expectedLastUpdated?: string
): SaveDailyRecordCommand => {
  assertDate(record.date, 'save');
  return {
    date: record.date,
    record,
    expectedLastUpdated,
    contexts: classifyDailyRecordSaveContexts(),
  };
};

export const createPartialUpdateDailyRecordCommand = (
  date: string,
  patch: DailyRecordPatch
): PartialUpdateDailyRecordCommand => {
  assertDate(date, 'updatePartial');
  if (!patch || typeof patch !== 'object' || Object.keys(patch).length === 0) {
    throw new Error('[RepositoryContract] updatePartial requires at least one patch field');
  }
  return {
    date,
    patch,
    contexts: classifyDailyRecordPatchContexts(patch),
  };
};

export type DailyRecordDomainContext =
  'clinical' | 'staffing' | 'movements' | 'handoff' | 'metadata' | 'unknown';

const resolveDomainContextForPath = (path: string): DailyRecordDomainContext => {
  if (path.startsWith('beds.')) return 'clinical';
  if (
    path.startsWith('nurses') ||
    path.startsWith('tens') ||
    path === 'activeExtraBeds' ||
    path.startsWith('activeExtraBeds.')
  ) {
    return 'staffing';
  }
  if (path.startsWith('discharges') || path.startsWith('transfers') || path.startsWith('cma')) {
    return 'movements';
  }
  if (path.toLowerCase().includes('handoff')) return 'handoff';
  if (
    path === 'date' ||
    path === 'lastUpdated' ||
    path === 'schemaVersion' ||
    path === 'dateTimestamp'
  ) {
    return 'metadata';
  }
  return 'unknown';
};

export const classifyDailyRecordPatchContexts = (
  patch: DailyRecordPatch
): DailyRecordDomainContext[] =>
  Array.from(new Set(Object.keys(patch).map(resolveDomainContextForPath).filter(Boolean)));

export const classifyDailyRecordSaveContexts = (): DailyRecordDomainContext[] => [
  'clinical',
  'staffing',
  'movements',
  'handoff',
  'metadata',
];
