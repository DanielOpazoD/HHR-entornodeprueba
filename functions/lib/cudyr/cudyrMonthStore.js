const { addCalendarDays, hospitalDateTimeParts } = require('../hospitalCalendarDay');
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
  parseMonthProjectionRequest,
  publicDaysMap,
  overlayDayCoverage,
  partitionDatasetIssues,
  unpackDayRevision,
  verifyDayRevisionIntegrity,
  buildDetailEvidence,
} = require('./cudyrMonthPayloadCodec');
const {
  loadFrozenDaysForMaterialization,
  promoteMovementAffectedMutableDays,
  prepareCandidateDayPayloads,
} = require('./cudyrMonthMaterializationPass');
const { reconcileConformeDependsInIndex } = require('./cudyrMonthConformeReconcile');
const {
  selectTargetDatesForMonth,
  detectConsecutiveDayAttributionConflicts,
  computeMaterializationNeighbors,
  buildPublishedProjectionResponse,
} = require('./cudyrMonthTargetPlanner');
const { commitMaterializedMonthTransaction } = require('./cudyrMonthPublishTx');

const { acquireColdMaterializationSlot } = require('./cudyrDayEvidenceCache');

const MAX_PUBLISH_ATTEMPTS = 3;

/** Lazily require the shared projection engine so non-CUDYR and cache-hit calls stay fast. */
let cachedEngine = null;
const getEngine = () => (cachedEngine ||= require('../generated/cudyrProjectionEngine.cjs'));

/**
 * Fast path when 0 days require materialization: returns `unchanged` or `ready` directly from
 * verified immutable day revisions, or mutates `targetSet` / `missingRevisionDates` and returns
 * `null` so the caller falls through to re-materialization for any damaged mutable day.
 */
const readFastPathMonthProjection = async ({
  hospital,
  month,
  detail,
  knownDays,
  knownRevision,
  windowDates,
  index,
  generatedAt,
  targetSet,
  missingRevisionDates,
  engine,
}) => {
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

  if (targetSet.size > 0) return null;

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
        stripApprovals || !controlOfficialValid || knownDays[date] !== index.days[date].revision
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
};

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
  const { month, detail, knownDays, knownRevision } = parseMonthProjectionRequest(data);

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
      const fastPathResponse = await readFastPathMonthProjection({
        hospital,
        month,
        detail,
        knownDays,
        knownRevision,
        windowDates,
        index,
        generatedAt,
        targetSet,
        missingRevisionDates,
        engine,
      });
      if (fastPathResponse) return fastPathResponse;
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

      const txOutcome = await commitMaterializedMonthTransaction({
        hospital,
        month,
        bounds,
        prevMonth,
        nextMonth,
        windowDates,
        finalTargetDates,
        neighborDates,
        liveNeighborDates,
        mutableAnchorDates,
        conformeStamps,
        index,
        baseIndexRevision,
        baseGuardToken,
        baseDischargePubOp,
        basePrevOfficialStamp,
        basePrevMonthStamp,
        baseNextOfficialStamp,
        baseNextMonthStamp,
        preparedByDate,
        frozenRevisionsByDate,
        usedBoundaryRevisions,
        missingRevisionDates,
        reconcileConformeDates,
        missingDigestConformeDates,
        sources,
        monthIssues,
        generatedAt,
        engine,
      });

      if (txOutcome.conflict) continue;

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
