import type { PartialUpdateDailyRecordOptions } from './dailyRecordCommands';

/**
 * What a partial daily-record write is, as one named intent instead of a combination of flags.
 *
 * - `local_first`: ordinary census edit. Persisted locally and queued; may be authored offline.
 * - `authority_first`: the server commits before anything is stored locally.
 * - `bed_clear`: user-confirmed replacement of an occupied bed or crib with its empty shape.
 * - `crib_create`: create-only clinical crib bound to the confirmed parent episode.
 * - `specialty`: exact online specialty decision.
 *
 * The last three are exact commands: the server accepts or rejects them as a whole.
 */
export type DailyRecordWriteIntentKind =
  'local_first' | 'authority_first' | 'bed_clear' | 'crib_create' | 'specialty';

export type DailyRecordWriteIntentOptions = Pick<
  PartialUpdateDailyRecordOptions,
  | 'requireAtomicCas'
  | 'requireRemoteAuthorityFirst'
  | 'optimisticRemoteConfirmed'
  | 'clinicalCribCreate'
  | 'intentionalBedClear'
  | 'specialtyIntent'
>;

export interface DailyRecordWriteIntent {
  kind: DailyRecordWriteIntentKind;
  /** Bed clear, crib creation or specialty decision: never merged, never queued offline. */
  exactCommand: boolean;
  /** The server decides before local persistence, so the write needs a connection. */
  remoteAuthorityFirst: boolean;
  /**
   * The write starts from the census on screen instead of a remote freshness read: the command is
   * reversible and the server binds it to its own snapshot before committing.
   */
  startsFromVisibleCensus: boolean;
}

const resolveKind = (options: DailyRecordWriteIntentOptions): DailyRecordWriteIntentKind => {
  if (options.specialtyIntent) return 'specialty';
  if (options.intentionalBedClear) return 'bed_clear';
  if (options.clinicalCribCreate) return 'crib_create';
  return options.requireRemoteAuthorityFirst ? 'authority_first' : 'local_first';
};

/** The single place where the write flags are read as an intent. */
export const resolveDailyRecordWriteIntent = (
  options: DailyRecordWriteIntentOptions | undefined
): DailyRecordWriteIntent => {
  const flags = options ?? {};
  const kind = resolveKind(flags);
  return {
    kind,
    exactCommand: kind === 'specialty' || kind === 'bed_clear' || kind === 'crib_create',
    remoteAuthorityFirst: kind !== 'local_first',
    startsFromVisibleCensus:
      Boolean(flags.intentionalBedClear) ||
      (flags.optimisticRemoteConfirmed === true &&
        flags.requireRemoteAuthorityFirst === true &&
        flags.requireAtomicCas === true),
  };
};
