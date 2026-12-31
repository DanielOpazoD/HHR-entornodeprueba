const { randomUUID } = require('node:crypto');
const { isCalendarDay } = require('../hospitalCalendarDay');
const { dischargeKey } = require('./cudyrDischargeContract');

const POLICY_V3 = 3;
const MAX_EPISODE_MONTHS = 120;

const monthRef = (hospital, month) => hospital.collection('cudyrMonths').doc(month);
const monthGuardRef = (hospital, month) =>
  hospital.collection('cudyrArchiveVersions').doc(`monthGuard_${month}`);
const dischargePublicationRef = hospital =>
  hospital.collection('cudyrArchiveVersions').doc('dischargePublication');

const createGuardToken = (now, kind, operationId) =>
  `${now}:${kind}:${String(operationId || '')}:${randomUUID().slice(0, 8)}`;

const bumpMonthGuardInTx = (tx, guardRef, { month, kind, operationId = '', now }) => {
  if (!guardRef || typeof tx?.set !== 'function') return;
  tx.set(guardRef, {
    schemaVersion: 1,
    month,
    kind,
    operationId: String(operationId || ''),
    token: createGuardToken(now, kind, operationId),
    updatedAt: now,
  });
};

/**
 * @param {any} data
 * @param {string} [expectedMonth]
 */
const isV3MonthIndex = (data, expectedMonth) =>
  Boolean(
    data &&
    typeof data === 'object' &&
    data.schemaVersion === 1 &&
    data.policyVersion === POLICY_V3 &&
    typeof data.month === 'string' &&
    /^\d{4}-\d{2}$/.test(data.month) &&
    (!expectedMonth || data.month === expectedMonth) &&
    Number.isInteger(data.revision) &&
    data.revision >= 1 &&
    data.days &&
    typeof data.days === 'object' &&
    !Array.isArray(data.days)
  );

/**
 * Reads `cudyrMonths/{YYYY-MM}` index docs for `dates` (and optional explicit `extraMonths`)
 * during a transaction's read phase. Returns safely when a unit-test mock omits v3 indices.
 */
const readMonthIndicesForDatesInTx = async (tx, hospital, dates, extraMonths = []) => {
  const months = [
    ...new Set([
      ...(dates || []).filter(isCalendarDay).map(d => d.slice(0, 7)),
      ...(extraMonths || []).filter(m => typeof m === 'string' && /^\d{4}-\d{2}$/.test(m)),
    ]),
  ].sort();
  if (
    !months.length ||
    typeof hospital?.collection !== 'function' ||
    typeof tx?.get !== 'function'
  ) {
    return new Map();
  }
  const refs = months.map(m => monthRef(hospital, m));
  const snaps = await Promise.all(refs.map(ref => tx.get(ref)));
  const map = new Map();
  months.forEach((month, idx) => {
    map.set(month, {
      ref: refs[idx],
      guardRef: monthGuardRef(hospital, month),
      snap: snaps[idx],
    });
  });
  return map;
};

/**
 * Marks affected materialized days dirty inside an existing writer transaction.
 * When `onlyMutable` is true (supplements / live captures / census sources), already-`conforme`
 * days are strictly untouched. Always bumps the per-month source guard when an unmaterialized
 * month is written to, preventing concurrent first materialization from publishing stale data.
 *
 * @param {any} tx
 * @param {Map<string, any>} monthMap
 * @param {{
 *   dates?: string[];
 *   months?: string[];
 *   kind: string;
 *   operationId?: string;
 *   onlyMutable?: boolean;
 *   now?: string;
 *   addLegacyCensusDate?: string;
 *   withdrawAllApprovals?: boolean;
 *   reviewRevision?: number;
 *   forceGuardBump?: boolean;
 * }} options
 */
const applyDirtyMarksToMonthsInTx = (
  tx,
  monthMap,
  {
    dates = [],
    months = [],
    kind,
    operationId = '',
    onlyMutable = false,
    now = new Date().toISOString(),
    addLegacyCensusDate = '',
    withdrawAllApprovals = false,
    reviewRevision = undefined,
    forceGuardBump = false,
  }
) => {
  if (!monthMap || !monthMap.size) return;
  const explicitMonths = new Set(
    (months || []).filter(m => typeof m === 'string' && /^\d{4}-\d{2}$/.test(m))
  );
  const datesByMonth = new Map();
  for (const m of explicitMonths) {
    if (!datesByMonth.has(m)) {
      datesByMonth.set(m, []);
    }
  }
  for (const date of [...new Set((dates || []).filter(isCalendarDay))]) {
    const m = date.slice(0, 7);
    const list = datesByMonth.get(m) || [];
    list.push(date);
    datesByMonth.set(m, list);
  }

  for (const [month, targetDates] of datesByMonth) {
    const record = monthMap.get(month);
    if (!record) continue;
    if (!record.snap?.exists) {
      bumpMonthGuardInTx(tx, record.guardRef, { month, kind, operationId, now });
      continue;
    }
    const index = record.snap.data();
    if (!isV3MonthIndex(index, month)) continue;

    let changed = false;
    // R13-01: When new evidence can affect a month undergoing concurrent materialization
    // (even if existing indexed days are all conforme or the episode is not yet indexed),
    // bump `monthGuard` without reopening conforme days or incrementing `index.revision`.
    let guardNeedsBump = Boolean(forceGuardBump || explicitMonths.has(month));
    let invalidatesOfficial = false;
    const nextDays = { ...index.days };
    const nextLegacyCensusDates = Array.isArray(index.legacyCensusDates)
      ? [...index.legacyCensusDates]
      : [];

    if (addLegacyCensusDate && !nextLegacyCensusDates.includes(addLegacyCensusDate)) {
      nextLegacyCensusDates.push(addLegacyCensusDate);
      nextLegacyCensusDates.sort();
      changed = true;
    }

    if (typeof reviewRevision === 'number' && index.reviewRevision !== reviewRevision) {
      changed = true;
    }

    const newlyDirtiedDates = new Set();

    if (withdrawAllApprovals) {
      if (index.official) {
        invalidatesOfficial = true;
        changed = true;
      }
      for (const [dayDate, dayEntry] of Object.entries(nextDays)) {
        if (!dayEntry?.approved) continue;
        const { approved: _removed, ...rest } = dayEntry;
        // P2-E: Separate monthly/daily approval revocation from clinical reopening.
        // Ordinary HHR census days stay `conforme` without minting new revisions;
        // only documentarily reconstructed days (which required approval to be conforme)
        // must be marked dirty so they revert to pending/census_missing.
        nextDays[dayDate] = dayEntry.reconstructed
          ? {
              ...rest,
              dirty: {
                kind,
                operationId: String(operationId || ''),
                at: now,
              },
            }
          : rest;
        if (dayEntry.reconstructed) newlyDirtiedDates.add(dayDate);
        changed = true;
      }
    }

    for (const date of targetDates) {
      const entry = nextDays[date];
      if (!entry) {
        // P1-A: Date not yet materialized inside an existing month index — bump guard so any
        // concurrent materializer preparing this date aborts and retries with fresh sources.
        guardNeedsBump = true;
        newlyDirtiedDates.add(date);
        continue;
      }
      // Golden rule: automatic/supplement writes NEVER reopen clean already-conforme days.
      // R3-04: A day that is already `dirty` (e.g. reopened by an undone exclusion) IS actively
      // rebuilding and must still receive invalidation + bump monthGuard.
      if (onlyMutable && entry.state === 'conforme' && !entry.dirty) continue;
      const base = onlyMutable
        ? entry
        : (() => {
            const { approved: _removed, ...rest } = entry;
            return rest;
          })();
      nextDays[date] = {
        ...base,
        dirty: {
          kind,
          operationId: String(operationId || ''),
          at: now,
        },
      };
      newlyDirtiedDates.add(date);
      changed = true;
      if (index.official) invalidatesOfficial = true;
    }

    // R3-03: Propagate dirty marks to any continuity-dependent / reconstructed day whose anchor
    // date in `dependsOnDates` changed (e.g. D01 excluded invalidates D02 reconstructed between D01 & D03).
    if (newlyDirtiedDates.size > 0) {
      for (const [otherDate, otherEntry] of Object.entries(nextDays)) {
        if (newlyDirtiedDates.has(otherDate)) continue;
        if (!Array.isArray(otherEntry?.dependsOnDates) || !otherEntry.dependsOnDates.length) {
          continue;
        }
        if (!otherEntry.dependsOnDates.some(dep => newlyDirtiedDates.has(dep))) continue;
        if (onlyMutable && otherEntry.state === 'conforme' && !otherEntry.dirty) continue;
        const base = onlyMutable
          ? otherEntry
          : (() => {
              const { approved: _removed, ...rest } = otherEntry;
              return rest;
            })();
        nextDays[otherDate] = {
          ...base,
          dirty: {
            kind: `${kind}:dependency`,
            operationId: String(operationId || ''),
            at: now,
          },
        };
        changed = true;
        if (index.official) invalidatesOfficial = true;
      }
    }

    if (!changed) {
      if (guardNeedsBump) {
        bumpMonthGuardInTx(tx, record.guardRef, { month, kind, operationId, now });
      }
      continue;
    }
    const nextIndex = {
      ...index,
      revision: (index.revision || 0) + 1,
      updatedAt: now,
      ...(typeof reviewRevision === 'number' ? { reviewRevision } : {}),
      days: nextDays,
      legacyCensusDates: nextLegacyCensusDates,
    };
    if (invalidatesOfficial) delete nextIndex.official;
    tx.set(record.ref, nextIndex);
    bumpMonthGuardInTx(tx, record.guardRef, { month, kind, operationId, now });
  }
};

/** Marks only non-conforme days in `reportMonth` (plus optional previous-month last night) dirty. */
const applySupplementDirtyMarksInTx = (
  tx,
  monthMap,
  { reportMonth, previousMonthLastDate, operationId = '', now = new Date().toISOString() }
) => {
  if (!monthMap || !monthMap.size) return;
  const currentRecord = monthMap.get(reportMonth);
  if (currentRecord && !currentRecord.snap?.exists) {
    bumpMonthGuardInTx(tx, currentRecord.guardRef, {
      month: reportMonth,
      kind: 'monthly-supplement',
      operationId,
      now,
    });
  } else if (
    currentRecord?.snap?.exists &&
    isV3MonthIndex(currentRecord.snap.data(), reportMonth)
  ) {
    const index = currentRecord.snap.data();
    const mutableDates = Object.keys(index.days).filter(
      date => index.days[date]?.state !== 'conforme' || Boolean(index.days[date]?.dirty)
    );
    if (mutableDates.length) {
      applyDirtyMarksToMonthsInTx(tx, monthMap, {
        dates: mutableDates,
        kind: 'monthly-supplement',
        operationId,
        onlyMutable: true,
        now,
      });
    } else {
      // P1-A: Even if all materialized days so far are conforme, unmaterialized dates of
      // `reportMonth` may be preparing concurrently — bump the guard without touching conforme days.
      bumpMonthGuardInTx(tx, currentRecord.guardRef, {
        month: reportMonth,
        kind: 'monthly-supplement',
        operationId,
        now,
      });
    }
  }
  if (previousMonthLastDate) {
    applyDirtyMarksToMonthsInTx(tx, monthMap, {
      dates: [previousMonthLastDate],
      kind: 'monthly-supplement',
      operationId,
      onlyMutable: true,
      now,
    });
  }
};

const readMonthIndicesForEpisodeInTx = async (tx, hospital, clinicalEpisodeId) => {
  if (
    !clinicalEpisodeId ||
    typeof hospital?.collection !== 'function' ||
    typeof tx?.get !== 'function'
  ) {
    return [];
  }
  const col = hospital.collection('cudyrMonths');
  if (typeof col?.where !== 'function') return [];
  const query = col
    .where('episodeKeys', 'array-contains', dischargeKey(clinicalEpisodeId))
    .limit(MAX_EPISODE_MONTHS);
  const snap = await tx.get(query);
  if (!snap || !Array.isArray(snap.docs)) return [];
  return snap.docs;
};

/**
 * @param {any} tx
 * @param {any[]} monthDocs
 * @param {{
 *   clinicalEpisodeId: string;
 *   kind: string;
 *   operationId?: string;
 *   onlyMutable?: boolean;
 *   now?: string;
 *   hospital?: any;
 * }} options
 */
const applyEpisodeDirtyMarksInTx = (
  tx,
  monthDocs,
  {
    clinicalEpisodeId,
    kind,
    operationId = '',
    onlyMutable = false,
    now = new Date().toISOString(),
    hospital = null,
  }
) => {
  if (!monthDocs || !monthDocs.length || !clinicalEpisodeId) return;
  const epKey = dischargeKey(clinicalEpisodeId);
  for (const doc of monthDocs) {
    if (!doc.exists) continue;
    const index = doc.data();
    if (!isV3MonthIndex(index, doc.id)) continue;
    let changed = false;
    let invalidatesOfficial = false;
    const nextDays = { ...index.days };
    const newlyDirtiedDates = new Set();
    for (const [date, entry] of Object.entries(nextDays)) {
      if (!Array.isArray(entry.episodeKeys) || !entry.episodeKeys.includes(epKey)) continue;
      if (onlyMutable && entry.state === 'conforme' && !entry.dirty) continue;
      const base = onlyMutable
        ? entry
        : (() => {
            const { approved: _removed, ...rest } = entry;
            return rest;
          })();
      nextDays[date] = {
        ...base,
        dirty: {
          kind,
          operationId: String(operationId || ''),
          at: now,
        },
      };
      newlyDirtiedDates.add(date);
      changed = true;
      if (index.official) invalidatesOfficial = true;
    }
    if (newlyDirtiedDates.size > 0) {
      for (const [otherDate, otherEntry] of Object.entries(nextDays)) {
        if (newlyDirtiedDates.has(otherDate)) continue;
        if (!Array.isArray(otherEntry?.dependsOnDates) || !otherEntry.dependsOnDates.length) {
          continue;
        }
        if (!otherEntry.dependsOnDates.some(dep => newlyDirtiedDates.has(dep))) continue;
        if (onlyMutable && otherEntry.state === 'conforme' && !otherEntry.dirty) continue;
        const base = onlyMutable
          ? otherEntry
          : (() => {
              const { approved: _removed, ...rest } = otherEntry;
              return rest;
            })();
        nextDays[otherDate] = {
          ...base,
          dirty: {
            kind: `${kind}:dependency`,
            operationId: String(operationId || ''),
            at: now,
          },
        };
        changed = true;
        if (index.official) invalidatesOfficial = true;
      }
    }
    if (!changed) {
      if (onlyMutable && hospital && typeof hospital.collection === 'function') {
        bumpMonthGuardInTx(tx, monthGuardRef(hospital, index.month), {
          month: index.month,
          kind,
          operationId,
          now,
        });
      }
      continue;
    }
    const nextIndex = {
      ...index,
      revision: (index.revision || 0) + 1,
      updatedAt: now,
      days: nextDays,
    };
    if (invalidatesOfficial || !onlyMutable) delete nextIndex.official;
    tx.set(doc.ref, nextIndex);
    if (hospital && typeof hospital.collection === 'function') {
      bumpMonthGuardInTx(tx, monthGuardRef(hospital, index.month), {
        month: index.month,
        kind,
        operationId,
        now,
      });
    }
  }
};

module.exports = {
  POLICY_V3,
  monthRef,
  monthGuardRef,
  dischargePublicationRef,
  bumpMonthGuardInTx,
  isV3MonthIndex,
  readMonthIndicesForDatesInTx,
  applyDirtyMarksToMonthsInTx,
  applySupplementDirtyMarksInTx,
  readMonthIndicesForEpisodeInTx,
  applyEpisodeDirtyMarksInTx,
};
