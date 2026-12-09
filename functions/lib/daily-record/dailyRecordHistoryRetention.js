const { addCalendarDays, hospitalCalendarDay, isCalendarDay } = require('../hospitalCalendarDay');

/**
 * @typedef {{ seconds: number, nanoseconds: number }} SnapshotInstant
 * @typedef {{ id: string, snapshotTimestamp?: unknown }} HistorySnapshotSummary
 */

/**
 * @param {unknown} value
 * @returns {value is string}
 */
const isValidCalendarDay = value =>
  typeof value === 'string' && isCalendarDay(value) && value >= '0001-01-01';

/**
 * @param {Date} [now]
 * @returns {string}
 */
const historyRetentionCutoff = (now = new Date()) => addCalendarDays(hospitalCalendarDay(now), -30);

/**
 * Preserve nanoseconds when Firestore timestamps or ISO strings differ within a millisecond.
 *
 * @param {unknown} value
 * @returns {SnapshotInstant | null}
 */
const snapshotInstant = value => {
  if (value instanceof Date) {
    const milliseconds = value.getTime();
    if (!Number.isFinite(milliseconds)) return null;
    const seconds = Math.floor(milliseconds / 1000);
    return { seconds, nanoseconds: (milliseconds - seconds * 1000) * 1e6 };
  }
  if (value && typeof value === 'object') {
    const { seconds, nanoseconds } = /** @type {{ seconds?: unknown, nanoseconds?: unknown }} */ (
      value
    );
    return typeof seconds === 'number' &&
      Number.isInteger(seconds) &&
      seconds >= -62135596800 &&
      seconds <= 253402300799 &&
      typeof nanoseconds === 'number' &&
      Number.isInteger(nanoseconds) &&
      nanoseconds >= 0 &&
      nanoseconds < 1e9
      ? { seconds, nanoseconds }
      : null;
  }
  if (typeof value !== 'string') return null;
  const iso = value.match(
    /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/
  );
  const [, isoDay, isoHour, isoMinute, isoSecond, isoFraction] = iso || [];
  if (
    !iso ||
    !isoDay ||
    !isoHour ||
    !isoMinute ||
    !isoSecond ||
    !isValidCalendarDay(isoDay) ||
    +isoHour > 23 ||
    +isoMinute > 59 ||
    +isoSecond > 59
  ) {
    return null;
  }
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds)) return null;
  return {
    seconds: Math.floor(milliseconds / 1000),
    nanoseconds: Number((isoFraction || '').padEnd(9, '0')),
  };
};

/**
 * Invalid/missing timestamps are retained outside the two dated copies.
 *
 * @param {{
 *   dayId: string,
 *   cutoffDay: string,
 *   snapshots: HistorySnapshotSummary[],
 * }} params
 * @returns {{ deleteIds: string[], keepIds: string[] }}
 */
const selectDailyRecordHistory = ({ dayId, cutoffDay, snapshots }) => {
  if (!isValidCalendarDay(dayId) || !isValidCalendarDay(cutoffDay) || dayId >= cutoffDay) {
    return { deleteIds: [], keepIds: snapshots.map(snapshot => snapshot.id) };
  }
  const dated = snapshots
    .map(snapshot => ({ id: snapshot.id, instant: snapshotInstant(snapshot.snapshotTimestamp) }))
    .filter(
      /** @returns {snapshot is { id: string, instant: SnapshotInstant }} */
      snapshot => snapshot.instant !== null
    )
    .sort(
      (a, b) =>
        b.instant.seconds - a.instant.seconds ||
        b.instant.nanoseconds - a.instant.nanoseconds ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    );
  const deleteIds = dated.slice(2).map(snapshot => snapshot.id);
  const deleted = new Set(deleteIds);
  return {
    deleteIds,
    keepIds: snapshots.filter(snapshot => !deleted.has(snapshot.id)).map(snapshot => snapshot.id),
  };
};

module.exports = { isValidCalendarDay, historyRetentionCutoff, selectDailyRecordHistory };
