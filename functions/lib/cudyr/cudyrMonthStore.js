const { addCalendarDays, hospitalDateTimeParts } = require('../hospitalCalendarDay');
const { monthValue } = require('./cudyrSupplementContract');
const { readOfficialReport, verifyAndUnpackOfficialReport } = require('./cudyrOfficialReportStore');
const {
  POLICY_V3,
  monthRef,
  monthGuardRef,
  dischargePublicationRef,
  isV3MonthIndex,
} = require('./cudyrMonthInvalidation');
const { verifyIndexOfficialAudit, MISMATCHED_EVIDENCE_ISSUE } = require('./cudyrEvidenceIntegrity');
const {
  monthBounds,
  getAllDocs,
  snapshotUpdateStamp,
  loadMonthProjectionSources,
  loadNextMonthBoundaryClaims,
} = require('./cudyrProjectionSources');
const {
  fail,
  dayRevisionRef,
  daySummaryDigest,
  assertBaseIndexDaysIntact,
  assertValidMonthIndexDays,
  isAlreadyExistsError,
  publicDaysMap,
  overlayDayCoverage,
  partitionDatasetIssues,
  unpackDayRevision,
  unionEpisodeKeys,
  parseKnownDays,
  verifyDayRevisionIntegrity,
  buildDetailEvidence,
} = require('./cudyrMonthPayloadCodec');
const {
  loadFrozenDaysForMaterialization,
  promoteMovementAffectedMutableDays,
  prepareCandidateDayPayloads,
  buildMaterializedDayCommit,
} = require('./cudyrMonthMaterializationPass');
const {
  applyConformeDependsReconcile,
  reconcileConformeDependsInIndex,
  verifyTxDayRevisions,
} = require('./cudyrMonthConformeReconcile');
const {
  selectTargetDatesForMonth,
  detectConsecutiveDayAttributionConflicts,
  computeMaterializationNeighbors,
  buildPublishedProjectionResponse,
  isUnchangedDayEntry,
} = require('./cudyrMonthTargetPlanner');

const { acquireColdMaterializationSlot } = require('./cudyrDayEvidenceCache');

const MAX_PUBLISH_ATTEMPTS = 3;

/** Lazily require the shared projection engine so non-CUDYR and cache-hit calls stay fast. */
let cachedEngine = null;
const getEngine = () => (cachedEngine ||= require('../generated/cudyrProjectionEngine.cjs'));

/**
 * Reads (and lazily materializes mutable/missing/dirty days of) a month under Policy v3.
 * Preserves valid legacy Policy v2 official reports verbatim when present.
 * Guards concurrent materializations against stale overwrites, neighbor changes, and content skew.
 *
 * @param {any} hospital
 * @param {any} data
 * @param {Date | (() => Date)} [now]
 */
const readMonthProjection = async (hospital, data, now) => {
  if (!data || data.hospitalId !== undefined) fail('Invalid month projection request.');
  const month = monthValue(data.month);
  const detail =
    data.detail === 'full'
      ? 'full'
      : data.detail === undefined || data.detail === 'control'
        ? 'control'
        : fail('Invalid detail mode.');
  const knownDays = parseKnownDays(data.knownDays);
  const knownRevision =
    data.knownRevision === undefined
      ? undefined
      : Number.isSafeInteger(data.knownRevision) && data.knownRevision >= 0
        ? data.knownRevision
        : fail('Invalid knownRevision.');

  const bounds = monthBounds(month);
  const prevMonth = addCalendarDays(bounds.from, -1).slice(0, 7);
  const nextMonthDay = addCalendarDays(bounds.to, 1);
  const nextMonth = nextMonthDay.slice(0, 7);
  let waitedForCold = false;

  for (let attempt = 0; attempt < MAX_PUBLISH_ATTEMPTS; attempt += 1) {
    // P2-A: Fresh clock on each retry attempt (injectable clock function for deterministic tests).
    const attemptNow = typeof now === 'function' ? now() : now instanceof Date ? now : new Date();
    const today = hospitalDateTimeParts(attemptNow).date;
    const generatedAt = attemptNow.toISOString();
    const windowDates = bounds.dates.filter(date => date <= today);

    // Single metadata probe: v2 artifact + v3 index + source guards + prev/next month boundary docs.
    const [
      officialSnap,
      indexSnap,
      guardSnap,
      dischargePubSnap,
      prevOfficialSnap,
      prevMonthIdxSnap,
      nextOfficialSnap,
      nextMonthIdxSnap,
    ] = await getAllDocs(hospital, [
      hospital.collection('cudyrOfficialReports').doc(month),
      monthRef(hospital, month),
      monthGuardRef(hospital, month),
      dischargePublicationRef(hospital),
      hospital.collection('cudyrOfficialReports').doc(prevMonth),
      monthRef(hospital, prevMonth),
      hospital.collection('cudyrOfficialReports').doc(nextMonth),
      monthRef(hospital, nextMonth),
    ]);

    if (officialSnap?.exists && officialSnap.data()?.policyVersion === 2) {
      const official = await readOfficialReport(hospital, {
        month,
        ...(typeof data.knownOfficialVersion === 'string'
          ? { knownVersion: data.knownOfficialVersion }
          : {}),
      });
      if (official.state !== 'missing') {
        return {
          policyVersion: 2,
          official,
        };
      }
    }

    if (!windowDates.length) {
      return {
        policyVersion: POLICY_V3,
        state: 'ready',
        month,
        revision: 0,
        reviewRevision: 0,
        generatedAt,
        days: {},
        changedDays: [],
        removedDates: [],
        monthIssues: [],
        readIncomplete: false,
      };
    }

    if (
      indexSnap?.exists &&
      indexSnap.data()?.policyVersion === POLICY_V3 &&
      !isV3MonthIndex(indexSnap.data(), month)
    ) {
      fail('Índice mensual CUDYR corrupto o con mes inconsistente.', 'data-loss');
    }
    const index =
      indexSnap?.exists && isV3MonthIndex(indexSnap.data(), month) ? indexSnap.data() : null;
    const baseIndexRevision = index ? index.revision : null;
    const baseGuardToken = guardSnap?.exists ? guardSnap.data()?.token || '' : '';
    const baseDischargePubOp = dischargePubSnap?.exists
      ? dischargePubSnap.data()?.operation || ''
      : '';
    const basePrevOfficialStamp = snapshotUpdateStamp(prevOfficialSnap);
    const basePrevMonthStamp = snapshotUpdateStamp(prevMonthIdxSnap);
    const baseNextOfficialStamp = snapshotUpdateStamp(nextOfficialSnap);
    const baseNextMonthStamp = snapshotUpdateStamp(nextMonthIdxSnap);
    const engine = getEngine();

    const {
      targetSet,
      reconcileConformeDates,
      missingDigestConformeDates,
      editedFrozenDates,
      conformeStamps,
    } = await selectTargetDatesForMonth({
      hospital,
      month,
      today,
      attemptNow,
      windowDates,
      index,
      engine,
    });
    const missingRevisionDates = new Set();

    // R5-06 & R13-12: Index-only reconciliation for drifted `dependsOnRevisions` or missing
    // `contentDigest` on clean `conforme` days (verified against immutable revisions inside tx).
    if (
      targetSet.size === 0 &&
      (reconcileConformeDates.size > 0 || missingDigestConformeDates.size > 0) &&
      index
    ) {
      await reconcileConformeDependsInIndex({
        hospital,
        month,
        reconcileConformeDates,
        missingDigestConformeDates,
        baseIndexRevision,
        baseIndexDays: index.days,
        baseGuardToken,
        baseDischargePubOp,
        generatedAt,
        engine,
      });
      continue;
    }

    // Fast path: 0 days to materialize!
    if (targetSet.size === 0 && index) {
      // R12-07: Verify official approval audit doc on `control` / `unchanged` paths too!
      const controlOfficialValid =
        detail === 'full' || !index.official
          ? true
          : await verifyIndexOfficialAudit(hospital, month, index);
      const allWindowDaysKnown = windowDates.every(
        date => knownDays[date] === index.days[date]?.revision
      );
      if (
        knownRevision === index.revision &&
        detail === 'control' &&
        allWindowDaysKnown &&
        controlOfficialValid
      ) {
        return {
          policyVersion: POLICY_V3,
          state: 'unchanged',
          month,
          revision: index.revision,
          reviewRevision: index.reviewRevision ?? 0,
          generatedAt,
          days: publicDaysMap(index.days, false, windowDates),
          changedDays: [],
          removedDates: [],
          monthIssues: index.monthIssues || [],
          ...(index.official?.version && index.official?.approvalId
            ? { official: index.official }
            : {}),
          readIncomplete: false,
        };
      }

      const datesToFetch =
        detail === 'full' || !controlOfficialValid
          ? windowDates
          : windowDates.filter(date => knownDays[date] !== index.days[date]?.revision);

      const refs = datesToFetch.map(date =>
        dayRevisionRef(hospital, month, date, index.days[date].revision)
      );
      const revSnaps = await getAllDocs(hospital, refs);
      const loadedByDate = new Map();
      for (let i = 0; i < datesToFetch.length; i += 1) {
        const date = datesToFetch[i];
        if (!date) continue;
        const entry = index.days[date];
        const unpacked = unpackDayRevision(revSnaps[i]);
        const valid = await verifyDayRevisionIntegrity(
          unpacked,
          entry.revision,
          entry.fingerprint,
          engine,
          date,
          entry
        );
        if (valid) {
          loadedByDate.set(date, unpacked);
        } else if (entry.state === 'conforme' && !entry.dirty) {
          fail(`Falta o no coincide el documento inmutable del día conforme ${date}.`, 'data-loss');
        } else {
          targetSet.add(date);
          missingRevisionDates.add(date);
        }
      }

      if (targetSet.size === 0) {
        const orderedPayloads = datesToFetch.map(date => loadedByDate.get(date).payload);
        const {
          fullEvidence,
          monthIssues: detailMonthIssues,
          readIncomplete: detailIncomplete,
          officialValid: detailOfficialValid,
        } = await buildDetailEvidence(
          hospital,
          month,
          detail,
          orderedPayloads,
          index.monthIssues || [],
          index.official || null,
          index.days,
          engine.cudyrReportTotals
        );
        const officialValid = detail === 'full' ? detailOfficialValid : controlOfficialValid;
        // R15-05: Strip official & per-day approval markers whenever audit OR evidence integrity fails!
        const stripApprovals = Boolean(detailIncomplete || (index.official && !officialValid));
        const readIncomplete = detailIncomplete || stripApprovals;
        const monthIssues =
          index.official && !officialValid
            ? [...new Set([...detailMonthIssues, MISMATCHED_EVIDENCE_ISSUE])]
            : detailMonthIssues;
        const changedDays = datesToFetch
          .filter(
            date =>
              stripApprovals ||
              !controlOfficialValid ||
              knownDays[date] !== index.days[date].revision
          )
          .map(date => {
            const item = loadedByDate.get(date);
            const entry = index.days[date];
            return {
              date,
              revision: entry.revision,
              fingerprint: entry.fingerprint,
              rows: item.payload.rows,
              coverage: overlayDayCoverage(item.payload.coverage, entry, stripApprovals),
              archive: item.payload.archive,
              exclusions: item.payload.exclusions || [],
              issues: item.payload.issues || [],
            };
          });
        return {
          policyVersion: POLICY_V3,
          state: 'ready',
          month,
          revision: index.revision,
          reviewRevision: index.reviewRevision ?? 0,
          generatedAt,
          days: publicDaysMap(index.days, stripApprovals, windowDates),
          changedDays,
          removedDates: [],
          monthIssues,
          ...(index.official?.version && index.official?.approvalId && !stripApprovals
            ? { official: index.official }
            : {}),
          ...(fullEvidence ? { evidence: fullEvidence } : {}),
          readIncomplete,
        };
      }
    }

    // Materialization path for missing, dirty, newly closed, or changed mutable dates.
    const coldKey =
      !index && now === undefined ? `${String(hospital?.path || 'default')}:${month}` : null;
    const coldSlot = await acquireColdMaterializationSlot(coldKey, waitedForCold);
    if (coldSlot.waited) {
      waitedForCold = true;
      attempt -= 1;
      continue;
    }

    try {
      const finalTargetDates = [...targetSet].sort();
      const finalFrozenDates = windowDates.filter(date => !targetSet.has(date));
      const { frozenRevisionsByDate, frozenDays } = await loadFrozenDaysForMaterialization({
        hospital,
        month,
        index,
        finalFrozenDates,
        finalTargetDates,
        missingRevisionDates,
        engine,
      });

      const windowFrom = bounds.from;
      const windowTo = windowDates[windowDates.length - 1] || bounds.to;
      const { neighborDates, liveNeighborDates, mutableAnchorDates } =
        computeMaterializationNeighbors({
          finalTargetDates,
          frozenDays,
          index,
          today,
          monthTo: bounds.to,
          editedFrozenDates,
        });

      const sources = await loadMonthProjectionSources({
        hospital,
        month,
        from: windowFrom,
        to: windowTo,
        targetDates: finalTargetDates,
        liveNeighborDates,
        extraStampDates: mutableAnchorDates,
        frozenDays,
        legacyCensusDates: index?.legacyCensusDates,
        probeLegacyCensus: !index,
        normalizeFirestoreDailyRecordDoc: engine.normalizeFirestoreDailyRecordDoc,
        collectCudyrDailyFacts: engine.collectCudyrDailyFacts,
        isOfficialTimedDailyCudyrScore: engine.isOfficialTimedDailyCudyrScore,
        cudyrApplicationSourceDate: engine.cudyrApplicationSourceDate,
      });

      await promoteMovementAffectedMutableDays({
        hospital,
        today,
        monthTo: bounds.to,
        index,
        sources,
        finalTargetDates,
        neighborDates,
        liveNeighborDates,
        frozenDays,
        frozenRevisionsByDate,
        engine,
      });
      // R9-01: Carry every frozen conforme day's polled stamp so `runTransaction` detects mid-prepare edits!
      for (const [fd, stamp] of conformeStamps) {
        if (!sources.updateStamps.has(fd)) sources.updateStamps.set(fd, stamp);
      }
      // R9-05 & R13-06: Prevent stealing an XLS cell already claimed by a frozen/official
      // `nextMonthDay`, AND track used cross-month v3 boundary revisions for atomic tx verification!
      const usedBoundaryRevisions = [];
      if (finalTargetDates.includes(bounds.to)) {
        const nextClaims = await loadNextMonthBoundaryClaims({
          hospital,
          nextDay: nextMonthDay,
          nextOfficialSnap,
          nextMonthIdxSnap,
          engine,
          readOfficialReport,
          verifyAndUnpackOfficialReport,
          isV3MonthIndex,
          dayRevisionRef,
          unpackDayRevision,
          verifyDayRevisionIntegrity,
          fail,
          usedBoundaryRevisions,
        });
        if (nextClaims.length > 0) sources.nextDayObservations.push(...nextClaims);
      }

      const targetCoverage = finalTargetDates.map(
        date =>
          sources.coverageByDate.get(date) || {
            date,
            state: 'sin_censo',
            lastSyncedAt: '',
            runId: '',
            recordVersion: 'missing',
          }
      );

      const input = {
        from: windowFrom,
        to: windowTo,
        generatedAt,
        sourcePolicy: 'eloisa_only',
        records: sources.records,
        observations: sources.observations,
        captures: sources.captures,
        corrections: sources.corrections,
        dischargeAudit: sources.dischargeAudit,
        exclusions: sources.exclusions,
        coverage: targetCoverage,
        issues: [],
        pending: [],
      };

      const { dataset, neonatalContexts, archiveByDate } = await engine.projectCudyrPeriod({
        input,
        supplements: sources.supplements,
        reviews: sources.reviews,
        censusSources: sources.censusSources,
        nextDayObservations: sources.nextDayObservations,
        nextDayMovements: sources.nextDayMovements,
        liveNeighborMovementDates: new Set(sources.liveNeighborMovementDates),
        frozenDays,
        targetDates: new Set(finalTargetDates),
      });

      // R4-02 Half B, R5-01, R5-02, R5-12 & R6-06: Detect consecutive-day documentary attribution
      // conflicts against already-conforme predecessors (both cross-month v2/v3 and intra-month).
      const conflictPrevRefs = await detectConsecutiveDayAttributionConflicts({
        hospital,
        month,
        boundsFrom: bounds.from,
        index,
        finalTargetDates,
        frozenRevisionsByDate,
        dataset,
        rawObservations: sources.observations,
        rawRecords: sources.records,
        engine,
        usedBoundaryRevisions,
      });
      // R6-15: Recompute archival coverage for any day mutated by attribution conflicts so
      // `archiveState` never stays `complete` alongside `pending / identity_conflict`!
      if (conflictPrevRefs.size > 0) {
        const recomputedArchive = engine.cudyrArchiveCoverage(
          dataset,
          new Date(dataset.generatedAt)
        );
        for (const item of recomputedArchive) {
          if (conflictPrevRefs.has(item.date)) {
            archiveByDate.set(item.date, item);
          }
        }
      }

      const { dayIssuesByDate, monthIssues } = partitionDatasetIssues(dataset.issues, month);
      const preparedByDate = await prepareCandidateDayPayloads({
        finalTargetDates,
        windowDates,
        today,
        nextMonthDay,
        attemptNow,
        dataset,
        neonatalContexts,
        archiveByDate,
        dayIssuesByDate,
        monthIssues,
        sources,
        editedFrozenDates,
        frozenDays,
        index,
        conflictPrevRefs,
        engine,
      });

      // R10-16, R11-19 & R12-17: Verify BOTH reused target revisions AND frozen day revisions
      // atomically inside `runTransaction` so a mid-publish deletion never produces a valid Read 1!
      const reuseCheckDates = finalTargetDates.filter(d => {
        const ex = index?.days?.[d];
        const prep = preparedByDate.get(d);
        return Boolean(
          ex && prep && ex.fingerprint === prep.fingerprint && !missingRevisionDates.has(d)
        );
      });
      const frozenRevCheckDates = [...frozenRevisionsByDate.keys()]
        .filter(d => Boolean(index?.days?.[d]))
        .sort();
      // R13-06: Deduplicate cross-month boundary v3 revisions actually consumed during prepare!
      const uniqueBoundaryRevs = [];
      const seenBoundaryRevKeys = new Set();
      for (const item of usedBoundaryRevisions) {
        const bk = `${item.month}:${item.date}:${item.entry.revision}`;
        if (seenBoundaryRevKeys.has(bk)) continue;
        seenBoundaryRevKeys.add(bk);
        uniqueBoundaryRevs.push(item);
      }

      // P1-A..R10-01, R9-05, R11-19, R12-17 & R13-06: Guard ALL window dates + neighbors + boundary docs + revisions in tx!
      const contextDailyDates = [
        ...new Set([
          ...windowDates,
          ...finalTargetDates,
          ...neighborDates,
          ...liveNeighborDates,
          ...mutableAnchorDates,
          ...conformeStamps.keys(),
        ]),
      ].sort();
      const checkPrevBoundary = finalTargetDates.includes(bounds.from);
      const checkNextBoundary = finalTargetDates.includes(bounds.to);
      const newTargetRev1Dates = finalTargetDates.filter(d => !index?.days?.[d]);
      let txOutcome;
      try {
        txOutcome = await hospital.firestore.runTransaction(async tx => {
          const ref = monthRef(hospital, month);
          const gRef = monthGuardRef(hospital, month);
          const dRef = dischargePublicationRef(hospital);
          const dailyRefs = contextDailyDates.map(d => hospital.collection('dailyRecords').doc(d));
          const reuseRefs = reuseCheckDates.map(d =>
            dayRevisionRef(hospital, month, d, index.days[d].revision)
          );
          const frozenRevRefs = frozenRevCheckDates.map(d =>
            dayRevisionRef(hospital, month, d, index.days[d].revision)
          );
          const boundaryRevRefs = uniqueBoundaryRevs.map(item =>
            dayRevisionRef(hospital, item.month, item.date, item.entry.revision)
          );
          const newRev1Refs = newTargetRev1Dates.map(d => dayRevisionRef(hospital, month, d, 1));
          const prevRefs = checkPrevBoundary
            ? [
                hospital.collection('cudyrOfficialReports').doc(prevMonth),
                monthRef(hospital, prevMonth),
              ]
            : [];
          const nextRefs = checkNextBoundary
            ? [
                hospital.collection('cudyrOfficialReports').doc(nextMonth),
                monthRef(hospital, nextMonth),
              ]
            : [];
          const [liveSnap, liveGuardSnap, liveDischargeSnap, ...restSnaps] = await Promise.all([
            tx.get(ref),
            tx.get(gRef),
            tx.get(dRef),
            ...prevRefs.map(r => tx.get(r)),
            ...nextRefs.map(r => tx.get(r)),
            ...dailyRefs.map(r => tx.get(r)),
            ...reuseRefs.map(r => tx.get(r)),
            ...frozenRevRefs.map(r => tx.get(r)),
            ...boundaryRevRefs.map(r => tx.get(r)),
            ...newRev1Refs.map(r => tx.get(r)),
          ]);
          let cursor = 0;
          const sliceSnaps = count => {
            const out = restSnaps.slice(cursor, cursor + count);
            cursor += count;
            return out;
          };
          const livePrevSnaps = sliceSnaps(prevRefs.length);
          const liveNextSnaps = sliceSnaps(nextRefs.length);
          const liveDailySnaps = sliceSnaps(dailyRefs.length);
          const liveReuseSnaps = sliceSnaps(reuseRefs.length);
          const liveFrozenRevSnaps = sliceSnaps(frozenRevRefs.length);
          const liveBoundaryRevSnaps = sliceSnaps(boundaryRevRefs.length);
          const liveNewRev1Snaps = sliceSnaps(newRev1Refs.length);
          if (
            liveSnap.exists &&
            liveSnap.data()?.policyVersion === POLICY_V3 &&
            !isV3MonthIndex(liveSnap.data(), month)
          ) {
            fail('Índice mensual CUDYR corrupto o con mes inconsistente.', 'data-loss');
          }
          const current =
            liveSnap.exists && isV3MonthIndex(liveSnap.data(), month) ? liveSnap.data() : null;
          // R20-03 & R25-02: Re-validate EVERY persisted key & summaryDigest inside the publish tx!
          if (current) assertValidMonthIndexDays(current, bounds.dates, month);
          const liveIndexRev = current ? current.revision : null;
          const liveGuardToken = liveGuardSnap?.exists ? liveGuardSnap.data()?.token || '' : '';
          const liveDischargeOp = liveDischargeSnap?.exists
            ? liveDischargeSnap.data()?.operation || ''
            : '';

          if (liveIndexRev !== baseIndexRevision) return { conflict: true };
          // R22-03, R22-04, R23-02, R23-04 & R24-01: Check canonical `days` integrity BEFORE any
          // retryable guard/discharge/boundary conflict so a concurrent guard bump can NEVER mask
          // an unversioned index mutation!
          if (index || current) assertBaseIndexDaysIntact(index?.days, current?.days);
          const prevDrifted =
            checkPrevBoundary &&
            (snapshotUpdateStamp(livePrevSnaps[0]) !== basePrevOfficialStamp ||
              snapshotUpdateStamp(livePrevSnaps[1]) !== basePrevMonthStamp);
          const nextDrifted =
            checkNextBoundary &&
            (snapshotUpdateStamp(liveNextSnaps[0]) !== baseNextOfficialStamp ||
              snapshotUpdateStamp(liveNextSnaps[1]) !== baseNextMonthStamp);
          if (
            liveGuardToken !== baseGuardToken ||
            liveDischargeOp !== baseDischargePubOp ||
            prevDrifted ||
            nextDrifted
          ) {
            return { conflict: true };
          }
          for (let i = 0; i < newTargetRev1Dates.length; i += 1) {
            if (liveNewRev1Snaps[i]?.exists) {
              fail(
                `Existe un documento inmutable previo (${newTargetRev1Dates[i]}_r1) ausente del índice mensual CUDYR.`,
                'data-loss'
              );
            }
          }

          const revCheck = await verifyTxDayRevisions({
            current,
            baseIndexDays: index?.days || null,
            reuseCheckDates,
            liveReuseSnaps,
            frozenRevCheckDates,
            liveFrozenRevSnaps,
            uniqueBoundaryRevs,
            liveBoundaryRevSnaps,
            missingRevisionDates,
            missingDigestConformeDates,
            engine,
          });
          if (revCheck.conflict) return { conflict: true };
          const { txMissingRevisionDates, recoveredConformeDigests } = revCheck;

          for (let i = 0; i < contextDailyDates.length; i += 1) {
            const ctxDate = contextDailyDates[i];
            if (!ctxDate) continue;
            const liveStamp = snapshotUpdateStamp(liveDailySnaps[i]);
            // R4-12 & R5-13: Any frozen mutable day (even when also read as D+1 liveNeighbor) supplied
            // frozen rows from `index.days[ctxDate].recordUpdateTime` — if its live record changed at
            // ANY point (before or after readFullDailyRecords), abort and retry!
            const isFrozenMutable =
              !finalTargetDates.includes(ctxDate) &&
              Boolean(index?.days?.[ctxDate] && index.days[ctxDate].state !== 'conforme');
            if (isFrozenMutable) {
              const frozenStamp = index.days[ctxDate].recordUpdateTime;
              if (
                liveStamp !== frozenStamp ||
                (sources.updateStamps.has(ctxDate) &&
                  sources.updateStamps.get(ctxDate) !== frozenStamp)
              ) {
                return { conflict: true };
              }
            } else if (liveStamp !== (sources.updateStamps.get(ctxDate) || 'missing')) {
              return { conflict: true };
            }
          }

          const nextDays = { ...(current?.days || {}) };
          // Pass 1: Precompute final target revisions so `dependsOnRevisions` captures exact
          // revisions of sibling anchors materialized in the same transaction.
          const resolvedRevisions = new Map();
          for (const date of finalTargetDates) {
            const prepared = preparedByDate.get(date);
            const hasPersisted = Boolean(current?.days && Object.hasOwn(current.days, date));
            const existing = hasPersisted ? nextDays[date] : undefined;
            if (
              hasPersisted &&
              (!existing ||
                typeof existing !== 'object' ||
                Array.isArray(existing) ||
                !Number.isInteger(existing.revision) ||
                existing.revision < 1)
            ) {
              fail(`Índice mensual CUDYR con revisión diaria inválida para ${date}.`, 'data-loss');
            }
            const forceWriteMissingDoc = txMissingRevisionDates.has(date);
            const contentChanged =
              !existing || existing.fingerprint !== prepared.fingerprint || forceWriteMissingDoc;
            resolvedRevisions.set(
              date,
              contentChanged ? (existing ? existing.revision + 1 : 1) : existing.revision
            );
          }

          let indexChanged = !current;
          let clearedOfficial = false;
          // R6-01: Buffer all `tx.create` writes until EVERY conflict check (including
          // `applyConformeDependsReconcile`) succeeds so a retry NEVER leaves an orphan revision doc!
          const pendingCreates = [];

          for (const date of finalTargetDates) {
            const prepared = preparedByDate.get(date);
            const existing = nextDays[date];
            const forceWriteMissingDoc = txMissingRevisionDates.has(date);
            const cause = existing?.dirty
              ? { kind: existing.dirty.kind, operationId: existing.dirty.operationId }
              : { kind: existing ? 'refresh' : 'initial_materialize' };
            const dependsOnRevisions = {};
            const dependsOnRecordStamps = {};
            for (const dep of prepared.dependsOnDates) {
              const depRev = resolvedRevisions.get(dep) ?? nextDays[dep]?.revision;
              if (typeof depRev === 'number') dependsOnRevisions[dep] = depRev;
              const depStamp =
                preparedByDate.get(dep)?.recordUpdateTime ??
                nextDays[dep]?.recordUpdateTime ??
                sources.updateStamps.get(dep);
              if (depStamp) dependsOnRecordStamps[dep] = depStamp;
            }

            if (
              !forceWriteMissingDoc &&
              isUnchangedDayEntry(
                month,
                date,
                existing,
                prepared,
                dependsOnRevisions,
                dependsOnRecordStamps
              )
            ) {
              continue;
            }

            const revision = resolvedRevisions.get(date);
            const committed = buildMaterializedDayCommit({
              hospital,
              month,
              date,
              revision,
              prepared,
              existing,
              forceWriteMissingDoc,
              generatedAt,
              cause,
              dependsOnRevisions,
              dependsOnRecordStamps,
            });
            if (committed.revisionDoc) {
              pendingCreates.push(committed.revisionDoc);
              if (current?.official && committed.fingerprintChanged) {
                clearedOfficial = true;
              }
            }
            nextDays[date] = committed.dayEntry;
            indexChanged = true;
          }

          // R5-06, R13-12 & R25-02: Reconcile `dependsOnRevisions` and recovered digests on clean `conforme` days.
          for (const [d, recovered] of recoveredConformeDigests) {
            if (nextDays[d] && !finalTargetDates.includes(d)) {
              nextDays[d] = {
                ...nextDays[d],
                contentDigest: recovered,
                summaryDigest: daySummaryDigest(month, d, nextDays[d]),
              };
              indexChanged = true;
            }
          }
          const reconcileOutcome = applyConformeDependsReconcile({
            reconcileConformeDates,
            finalTargetDates,
            nextDays,
            resolvedRevisions,
          });
          if (reconcileOutcome.conflict) return { conflict: true };
          if (reconcileOutcome.changed) indexChanged = true;

          const prevMonthIssues = current?.monthIssues || [];
          if (JSON.stringify(prevMonthIssues) !== JSON.stringify(monthIssues)) {
            indexChanged = true;
          }

          if (!indexChanged && current) return { conflict: false, index: current };

          // R6-01: All conflict checks passed — now atomically enqueue day revisions + month index!
          for (const item of pendingCreates) {
            tx.create(item.ref, item.data);
          }

          const mergedLegacyDates =
            sources.legacyCensusDates.length > 0
              ? [
                  ...new Set([...(current?.legacyCensusDates || []), ...sources.legacyCensusDates]),
                ].sort()
              : current?.legacyCensusDates || [];

          const nextIndex = {
            schemaVersion: 1,
            policyVersion: POLICY_V3,
            month,
            revision: (current?.revision || 0) + 1,
            updatedAt: generatedAt,
            reviewRevision: sources.reviews[0]?.revision ?? current?.reviewRevision ?? 0,
            days: nextDays,
            episodeKeys: unionEpisodeKeys(nextDays),
            legacyCensusDates: mergedLegacyDates,
            monthIssues,
            ...(current?.official && !clearedOfficial ? { official: current.official } : {}),
          };
          tx.set(ref, nextIndex);
          return { conflict: false, index: nextIndex };
        });
      } catch (txErr) {
        if (isAlreadyExistsError(txErr)) {
          fail(
            'Conflicto de integridad con un documento inmutable existente en CUDYR.',
            'data-loss'
          );
        }
        throw txErr;
      }

      if (txOutcome.conflict) {
        continue;
      }

      return buildPublishedProjectionResponse({
        hospital,
        month,
        detail,
        knownDays,
        windowDates,
        generatedAt,
        publishedIndex: txOutcome.index,
        frozenRevisionsByDate,
        preparedByDate,
        engine,
      });
    } finally {
      if (coldSlot.release) coldSlot.release();
    }
  }

  return fail(
    'La proyección mensual CUDYR cambió durante su cálculo; vuelva a consultar.',
    'aborted'
  );
};

module.exports = {
  POLICY_V3,
  getEngine,
  readMonthProjection,
};
