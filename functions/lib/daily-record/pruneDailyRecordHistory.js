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
// Bounded rolling window for nightly CUDYR day revision cleanup so historical months stay untouched.
const CUDYR_REVISION_PRUNE_LOOKBACK_DAYS = 90;
// Grace window before deleting superseded CUDYR day revision docs (>> 120 s max callable timeout).
const CUDYR_REVISION_GRACE_MS = 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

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
 * Deletes superseded `cudyrMonths/{month}/days/{date}_r{k}` revision documents whose revision is
 * strictly below the active index revision and older than `CUDYR_REVISION_GRACE_MS`, using
 * metadata-only `select()` reads so gzip payloads are never transferred.
 *
 * @param {{
 *   firestore: PruneFirestoreLike,
 *   apply?: boolean,
 *   now?: Date,
 *   lookbackDays?: number | null,
 *   elapsedMs?: () => number,
 *   maxDurationMs?: number,
 * }} params
 */
const runCudyrDayRevisionPrune = async ({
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
    monthsReviewed: 0,
    revisionsDeleted: 0,
    revisionsKept: 0,
    revisionsToDelete: 0,
    stoppedForTime: false,
  };
  const outOfTime = () => {
    if (elapsedMs() < maxDurationMs) return false;
    counts.stoppedForTime = true;
    return true;
  };
  const cutoffMs = now.getTime() - CUDYR_REVISION_GRACE_MS;
  const earliestUpdatedMs =
    typeof lookbackDays === 'number' && Number.isInteger(lookbackDays) && lookbackDays > 0
      ? now.getTime() - lookbackDays * DAY_MS
      : null;
  const cudyrMonths = /** @type {ListableFirestoreCollectionRefLike} */ (
    getHospitalRef(db).collection('cudyrMonths')
  );
  if (typeof cudyrMonths.listDocuments !== 'function' || outOfTime()) return counts;
  const monthRefs = await cudyrMonths.listDocuments();
  if (monthRefs.length === 0 || outOfTime()) return counts;
  const batchReadableDb =
    /** @type {FirestoreLike & { getAll?: (...refs: FirestoreDocumentRefLike[]) => Promise<FirestoreDocumentSnapshotLike[]> }} */ (
      db
    );
  const monthSnaps =
    typeof batchReadableDb.getAll === 'function'
      ? await batchReadableDb.getAll(...monthRefs)
      : await Promise.all(monthRefs.map(ref => ref.get()));
  for (let index = 0; index < monthRefs.length; index += 1) {
    if (outOfTime()) break;
    const monthRef = monthRefs[index];
    const monthSnap = monthSnaps[index];
    if (!monthRef || !monthSnap?.exists) continue;
    const indexData = monthSnap.data();
    const indexDays =
      indexData && typeof indexData.days === 'object' && indexData.days !== null
        ? /** @type {Record<string, { revision?: unknown } | undefined>} */ (indexData.days)
        : null;
    const indexUpdatedMs =
      indexData && typeof indexData.updatedAt === 'string' ? Date.parse(indexData.updatedAt) : NaN;
    // Skip any month whose index changed within the grace window (active readers) or before
    // the rolling lookback window (already settled in earlier nightly runs).
    if (!indexDays || !Number.isFinite(indexUpdatedMs) || indexUpdatedMs > cutoffMs) continue;
    if (earliestUpdatedMs !== null && indexUpdatedMs < earliestUpdatedMs) continue;
    counts.monthsReviewed += 1;
    const daysCol = monthRef.collection('days');
    const revSnaps = await daysCol.select('date', 'revision', 'materializedAt').get();
    /** @type {string[]} */
    const deleteIds = [];
    for (const snap of revSnaps.docs) {
      const date = snap.get?.('date');
      const revision = snap.get?.('revision');
      const materializedAt = snap.get?.('materializedAt');
      const activeRevision = typeof date === 'string' ? indexDays[date]?.revision : undefined;
      const materializedMs = typeof materializedAt === 'string' ? Date.parse(materializedAt) : NaN;
      if (
        typeof date === 'string' &&
        typeof revision === 'number' &&
        Number.isInteger(revision) &&
        typeof activeRevision === 'number' &&
        Number.isInteger(activeRevision) &&
        revision < activeRevision &&
        Number.isFinite(materializedMs) &&
        materializedMs <= cutoffMs
      ) {
        deleteIds.push(snap.id);
      }
    }
    counts.revisionsToDelete += deleteIds.length;
    counts.revisionsKept += revSnaps.docs.length;
    if (outOfTime() || !apply) continue;
    for (let offset = 0; offset < deleteIds.length; offset += DELETE_BATCH_SIZE) {
      if (outOfTime()) break;
      const ids = deleteIds.slice(offset, offset + DELETE_BATCH_SIZE);
      const batch = db.batch();
      for (const id of ids) batch.delete(daysCol.doc(id));
      await batch.commit();
      counts.revisionsDeleted += ids.length;
      counts.revisionsKept -= ids.length;
    }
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
      const started = performance.now();
      const elapsedMs = () => performance.now() - started;
      try {
        const counts = await runDailyRecordHistoryPrune({
          firestore,
          apply: true,
          lookbackDays: NIGHTLY_PRUNE_LOOKBACK_DAYS,
          elapsedMs,
        });
        logger.info('daily_record_history_prune', counts);
        if (!counts.stoppedForTime) {
          try {
            const cudyrCounts = await runCudyrDayRevisionPrune({
              firestore,
              apply: true,
              lookbackDays: CUDYR_REVISION_PRUNE_LOOKBACK_DAYS,
              elapsedMs,
            });
            logger.info('cudyr_day_revision_prune', cudyrCounts);
          } catch (cudyrError) {
            const cudyrCode =
              typeof cudyrError === 'object' && cudyrError !== null && 'code' in cudyrError
                ? cudyrError.code
                : null;
            logger.warn('cudyr_day_revision_prune_failed', {
              failed: true,
              code: Number.isInteger(cudyrCode) ? cudyrCode : null,
            });
          }
        }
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
  CUDYR_REVISION_GRACE_MS,
  NIGHTLY_PRUNE_LOOKBACK_DAYS,
  createDailyRecordHistoryFunctions,
  runCudyrDayRevisionPrune,
  runDailyRecordHistoryPrune,
};
