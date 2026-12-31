const { HttpsError } = require('firebase-functions/v2/https');
const { addCalendarDays, hospitalDateTimeParts } = require('../hospitalCalendarDay');
const { monthValue, canonicalDigest } = require('./cudyrSupplementContract');
const {
  readOfficialReport,
  verifyAndUnpackOfficialReport,
  resolveOfficialV2StateInTx,
} = require('./cudyrOfficialReportStore');
const {
  POLICY_V3,
  monthRef,
  monthGuardRef,
  bumpMonthGuardInTx,
  isV3MonthIndex,
} = require('./cudyrMonthInvalidation');
const {
  verifyApprovalDayPayloadsAgainstIndex,
  isValidOfficialApprovalAuditDoc,
} = require('./cudyrEvidenceIntegrity');
const {
  monthBounds,
  getAllDocs,
  snapshotUpdateStamp,
  readDailyRecordMetaStamps,
  verifyDayPayloadsEvidenceInTx,
} = require('./cudyrProjectionSources');
const {
  dayRevisionRef,
  daySummaryDigest,
  hasValidContentDigest,
  hasValidDayCounters,
  isValidIndicatorDayEntry,
  assertValidMonthIndexDays,
  unpackDayRevision,
  verifyDayRevisionIntegrity,
} = require('./cudyrMonthPayloadCodec');
const { readMonthProjection, getEngine } = require('./cudyrMonthStore');
const { readRecoveryPlan } = require('./cudyrMonthRecoveryPlan');

const CUDYR_INDICATOR_START = '2026-08';

/**
 * @param {string} message
 * @param {import('firebase-functions/v2/https').FunctionsErrorCode} [code]
 * @returns {never}
 */
const fail = (message, code = 'invalid-argument') => {
  throw new HttpsError(code, message);
};

const emptyMonthSummary = (state, revision = 0) => ({
  state,
  revision: Number.isInteger(revision) && revision >= 0 ? revision : 0,
  eligible: 0,
  categorized: 0,
  through: null,
  quality: 'Provisional',
  pendingDays: 0,
  reviewDays: 0,
});

const summarizeV3IndexForIndicator = (index, expectedMonth, yesterday) => {
  // R15-07, R16-04 & R17-08: Validate month identity, revision, exact date keys, and arithmetic counters!
  const validDates = new Set(monthBounds(expectedMonth).dates);
  const allKeys = Object.keys(index.days || {});
  const monthMatches = index.month === expectedMonth;
  const revValid =
    Number.isInteger(index.revision) && index.revision >= (allKeys.length > 0 ? 1 : 0);
  const keysValid = allKeys.every(date => validDates.has(date));
  const closedDates = allKeys
    .filter(date => validDates.has(date) && date <= yesterday && index.days[date]?.state !== 'open')
    .sort();
  if (!monthMatches || !revValid || !keysValid) return emptyMonthSummary('partial', index.revision);
  if (!closedDates.length) return emptyMonthSummary('ready', index.revision);
  let eligible = 0;
  let categorized = 0;
  let pendingDays = 0;
  let reviewDays = 0;
  let allConforme = true;
  for (const date of closedDates) {
    const day = index.days[date];
    if (!isValidIndicatorDayEntry(day, expectedMonth, date))
      return emptyMonthSummary('partial', index.revision);
    eligible += day.eligible;
    categorized += day.categorized;
    if (day.state !== 'conforme' || day.dirty) {
      allConforme = false;
      pendingDays += 1;
    }
    if (day.review > 0) reviewDays += 1;
  }
  const fullMonthClosed = closedDates.length === monthBounds(expectedMonth).lastDay;
  const quality = index.official && fullMonthClosed && allConforme ? 'Oficial' : 'Provisional';
  return {
    state: 'ready',
    revision: index.revision || 0,
    eligible,
    categorized,
    through: closedDates[closedDates.length - 1],
    quality,
    pendingDays,
    reviewDays,
    ...(quality === 'Oficial' && index.official?.version
      ? { officialVersion: index.official.version }
      : {}),
  };
};

const summarizeV2OfficialForIndicator = (official, month, yesterday) => {
  // R7-07: Verify SHA-256 integrity of the compressed Policy v2 report before reporting 'Oficial'!
  const unpacked = verifyAndUnpackOfficialReport(official);
  if (!unpacked) return null;
  const engine = getEngine();
  const bounds = monthBounds(month);
  const end = bounds.to < yesterday ? bounds.to : yesterday;
  const rows = (unpacked.rows || []).filter(r => r.date >= bounds.from && r.date <= end);
  const totals = engine.cudyrReportTotals(rows);
  return {
    state: 'ready',
    revision: 0,
    eligible: totals.eligible,
    categorized: totals.categorized,
    through: end,
    quality: 'Oficial',
    pendingDays: 0,
    reviewDays: totals.review,
    ...(official.version ? { officialVersion: official.version } : {}),
  };
};

const missingMonthSummary = () => ({
  state: 'missing',
  revision: 0,
  eligible: 0,
  categorized: 0,
  through: null,
  quality: 'Provisional',
  pendingDays: 0,
  reviewDays: 0,
});

/**
 * Single-call monthly + annual indicator summary across up to 12 months of the selected year.
 * @param {any} hospital
 * @param {any} data
 * @param {Date | (() => Date)} [now]
 */
const readIndicatorSummary = async (hospital, data, now) => {
  if (!data || data.hospitalId !== undefined) fail('Invalid indicator summary request.');
  const throughMonth = monthValue(data.throughMonth);
  const resolveNow = () =>
    typeof now === 'function' ? now() : now instanceof Date ? now : new Date();
  const initialNow = resolveNow();
  // Extra P2-A: Forward a live clock (function or undefined) to `readMonthProjection` so retry
  // attempts inside indicator refresh re-read wall time instead of staying pinned to initialNow.
  const projectionClock = typeof now === 'function' ? now : now instanceof Date ? now : undefined;
  const today = hospitalDateTimeParts(initialNow).date;
  const yesterday = addCalendarDays(today, -1);
  const year = throughMonth.slice(0, 4);
  const startMonth =
    year === CUDYR_INDICATOR_START.slice(0, 4) ? CUDYR_INDICATOR_START : `${year}-01`;

  const months = [];
  if (throughMonth >= startMonth) {
    let cursor = startMonth;
    while (cursor <= throughMonth && months.length < 12) {
      months.push(cursor);
      const [y = 2026, m = 1] = cursor.split('-').map(Number);
      cursor = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
    }
  }

  if (!months.length) {
    return { generatedAt: initialNow.toISOString(), months: {} };
  }

  const refs = [
    ...months.map(m => monthRef(hospital, m)),
    ...months.map(m => hospital.collection('cudyrOfficialReports').doc(m)),
  ];
  const snaps = await getAllDocs(hospital, refs);
  const v3Snaps = snaps.slice(0, months.length);
  const v2Snaps = snaps.slice(months.length);

  // P1-I, R4-11, R5-08 & R6-14: Batch-check dailyRecords stamps for mutable days, mutable anchors,
  // frozen episode siblings, AND cross-month `prevDayConflictRef` predecessors (v3 & v2)!
  const mutableCheckDates = new Set();
  const extraPrevV3Months = new Set();
  const extraPrevV2Months = new Set();
  const loadedMonthIndexMap = new Map();
  months.forEach((m, idx) => {
    const snap = v3Snaps[idx];
    if (snap?.exists && isV3MonthIndex(snap.data(), m)) loadedMonthIndexMap.set(m, snap.data());
  });
  for (let i = 0; i < months.length; i += 1) {
    const m = months[i];
    if (!m) continue;
    const bounds = monthBounds(m);
    if (yesterday < bounds.from) continue;
    const index = loadedMonthIndexMap.get(m);
    if (!index) continue;
    const expectedEnd = bounds.to < yesterday ? bounds.to : yesterday;
    let hasMutableInMonth = false;
    const conformeInMonth = [];
    for (const dayDate of bounds.dates) {
      if (dayDate > expectedEnd) break;
      const entry = index.days?.[dayDate];
      if (!entry || entry.dirty) continue;
      for (const dep of entry.dependsOnDates || []) {
        const depEntry = index.days?.[dep];
        if (depEntry && depEntry.state !== 'conforme') {
          mutableCheckDates.add(dep);
        }
      }
      if (entry.state === 'conforme') {
        conformeInMonth.push(dayDate);
        continue;
      }
      hasMutableInMonth = true;
      mutableCheckDates.add(dayDate);
      const nextDate = addCalendarDays(dayDate, 1);
      if (nextDate <= today) mutableCheckDates.add(nextDate);
      for (const sib of Object.keys(entry.episodeSourceStamps || {})) {
        mutableCheckDates.add(sib);
      }
      const prevRef = entry.prevDayConflictRef;
      if (prevRef?.prevMonth && prevRef.prevMonth !== m) {
        if (prevRef.prevPolicyVersion === 2) {
          extraPrevV2Months.add(prevRef.prevMonth);
        } else if (!loadedMonthIndexMap.has(prevRef.prevMonth)) {
          extraPrevV3Months.add(prevRef.prevMonth);
        }
      }
    }
    // R8-02: If any mutable day exists in this month, check frozen conforme days too!
    if (hasMutableInMonth) {
      for (const fd of conformeInMonth) mutableCheckDates.add(fd);
    }
  }
  const extraV3MonthList = [...extraPrevV3Months].sort();
  const extraV2MonthList = [...extraPrevV2Months].sort();
  // R9-14 & R10-10: Verify official v3 approval audit doc exists AND matches `official` metadata!
  const missingApprovalAuditMonths = new Set();
  const approvalAuditChecks = [];
  for (const m of months) {
    const off = loadedMonthIndexMap.get(m)?.official;
    if (!off) continue;
    if (typeof off.approvalId !== 'string' || !off.approvalId || !off.version) {
      missingApprovalAuditMonths.add(m);
    } else {
      approvalAuditChecks.push({ m, official: off });
    }
  }
  const [mutableStamps, extraV3Snaps, extraV2Results, approvalAuditSnaps] = await Promise.all([
    mutableCheckDates.size > 0
      ? readDailyRecordMetaStamps(hospital, [...mutableCheckDates])
      : Promise.resolve(new Map()),
    extraV3MonthList.length
      ? getAllDocs(
          hospital,
          extraV3MonthList.map(pm => monthRef(hospital, pm))
        )
      : Promise.resolve([]),
    extraV2MonthList.length
      ? Promise.all(extraV2MonthList.map(pm => readOfficialReport(hospital, { month: pm })))
      : Promise.resolve([]),
    approvalAuditChecks.length
      ? getAllDocs(
          hospital,
          approvalAuditChecks.map(({ m, official }) =>
            hospital
              .collection('cudyrVerifiedContexts')
              .doc(m)
              .collection('revisions')
              .doc(official.approvalId)
          )
        )
      : Promise.resolve([]),
  ]);
  approvalAuditChecks.forEach(({ m, official }, idx) => {
    const snap = approvalAuditSnaps[idx];
    const indexDays = loadedMonthIndexMap.get(m)?.days || null;
    if (!snap?.exists || !isValidOfficialApprovalAuditDoc(snap.data(), official, m, indexDays)) {
      missingApprovalAuditMonths.add(m);
    }
  });
  extraV3MonthList.forEach((pm, idx) => {
    const snap = extraV3Snaps[idx];
    if (snap?.exists && isV3MonthIndex(snap.data(), pm)) loadedMonthIndexMap.set(pm, snap.data());
  });
  const extraV2Map = new Map();
  extraV2MonthList.forEach((pm, idx) => extraV2Map.set(pm, extraV2Results[idx]));

  const summarizeRefreshedProjection = (refreshed, m, bounds, validDateSet) => {
    if (refreshed.policyVersion === 2 && refreshed.official?.state === 'ready') {
      const summary = summarizeV2OfficialForIndicator(refreshed.official, m, yesterday);
      if (summary) return summary;
    }
    if (refreshed.policyVersion === POLICY_V3 && 'days' in refreshed) {
      const refYesterday = refreshed.generatedAt
        ? addCalendarDays(hospitalDateTimeParts(new Date(refreshed.generatedAt)).date, -1)
        : yesterday;
      const summary = summarizeV3IndexForIndicator(
        {
          month: m,
          revision: refreshed.revision,
          days: refreshed.days,
          official: refreshed.official,
        },
        m,
        refYesterday
      );
      const keys = Object.keys(refreshed.days || {});
      const expEnd = bounds.to < refYesterday ? bounds.to : refYesterday;
      const expDates = bounds.dates.filter(d => d <= expEnd);
      const revValid =
        Number.isInteger(refreshed.revision) && refreshed.revision >= (keys.length > 0 ? 1 : 0);
      const daysValid =
        revValid &&
        keys.every(k => validDateSet.has(k)) &&
        expDates.every(d => Boolean(refreshed.days?.[d])) &&
        Object.entries(refreshed.days || {}).every(([k, d]) => isValidIndicatorDayEntry(d, m, k));
      return refreshed.readIncomplete || !daysValid || summary.state !== 'ready'
        ? { ...summary, state: 'partial' }
        : summary;
    }
    return missingMonthSummary();
  };

  const summaryByMonth = {};
  for (let i = 0; i < months.length; i += 1) {
    const m = months[i];
    if (!m) continue;
    const bounds = monthBounds(m);
    if (yesterday < bounds.from) {
      summaryByMonth[m] = {
        state: 'ready',
        revision: 0,
        eligible: 0,
        categorized: 0,
        through: null,
        quality: 'Provisional',
        pendingDays: 0,
        reviewDays: 0,
      };
      continue;
    }

    const v2Snap = v2Snaps[i];
    if (v2Snap?.exists && v2Snap.data()?.policyVersion === 2) {
      const official = await readOfficialReport(hospital, { month: m });
      if (official.state === 'ready') {
        const summary = summarizeV2OfficialForIndicator(official, m, yesterday);
        if (summary) {
          summaryByMonth[m] = summary;
          continue;
        }
      }
    }

    const v3Snap = v3Snaps[i];
    if (v3Snap?.exists && isV3MonthIndex(v3Snap.data(), m)) {
      const index = v3Snap.data();
      const expectedEnd = bounds.to < yesterday ? bounds.to : yesterday;
      const expectedDates = bounds.dates.filter(d => d <= expectedEnd);
      const validMonthDateSet = new Set(bounds.dates);
      const hasUnexpectedKeys = Object.keys(index.days || {}).some(k => !validMonthDateSet.has(k));
      const engine = getEngine();
      const hasValidIndexRev = Number.isInteger(index.revision) && index.revision >= 1;
      const isComplete =
        hasValidIndexRev &&
        !hasUnexpectedKeys &&
        expectedDates.every(dayDate => {
          const d = index.days?.[dayDate];
          if (!d || d.dirty || !isValidIndicatorDayEntry(d, m, dayDate)) return false;
          if (
            d.state === 'open' &&
            initialNow.getTime() >= engine.cudyrApplicationClosesAt(dayDate)
          ) {
            return false;
          }
          if (
            d.state !== 'conforme' &&
            typeof d.reevaluateAfterMs === 'number' &&
            (!Number.isFinite(d.reevaluateAfterMs) || initialNow.getTime() >= d.reevaluateAfterMs)
          ) {
            return false;
          }
          if (
            (d.dependsOnDates || []).some(dep => {
              const depEntry = index.days?.[dep];
              if (!depEntry || depEntry.dirty) return true;
              if (depEntry.revision !== d.dependsOnRevisions?.[dep]) return true;
              return (
                depEntry.state !== 'conforme' &&
                (mutableStamps.get(dep)?.stamp || 'missing') !== depEntry.recordUpdateTime
              );
            })
          ) {
            return false;
          }
          if (d.state !== 'conforme') {
            const currentStamp = mutableStamps.get(dayDate)?.stamp || 'missing';
            if (currentStamp !== d.recordUpdateTime) return false;
            const nextDate = addCalendarDays(dayDate, 1);
            if (
              nextDate <= today &&
              d.nextDayRecordUpdateTime !== (mutableStamps.get(nextDate)?.stamp || 'missing')
            ) {
              return false;
            }
            // R12-03: Legacy v3 index mutable day without `nextMonthBoundary` stamp must refresh!
            const nextMonthBoundary = addCalendarDays(bounds.to, 1);
            if (!(nextMonthBoundary in (d.episodeSourceStamps || {}))) return false;
            if (
              Object.entries(d.episodeSourceStamps || {}).some(
                ([sib, prevStamp]) => (mutableStamps.get(sib)?.stamp || 'missing') !== prevStamp
              ) ||
              expectedDates.some(fd => {
                const fEntry = index.days?.[fd];
                if (!fEntry || fEntry.state !== 'conforme') return false;
                const liveStamp = mutableStamps.get(fd)?.stamp || 'missing';
                return liveStamp !== (d.episodeSourceStamps?.[fd] ?? fEntry.recordUpdateTime);
              })
            ) {
              return false;
            }
            if (d.prevDayConflictRef) {
              const { prevDate, prevMonth, prevRevision, prevPolicyVersion } = d.prevDayConflictRef;
              if (prevPolicyVersion === 2) {
                const prevV2 = extraV2Map.get(prevMonth);
                if (!prevV2 || prevV2.state !== 'ready' || prevV2.version !== prevRevision) {
                  return false;
                }
              } else {
                const prevIdx = prevMonth === m ? index : loadedMonthIndexMap.get(prevMonth);
                const prevEntry = prevIdx?.days?.[prevDate];
                if (
                  !prevEntry ||
                  prevEntry.dirty ||
                  prevEntry.state !== 'conforme' ||
                  prevEntry.revision !== prevRevision
                ) {
                  return false;
                }
              }
            }
          }
          return true;
        });
      if (!isComplete) {
        if (m === throughMonth) {
          const refreshed = await readMonthProjection(
            hospital,
            { month: m, detail: 'control' },
            projectionClock
          );
          summaryByMonth[m] = summarizeRefreshedProjection(refreshed, m, bounds, validMonthDateSet);
          continue;
        }
        summaryByMonth[m] = missingMonthSummary();
        continue;
      }
      if (missingApprovalAuditMonths.has(m)) {
        summaryByMonth[m] = missingMonthSummary();
        continue;
      }
      summaryByMonth[m] = summarizeV3IndexForIndicator(index, m, yesterday);
      continue;
    }

    if (m === throughMonth) {
      const materialized = await readMonthProjection(
        hospital,
        { month: m, detail: 'control' },
        projectionClock
      );
      summaryByMonth[m] = summarizeRefreshedProjection(
        materialized,
        m,
        bounds,
        new Set(bounds.dates)
      );
      continue;
    }

    summaryByMonth[m] = missingMonthSummary();
  }

  return {
    generatedAt: resolveNow().toISOString(),
    months: summaryByMonth,
  };
};

/**
 * Policy v3 monthly approval: binds official badge to server-verified daily revisions & fingerprints.
 * Enforces:
 * - P1-J & R3-09: No active valid Policy v2 official report (original, following-morning, or restored) can be displaced.
 * - P1-D, P2-D & R3-05: Every persisted daily revision doc MUST exist and match its recomputed payload + context fingerprint.
 * - R3-06: Every referenced audit/evidence document across all 6 collections MUST exist and match row content.
 * - P1-C & R3-03: Every mutable day's dailyRecord, D+1 neighbor, and continuity anchor stamps/revisions MUST still match.
 */
const approveCudyrMonthV3InTx = async ({
  tx,
  hospital,
  input,
  reviewRef,
  auditRef,
  requestHash,
  actor,
  now,
}) => {
  const mRef = monthRef(hospital, input.month);
  const [receipt, priorReview, monthSnap] = await Promise.all([
    tx.get(auditRef),
    tx.get(reviewRef),
    tx.get(mRef),
  ]);

  if (receipt.exists) {
    if (receipt.data().requestHash !== requestHash)
      fail('Operation content changed.', 'already-exists');
    return { persisted: true, revision: receipt.data().review.revision };
  }
  if ((priorReview.exists ? priorReview.data().revision : 0) !== input.expectedRevision)
    fail('La conciliación cambió; recargue antes de aprobar.', 'aborted');
  if (!monthSnap.exists || !isV3MonthIndex(monthSnap.data(), input.month))
    fail('El mes todavía no está materializado para aprobación v3.', 'failed-precondition');
  const index = monthSnap.data();
  // R20-01 & R25-02: Validate EVERY persisted key & summaryDigest BEFORE approving official closure!
  assertValidMonthIndexDays(index, monthBounds(input.month).dates, input.month);
  if (input.expectedMonthRevision !== undefined && index.revision !== input.expectedMonthRevision)
    fail('El índice mensual CUDYR cambió; recargue antes de aprobar.', 'aborted');

  // R3-09: Reuse the exact shared v2 validity check (`originalMatches || followingMorningMatches || restoredMatches`).
  const v2State = await resolveOfficialV2StateInTx(hospital, input.month, tx);
  if (v2State.active) {
    fail(
      'Ya existe un cierre oficial vigente para este mes; recargue antes de aprobar.',
      'failed-precondition'
    );
  }

  if (!actor || typeof actor.uid !== 'string' || !actor.uid.trim()) {
    fail(
      'Identidad del aprobador incompleta; vuelva a iniciar sesión antes de aprobar.',
      'unauthenticated'
    );
  }
  // Validate index metadata & continuity anchor revisions for all days before reading revision docs.
  const mutableCheckDates = new Set();
  const today = hospitalDateTimeParts(new Date(now)).date;
  let hasMutableApprovalDay = false;
  for (const expected of input.days) {
    const entry = index.days[expected.date];
    if (
      !entry ||
      typeof entry !== 'object' ||
      Array.isArray(entry) ||
      entry.dirty ||
      entry.approvable === false ||
      !hasValidContentDigest(entry) ||
      entry.revision !== expected.revision ||
      entry.fingerprint !== expected.fingerprint
    ) {
      fail(
        'El contenido cambió o hay días pendientes respecto del cierre solicitado.',
        'failed-precondition'
      );
    }
    // R19-01: Reject corrupted index approval metadata (`approvable: "yes"`, `needsEloisa: true`,
    // impossible counters, etc.) BEFORE writing an unreadable official closure!
    if (entry.approvable !== true || entry.needsEloisa !== false || !hasValidDayCounters(entry)) {
      fail(
        `Inconsistencia en metadatos del índice mensual para ${expected.date}; no se puede aprobar.`,
        'data-loss'
      );
    }
    for (const dep of entry.dependsOnDates || []) {
      const depEntry = index.days[dep];
      if (!depEntry || entry.dependsOnRevisions?.[dep] !== depEntry.revision) {
        fail(
          `La continuidad del día ${expected.date} depende de ${dep}, cuya revisión cambió; recargue antes de aprobar.`,
          'aborted'
        );
      }
      if (depEntry.state !== 'conforme') {
        mutableCheckDates.add(dep);
      }
    }
    if (entry.state !== 'conforme') {
      const nextMonthBoundary = addCalendarDays(monthBounds(input.month).to, 1);
      // R12-03: Refuse approving a legacy v3 index mutable day missing the `nextMonthBoundary` stamp!
      if (!(nextMonthBoundary in (entry.episodeSourceStamps || {}))) {
        fail(
          `La proyección del día ${expected.date} requiere actualización antes de aprobar.`,
          'aborted'
        );
      }
      hasMutableApprovalDay = true;
      mutableCheckDates.add(expected.date);
      const nextDate = addCalendarDays(expected.date, 1);
      if (nextDate <= today) mutableCheckDates.add(nextDate);
      // R6-05: Also read EVERY frozen/sibling episode source date recorded in `episodeSourceStamps`!
      for (const sibDate of Object.keys(entry.episodeSourceStamps || {})) {
        mutableCheckDates.add(sibDate);
      }
    }
  }
  // R8-02: If any day being approved is non-conforme, check all conforme days in the month too!
  if (hasMutableApprovalDay) {
    for (const [dayDate, dayEntry] of Object.entries(index.days || {})) {
      if (dayEntry?.state === 'conforme') mutableCheckDates.add(dayDate);
    }
  }

  // P1-D + P2-D + P1-C: Read all persisted day revisions & mutable dailyRecords inside the transaction.
  const mutableDatesList = [...mutableCheckDates].sort();
  const revRefs = input.days.map(expected =>
    dayRevisionRef(hospital, input.month, expected.date, expected.revision)
  );
  const mutableDailyRefs = mutableDatesList.map(date =>
    hospital.collection('dailyRecords').doc(date)
  );
  const [revSnaps, mutableDailySnaps] = await Promise.all([
    Promise.all(revRefs.map(ref => tx.get(ref))),
    Promise.all(mutableDailyRefs.map(ref => tx.get(ref))),
  ]);

  const engine = getEngine();
  const unpackedPayloads = [];
  for (let i = 0; i < input.days.length; i += 1) {
    const expected = input.days[i];
    if (!expected) continue;
    const unpacked = unpackDayRevision(revSnaps[i]);
    const valid = await verifyDayRevisionIntegrity(
      unpacked,
      expected.revision,
      expected.fingerprint,
      engine,
      expected.date,
      index.days[expected.date]
    );
    if (!valid || !unpacked) {
      fail(
        `Falta o no coincide la revisión persistida del día ${expected.date}; no se puede aprobar el cierre oficial.`,
        'data-loss'
      );
    }
    const actualContentDigest = await engine.cudyrDayClientContentDigest({
      date: expected.date,
      rows: unpacked.payload.rows || [],
      coverage: unpacked.payload.coverage,
      archive: unpacked.payload.archive,
      exclusions: unpacked.payload.exclusions || [],
      issues: unpacked.payload.issues || [],
    });
    if (actualContentDigest !== index.days[expected.date].contentDigest) {
      fail(
        `No coincide el resumen de contenido del día ${expected.date}; recargue antes de aprobar.`,
        'data-loss'
      );
    }
    unpackedPayloads.push(unpacked.payload);
  }

  // R3-06 & R9-10: Verify every referenced evidence document AND recompute per-day approval
  // eligibility/counts from verified unpacked payloads so corrupt index metadata cannot pass!
  const evidenceCheck = await verifyDayPayloadsEvidenceInTx(tx, hospital, unpackedPayloads);
  if (evidenceCheck.missingCount > 0 || evidenceCheck.mismatchCount > 0) {
    fail(
      'La evidencia de auditoría del mes está incompleta o no coincide con las revisiones persistidas; no se puede aprobar el cierre oficial.',
      'data-loss'
    );
  }
  verifyApprovalDayPayloadsAgainstIndex({
    inputDays: input.days,
    indexDays: index.days,
    monthIssues: index.monthIssues || [],
    unpackedPayloads,
    captures: evidenceCheck.captures,
    now: new Date(now),
    engine,
  });

  const liveMutableStamps = new Map();
  mutableDatesList.forEach((date, idx) => {
    liveMutableStamps.set(date, snapshotUpdateStamp(mutableDailySnaps[idx]));
  });
  for (const expected of input.days) {
    const entry = index.days[expected.date];
    if (!entry) continue;
    for (const dep of entry.dependsOnDates || []) {
      const depEntry = index.days[dep];
      if (depEntry && depEntry.state !== 'conforme') {
        if (liveMutableStamps.get(dep) !== depEntry.recordUpdateTime) {
          fail(
            `El censo ancla ${dep} para la continuidad de ${expected.date} cambió; recargue antes de aprobar.`,
            'aborted'
          );
        }
      }
    }
    if (entry.state === 'conforme') continue;
    if (liveMutableStamps.get(expected.date) !== entry.recordUpdateTime) {
      fail(
        `El censo del día ${expected.date} cambió desde la última proyección; recargue antes de aprobar.`,
        'aborted'
      );
    }
    const nextDate = addCalendarDays(expected.date, 1);
    if (
      nextDate <= today &&
      entry.nextDayRecordUpdateTime !== undefined &&
      liveMutableStamps.get(nextDate) !== entry.nextDayRecordUpdateTime
    ) {
      fail(
        `El censo del día siguiente a ${expected.date} cambió desde la última proyección; recargue antes de aprobar.`,
        'aborted'
      );
    }
    // R6-05 & R8-02: Verify every episode sibling census (and every conforme day in the month) is unchanged!
    for (const [sibDate, expectedStamp] of Object.entries(entry.episodeSourceStamps || {})) {
      if (liveMutableStamps.get(sibDate) !== expectedStamp) {
        fail(
          `El censo relacionado del día ${sibDate} cambió respecto a ${expected.date}; recargue antes de aprobar.`,
          'aborted'
        );
      }
    }
    for (const [fd, fEntry] of Object.entries(index.days || {})) {
      if (fEntry?.state !== 'conforme') continue;
      const expectedStamp = entry.episodeSourceStamps?.[fd] ?? fEntry.recordUpdateTime;
      if (liveMutableStamps.get(fd) !== expectedStamp) {
        fail(
          `El censo del día ${fd} cambió respecto a ${expected.date}; recargue antes de aprobar.`,
          'aborted'
        );
      }
    }
  }

  // All reads & integrity checks succeeded — now perform atomic writes.
  const approvalRevision = input.expectedRevision + 1;
  const nextDays = { ...index.days };
  for (const expected of input.days) {
    const entry = nextDays[expected.date];
    const nextEntry = {
      ...entry,
      approvable: true,
      needsEloisa: false,
      censusAccepted: true,
      archiveState: 'complete',
      state: 'conforme',
      approved: {
        approvedAt: now,
        approvedBy: actor.name,
        approvedByUid: actor.uid,
        reason: input.reason,
        approvalRevision,
        fingerprint: entry.fingerprint,
      },
    };
    delete nextEntry.reason;
    // R26-01: Recompute `summaryDigest` over the final approved state (`state: 'conforme'`,
    // `censusAccepted: true`, `archiveState: 'complete'`) so approved reconstructed days stay valid.
    nextDays[expected.date] = {
      ...nextEntry,
      summaryDigest: daySummaryDigest(input.month, expected.date, nextEntry),
    };
  }

  // R11-08 & R13-11: Record verified per-day totals + approver UID inside the immutable approval
  // audit doc AND bind both inside `officialVersion` so tampering counts, revisions, or UID fails!
  const dayTotals = Object.fromEntries(
    input.days.map(expected => {
      const entry = index.days[expected.date];
      return [
        expected.date,
        {
          eligible: Number(entry.eligible || 0),
          categorized: Number(entry.categorized || 0),
          review: Number(entry.review || 0),
          excluded: Number(entry.excluded || 0),
        },
      ];
    })
  );
  const officialVersion = canonicalDigest({
    policyVersion: POLICY_V3,
    month: input.month,
    days: input.days,
    dayTotals,
    approvedByUid: actor.uid,
  });
  const baseReview = priorReview.exists
    ? priorReview.data()
    : {
        schemaVersion: 1,
        month: input.month,
        entries: [],
        files: [],
        reconstructedDays: [],
        reviewedBy: actor,
        updatedAt: now,
        verification: 'census_approval_only',
      };
  const review = {
    ...baseReview,
    revision: approvalRevision,
    censusApproval: {
      policyVersion: POLICY_V3,
      days: input.days,
      dayTotals,
      reason: input.reason,
      approvedAt: now,
      approvedBy: actor,
    },
  };
  tx.set(reviewRef, review);
  tx.create(auditRef, {
    requestHash,
    action: 'approve_census',
    review,
    recordedAt: now,
  });
  tx.set(mRef, {
    ...index,
    revision: (index.revision || 0) + 1,
    updatedAt: now,
    reviewRevision: approvalRevision,
    days: nextDays,
    official: {
      version: officialVersion,
      savedAt: now,
      approvalRevision,
      approvalId: auditRef.id,
      approvedBy: actor.name,
      approvedByUid: actor.uid,
      reason: input.reason,
    },
  });
  bumpMonthGuardInTx(tx, monthGuardRef(hospital, input.month), {
    month: input.month,
    kind: 'approve-census',
    operationId: input.operationId,
    now,
  });
  return { persisted: true, revision: approvalRevision, officialVersion };
};

module.exports = {
  readIndicatorSummary,
  readRecoveryPlan,
  approveCudyrMonthV3InTx,
};
