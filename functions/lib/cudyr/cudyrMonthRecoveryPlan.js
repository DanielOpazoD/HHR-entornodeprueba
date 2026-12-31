const { HttpsError } = require('firebase-functions/v2/https');
const { hospitalDateTimeParts, isCalendarDay } = require('../hospitalCalendarDay');
const { monthValue } = require('./cudyrSupplementContract');
const { readOfficialReport, verifyAndUnpackOfficialReport } = require('./cudyrOfficialReportStore');
const { monthRef, isV3MonthIndex } = require('./cudyrMonthInvalidation');
const { isValidIndicatorDayEntry } = require('./cudyrMonthPayloadCodec');
const { monthBounds, getAllDocs } = require('./cudyrProjectionSources');

/**
 * @param {string} message
 * @param {import('firebase-functions/v2/https').FunctionsErrorCode} [code]
 * @returns {never}
 */
const fail = (message, code = 'invalid-argument') => {
  throw new HttpsError(code, message);
};

/**
 * Lightweight index-only plan used by daily sync and "Actualizar CUDYR" to skip conforme days.
 * @param {any} hospital
 * @param {any} data
 * @param {Date | (() => Date)} [now]
 */
const readRecoveryPlan = async (hospital, data, now) => {
  const effectiveNow = typeof now === 'function' ? now() : now instanceof Date ? now : new Date();
  if (!data || data.hospitalId !== undefined) fail('Invalid recovery plan request.');
  let requestedDates = [];
  if (data.month !== undefined) {
    const month = monthValue(data.month);
    const today = hospitalDateTimeParts(effectiveNow).date;
    requestedDates = monthBounds(month).dates.filter(d => d <= today);
  } else if (Array.isArray(data.dates) && data.dates.length > 0 && data.dates.length <= 32) {
    requestedDates = [...new Set(data.dates)].sort();
    for (const date of requestedDates) {
      if (!isCalendarDay(date)) fail('Invalid date in recovery plan.');
    }
  } else {
    fail('Provide month or dates for recovery plan.');
  }

  const months = [...new Set(requestedDates.map(d => d.slice(0, 7)))].sort();
  const refs = [
    ...months.map(m => monthRef(hospital, m)),
    ...months.map(m => hospital.collection('cudyrOfficialReports').doc(m)),
  ];
  const snaps = await getAllDocs(hospital, refs);
  const v3ByMonth = new Map();
  const v2ValidMonths = new Set();

  for (let i = 0; i < months.length; i += 1) {
    const m = months[i];
    if (!m) continue;
    const v3Snap = snaps[i];
    const v2Snap = snaps[months.length + i];
    if (v3Snap?.exists && isV3MonthIndex(v3Snap.data(), m)) {
      v3ByMonth.set(m, v3Snap.data());
    }
    if (v2Snap?.exists && v2Snap.data()?.policyVersion === 2) {
      const official = await readOfficialReport(hospital, { month: m });
      // R8-11: Verify SHA-256 digest of compressed Policy v2 payload before trusting it as conforme!
      if (official.state === 'ready' && verifyAndUnpackOfficialReport(official)) {
        v2ValidMonths.add(m);
      }
    }
  }

  const days = {};
  const monthRevisions = {};
  for (const m of months) {
    monthRevisions[m] = v3ByMonth.get(m)?.revision ?? 0;
  }

  for (const date of requestedDates) {
    const m = date.slice(0, 7);
    if (v2ValidMonths.has(m)) {
      days[date] = {
        date,
        state: 'conforme',
        needsEloisa: false,
        dirty: false,
        revision: 0,
      };
      continue;
    }
    const index = v3ByMonth.get(m);
    const entry = index?.days?.[date];
    if (!entry) {
      days[date] = {
        date,
        state: 'unmaterialized',
        needsEloisa: false,
        dirty: false,
        revision: 0,
      };
      continue;
    }
    // R17-06 & R26-06: Corrupted day summary counters/digest MUST NOT be trusted as `conforme, dirty: false`!
    if (!isValidIndicatorDayEntry(entry, m, date)) {
      days[date] = {
        date,
        state: 'unmaterialized',
        needsEloisa: false,
        dirty: true,
        revision: 0,
      };
      continue;
    }
    const maturedFutureCapture =
      entry.state !== 'conforme' &&
      typeof entry.reevaluateAfterMs === 'number' &&
      (!Number.isFinite(entry.reevaluateAfterMs) ||
        effectiveNow.getTime() >= entry.reevaluateAfterMs);
    days[date] = {
      date,
      state: entry.state,
      ...(entry.reason ? { reason: entry.reason } : {}),
      needsEloisa: Boolean(entry.needsEloisa),
      dirty: Boolean(entry.dirty || maturedFutureCapture),
      revision: entry.revision,
    };
  }

  return {
    generatedAt: effectiveNow.toISOString(),
    monthRevisions,
    days,
  };
};

module.exports = {
  readRecoveryPlan,
};
