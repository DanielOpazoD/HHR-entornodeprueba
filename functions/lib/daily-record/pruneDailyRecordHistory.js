const { onSchedule } = require('firebase-functions/v2/scheduler');
const logger = require('firebase-functions/logger');
const { getHospitalRef, resolveFirebaseProjectId } = require('../runtime/runtimeConfig');
const { HOSPITAL_TIME_ZONE, addCalendarDays } = require('../hospitalCalendarDay');
const {
  isValidCalendarDay,
  historyRetentionCutoff,
  selectDailyRecordHistory,
} = require('./dailyRecordHistoryRetention');

// Copies can weigh some 300 KB, and a batch of 400 stopped this run at the same day every time.
const DELETE_BATCH_SIZE = 20;
// Scheduled nightly runs scan a bounded rolling window older than cutoffDay (O(1) per night
// instead of re-reading every year of already-pruned history). Manual backfills pass null.
const NIGHTLY_PRUNE_LOOKBACK_DAYS = 60;

/**
 * @typedef {FirestoreLike | import('firebase-admin/firestore').Firestore} PruneFirestoreLike
 */
/**
 * @typedef {FirestoreCollectionRefLike & {
 *   listDocuments(): Promise<FirestoreDocumentRefLike[]>,
 * }} ListableFirestoreCollectionRefLike
 */

/**
 * @param {{
 *   firestore: PruneFirestoreLike,
 *   apply?: boolean,
 *   now?: Date,
 *   lookbackDays?: number | null,
 *   elapsedMs?: () => number,
 *   maxDurationMs?: number,
 * }} params
 */
const runDailyRecordHistoryPrune = async ({
  firestore,
  apply = false,
  now = new Date(),
  lookbackDays = 0,
  elapsedMs = (() => {
    const started = performance.now();
    return () => performance.now() - started;
  })(),
  maxDurationMs = 480_000,
}) => {
  const db = /** @type {FirestoreLike} */ (/** @type {unknown} */ (firestore));
  const counts = {
    daysReviewed: 0,
    snapshotsDeleted: 0,
    snapshotsKept: 0,
    snapshotsToDelete: 0,
    stoppedForTime: false,
  };
  const outOfTime = () => {
    if (elapsedMs() < maxDurationMs) return false;
    counts.stoppedForTime = true;
    return true;
  };
  const cutoffDay = historyRetentionCutoff(now);
  const earliestDay =
    typeof lookbackDays === 'number' && Number.isInteger(lookbackDays) && lookbackDays > 0
      ? addCalendarDays(cutoffDay, -lookbackDays)
      : null;
  if (outOfTime()) return counts;
  const dailyRecords = /** @type {ListableFirestoreCollectionRefLike} */ (
    getHospitalRef(db).collection('dailyRecords')
  );
  const rawDays = await dailyRecords.listDocuments();
  // Bounded nightly runs prune newest-eligible days first so newly expired history is never
  // starved behind older days if a run hits the time budget.
  const days = earliestDay
    ? [...rawDays].sort((left, right) => right.id.localeCompare(left.id))
    : rawDays;
  for (const day of days) {
    if (outOfTime()) break;
    if (!isValidCalendarDay(day.id)) continue;
    counts.daysReviewed += 1;
    if (day.id >= cutoffDay) continue;
    if (earliestDay && day.id < earliestDay) continue;
    const history = day.collection('history');
    const copies = await history.select('snapshotTimestamp').get();
    const { deleteIds } = selectDailyRecordHistory({
      dayId: day.id,
      cutoffDay,
      snapshots: copies.docs.map(copy => ({
        id: copy.id,
        snapshotTimestamp: copy.get?.('snapshotTimestamp'),
      })),
    });
    counts.snapshotsToDelete += deleteIds.length;
    // Kept means still present among the copies read, including dry-run and uncommitted batches.
    counts.snapshotsKept += copies.docs.length;
    if (outOfTime()) break;
    if (!apply) continue;
    for (let offset = 0; offset < deleteIds.length; offset += DELETE_BATCH_SIZE) {
      if (outOfTime()) break;
      const ids = deleteIds.slice(offset, offset + DELETE_BATCH_SIZE);
      const batch = db.batch();
      for (const id of ids) batch.delete(history.doc(id));
      await batch.commit();
      counts.snapshotsDeleted += ids.length;
      counts.snapshotsKept -= ids.length;
    }
    if (counts.stoppedForTime) break;
  }
  return counts;
};

/**
 * @param {{ firestore: PruneFirestoreLike }} params
 */
const createDailyRecordHistoryFunctions = ({ firestore }) => ({
  // Cloud Scheduler is not available in southamerica-west1; southamerica-east1 is the closest supported region.
  pruneDailyRecordHistoryV2: onSchedule(
    {
      region: 'southamerica-east1',
      serviceAccount: `${resolveFirebaseProjectId()}@appspot.gserviceaccount.com`,
      schedule: '30 4 * * *',
      timeZone: HOSPITAL_TIME_ZONE,
      timeoutSeconds: 540,
      memory: '512MiB',
      cpu: 'gcf_gen1',
      maxInstances: 1,
    },
    async () => {
      try {
        const counts = await runDailyRecordHistoryPrune({
          firestore,
          apply: true,
          lookbackDays: NIGHTLY_PRUNE_LOOKBACK_DAYS,
        });
        logger.info('daily_record_history_prune', counts);
      } catch (error) {
        const errorCode =
          typeof error === 'object' && error !== null && 'code' in error ? error.code : null;
        // Only the numeric status: no raw SDK errors, paths or snapshot contents in telemetry.
        logger.error('daily_record_history_prune_failed', {
          failed: true,
          code: Number.isInteger(errorCode) ? errorCode : null,
        });
        throw new Error('Daily record history pruning failed');
      }
    }
  ),
});

module.exports = {
  NIGHTLY_PRUNE_LOOKBACK_DAYS,
  createDailyRecordHistoryFunctions,
  runDailyRecordHistoryPrune,
};
