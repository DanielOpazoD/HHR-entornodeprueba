import type { DailyRecord } from '@/types/domain/dailyRecord';

export interface ClinicalFillDerivedView {
  /** Combined view (phase 1a clinical-derived split, D10): rebuild input only. */
  record: DailyRecord;
  /** The un-overlaid day `record` was built from: the only valid write base, retry or audit input. */
  day: DailyRecord;
}

const revision = (record: DailyRecord): unknown =>
  (record as DailyRecord & { meta?: { revision?: unknown } }).meta?.revision;

// D2: episode writes also advance the authoritative day revision or layout generation.
// Reuse only within this batch, after re-reading the server day at the write turn.
const sameDerivedRevision = async (a: DailyRecord, b: DailyRecord) => {
  const dayRevision = revision(a);
  if (
    a.date !== b.date ||
    !a.lastUpdated ||
    a.lastUpdated !== b.lastUpdated ||
    typeof dayRevision !== 'number' ||
    !Number.isSafeInteger(dayRevision) ||
    dayRevision < 0 ||
    dayRevision !== revision(b)
  )
    return false;
  const { readClinicalDerivedLayout } = await import('@/services/storage/clinicalDerivedContract');
  const previous = readClinicalDerivedLayout(a);
  const current = readClinicalDerivedLayout(b);
  return (
    previous.status === 'marked' &&
    current.status === 'marked' &&
    previous.layout.version === current.layout.version &&
    previous.layout.generation === current.layout.generation
  );
};

/**
 * Overlays a split day's episode documents on a record that feeds the Rayen rebuild
 * (`rebuildClinicalEnrichmentOperations`). Documents are read from the server in strict mode; a
 * document ahead of the day re-reads the day once through `reloadDay` (a server read) and then
 * fails closed with `ClinicalDerivedReadError`. A day without a marker comes back as is, without
 * loading the read path or reading anything.
 */
export const readClinicalFillDerivedView = async (
  day: DailyRecord,
  reloadDay: () => Promise<DailyRecord | null>,
  previous?: ClinicalFillDerivedView
): Promise<ClinicalFillDerivedView> => {
  if (day.clinicalDerivedLayout == null) return { record: day, day };
  if (previous && (await sameDerivedRevision(previous.day, day)))
    return { record: previous.record, day };
  const { readDailyRecordWithClinicalDerived } =
    await import('@/services/repositories/dailyRecordClinicalDerivedReadService');
  const view = await readDailyRecordWithClinicalDerived(day, {
    mode: 'strict',
    reloadRecord: reloadDay,
  });
  return { record: view.record, day: view.day };
};
