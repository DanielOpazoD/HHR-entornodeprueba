const { addCalendarDays } = require('../hospitalCalendarDay');
const { readOfficialReport, verifyAndUnpackOfficialReport } = require('./cudyrOfficialReportStore');
const { monthRef, isV3MonthIndex } = require('./cudyrMonthInvalidation');
const { getAllDocs, monthBounds, readDailyRecordMetaStamps } = require('./cudyrProjectionSources');
const { verifyIndexOfficialAudit, MISMATCHED_EVIDENCE_ISSUE } = require('./cudyrEvidenceIntegrity');
const {
  fail,
  dayRevisionRef,
  hasValidContentDigest,
  hasValidSummaryDigest,
  hasValidDayCounters,
  assertValidMonthIndexDays,
  publicDaysMap,
  overlayDayCoverage,
  unpackDayRevision,
  normalizeDocKey,
  verifyDayRevisionIntegrity,
  verifyPayloadAlignment,
  buildDetailEvidence,
  expandMutableEpisodeTargets,
} = require('./cudyrMonthPayloadCodec');

/**
 * Selects which dates within `windowDates` require (re)materialization, and which clean
 * `conforme` days only need an in-place `dependsOnRevisions` index reconciliation (R5-06)
 * without re-projecting or minting a new revision.
 *
 * @param {{
 *   hospital: any;
 *   month: string;
 *   today: string;
 *   attemptNow: Date;
 *   windowDates: string[];
 *   index: any;
 *   engine: any;
 * }} params
 * @returns {Promise<{
 *   targetSet: Set<string>;
 *   reconcileConformeDates: Set<string>;
 *   missingDigestConformeDates: Set<string>;
 *   editedFrozenDates: Set<string>;
 *   conformeStamps: Map<string, string>;
 * }>}
 */
const selectTargetDatesForMonth = async ({
  hospital,
  month,
  today,
  attemptNow,
  windowDates,
  index,
  engine,
}) => {
  const targetSet = new Set();
  const reconcileConformeDates = new Set();
  const missingDigestConformeDates = new Set();
  const editedFrozenDates = new Set();
  const conformeStamps = new Map();
  const mutableToCheck = [];
  const conformeWindowDates = [];
  const conformeWithDeps = [];

  // R18-06, R19-05, R20-03 & R25-02: Validate EVERY persisted key & summaryDigest BEFORE planning!
  assertValidMonthIndexDays(index, monthBounds(month).dates, month);

  for (const date of windowDates) {
    const entry = index?.days?.[date];
    if (!entry || entry.dirty) {
      targetSet.add(date);
      continue;
    }
    if (entry.state === 'conforme') {
      if (!hasValidDayCounters(entry)) {
        fail(`Índice mensual CUDYR con contadores inconsistentes para ${date}.`, 'data-loss');
      }
      conformeWindowDates.push(date);
      if (!hasValidContentDigest(entry) || !hasValidSummaryDigest(month, date, entry)) {
        missingDigestConformeDates.add(date);
      }
      if (Array.isArray(entry.dependsOnDates) && entry.dependsOnDates.length > 0) {
        conformeWithDeps.push(date);
      }
      continue;
    }
    if (
      !hasValidContentDigest(entry) ||
      !hasValidSummaryDigest(month, date, entry) ||
      !hasValidDayCounters(entry)
    ) {
      targetSet.add(date);
      continue;
    }
    if (entry.state === 'open' && attemptNow.getTime() >= engine.cudyrApplicationClosesAt(date)) {
      targetSet.add(date);
      continue;
    }
    // R16-05: Re-evaluate ONLY the pending day whose future-dated capture has now matured!
    if (
      typeof entry.reevaluateAfterMs === 'number' &&
      (!Number.isFinite(entry.reevaluateAfterMs) || attemptNow.getTime() >= entry.reevaluateAfterMs)
    ) {
      targetSet.add(date);
      continue;
    }
    mutableToCheck.push(date);
  }

  let metaStamps = new Map();
  if (
    mutableToCheck.length > 0 ||
    conformeWithDeps.length > 0 ||
    (targetSet.size > 0 && conformeWindowDates.length > 0)
  ) {
    // P1-B1/B3, R3-03, R5-06, R5-08, R5-12 & R8-02: Batch-check dailyRecords stamps for mutable
    // days, their D+1 neighbors, anchors, AND all frozen conforme days in the month (1 tiny
    // fieldMask batch <= 31 docs) so even an initially-empty conforme day edited later to add a
    // discharge reaches mutable days!
    const stampCheckDates = [
      ...new Set([
        ...mutableToCheck,
        ...mutableToCheck.map(d => addCalendarDays(d, 1)).filter(nd => nd <= today),
        ...mutableToCheck.flatMap(d =>
          (index.days[d]?.dependsOnDates || []).filter(
            dep => index.days[dep] && index.days[dep].state !== 'conforme'
          )
        ),
        ...mutableToCheck.flatMap(d => Object.keys(index.days[d]?.episodeSourceStamps || {})),
        ...conformeWindowDates,
        ...conformeWithDeps.flatMap(d =>
          (index.days[d]?.dependsOnDates || []).filter(
            dep => index.days[dep] && index.days[dep].state !== 'conforme'
          )
        ),
      ]),
    ];
    const crossMonthV3PrevRefs = [
      ...new Set(
        mutableToCheck
          .map(d => index.days[d]?.prevDayConflictRef)
          .filter(
            ref => ref && ref.prevMonth && ref.prevMonth !== month && ref.prevPolicyVersion !== 2
          )
          .map(ref => ref.prevMonth)
      ),
    ];
    const crossMonthV2PrevRefs = [
      ...new Set(
        mutableToCheck
          .map(d => index.days[d]?.prevDayConflictRef)
          .filter(
            ref => ref && ref.prevMonth && ref.prevMonth !== month && ref.prevPolicyVersion === 2
          )
          .map(ref => ref.prevMonth)
      ),
    ];
    const [loadedMetaStamps, prevMonthSnaps, prevV2Results] = await Promise.all([
      stampCheckDates.length
        ? readDailyRecordMetaStamps(hospital, stampCheckDates)
        : Promise.resolve(new Map()),
      crossMonthV3PrevRefs.length
        ? getAllDocs(
            hospital,
            crossMonthV3PrevRefs.map(m => monthRef(hospital, m))
          )
        : Promise.resolve([]),
      crossMonthV2PrevRefs.length
        ? Promise.all(crossMonthV2PrevRefs.map(m => readOfficialReport(hospital, { month: m })))
        : Promise.resolve([]),
    ]);
    metaStamps = loadedMetaStamps;
    const prevMonthIndexMap = new Map();
    crossMonthV3PrevRefs.forEach((m, idx) => {
      const snap = prevMonthSnaps[idx];
      if (snap?.exists && isV3MonthIndex(snap.data(), m)) prevMonthIndexMap.set(m, snap.data());
    });
    const prevV2Map = new Map();
    crossMonthV2PrevRefs.forEach((m, idx) => prevV2Map.set(m, prevV2Results[idx]));

    // R8-02 & R9-01: Record live stamps of EVERY frozen conforme day in the window (for tx TOCTOU guard)
    // and track any conforme day edited since freezing.
    for (const fd of conformeWindowDates) {
      const fEntry = index.days[fd];
      const liveStamp = metaStamps.get(fd)?.stamp || 'missing';
      conformeStamps.set(fd, liveStamp);
      if (fEntry && liveStamp !== fEntry.recordUpdateTime) {
        editedFrozenDates.add(fd);
      }
    }

    const nextMonthBoundary = addCalendarDays(monthBounds(month).to, 1);
    for (const date of mutableToCheck) {
      const entry = index.days[date];
      const currentStamp = metaStamps.get(date)?.stamp || 'missing';
      const nextDate = addCalendarDays(date, 1);
      const nextChanged =
        nextDate <= today &&
        entry.nextDayRecordUpdateTime !== (metaStamps.get(nextDate)?.stamp || 'missing');
      const depChanged = (entry.dependsOnDates || []).some(dep => {
        const depEntry = index.days[dep];
        if (!depEntry) return true;
        if (entry.dependsOnRevisions?.[dep] !== depEntry.revision) return true;
        return (
          depEntry.state !== 'conforme' &&
          (metaStamps.get(dep)?.stamp || 'missing') !== depEntry.recordUpdateTime
        );
      });
      // R12-03: Also force refresh when a legacy v3 index mutable day lacks `nextMonthBoundary` stamp!
      const missingBoundaryStamp = !(nextMonthBoundary in (entry.episodeSourceStamps || {}));
      const epSiblingChanged =
        missingBoundaryStamp ||
        Object.entries(entry.episodeSourceStamps || {}).some(
          ([sibDate, prevStamp]) => (metaStamps.get(sibDate)?.stamp || 'missing') !== prevStamp
        ) ||
        [...editedFrozenDates].some(
          fd =>
            (entry.episodeSourceStamps?.[fd] ?? index.days[fd]?.recordUpdateTime) !==
            (metaStamps.get(fd)?.stamp || 'missing')
        );
      let prevConflictResolved = false;
      if (entry.prevDayConflictRef) {
        const { prevDate, prevMonth, prevRevision, prevPolicyVersion } = entry.prevDayConflictRef;
        if (prevPolicyVersion === 2) {
          const official = prevV2Map.get(prevMonth);
          if (!official || official.state !== 'ready' || official.version !== prevRevision) {
            prevConflictResolved = true;
          }
        } else {
          const prevIdx = prevMonth === month ? index : prevMonthIndexMap.get(prevMonth);
          const prevEntry = prevIdx?.days?.[prevDate];
          if (
            !prevEntry ||
            prevEntry.dirty ||
            prevEntry.state !== 'conforme' ||
            prevEntry.revision !== prevRevision
          ) {
            prevConflictResolved = true;
          }
        }
      }
      if (
        currentStamp !== entry.recordUpdateTime ||
        nextChanged ||
        depChanged ||
        epSiblingChanged ||
        prevConflictResolved
      ) {
        targetSet.add(date);
      }
    }
  }

  const conformeDepCensusChanged = (entry, dep) => {
    const depEntry = index?.days?.[dep];
    if (!depEntry) return true;
    const storedStamp = entry.dependsOnRecordStamps?.[dep];
    if (!storedStamp) return false;
    const depLiveStamp =
      depEntry.state === 'conforme'
        ? depEntry.recordUpdateTime
        : metaStamps.get(dep)?.stamp || depEntry.recordUpdateTime || 'missing';
    return depLiveStamp !== storedStamp;
  };

  for (const date of conformeWithDeps) {
    const entry = index.days[date];
    const deps = entry.dependsOnDates || [];
    if (deps.some(dep => conformeDepCensusChanged(entry, dep))) {
      targetSet.add(date);
    } else if (deps.some(dep => index.days?.[dep]?.revision !== entry.dependsOnRevisions?.[dep])) {
      reconcileConformeDates.add(date);
    }
  }

  // R3-03, R4-06 & R5-06: Propagate recalculation to dependent mutable days, reconcile clean
  // conforme days whose anchor is recalculating without census changes, and expand mutable
  // episode siblings.
  if (targetSet.size > 0 && index) {
    for (const date of windowDates) {
      if (targetSet.has(date)) continue;
      const entry = index.days?.[date];
      if (!entry) continue;
      const deps = entry.dependsOnDates || [];
      if (!deps.some(dep => targetSet.has(dep))) continue;
      if (entry.state === 'conforme' && !entry.dirty) {
        if (deps.some(dep => conformeDepCensusChanged(entry, dep))) {
          targetSet.add(date);
        } else {
          reconcileConformeDates.add(date);
        }
      } else {
        targetSet.add(date);
      }
    }
    expandMutableEpisodeTargets(targetSet, windowDates, index);
  }

  // P1-H: If a prior global month issue existed and any target is recalculating, re-evaluate
  // all remaining non-conforme days so clearing a global issue unblocks every affected day.
  if (targetSet.size > 0 && index?.monthIssues?.length > 0) {
    for (const date of windowDates) {
      const entry = index.days?.[date];
      if (!entry || entry.state !== 'conforme' || entry.dirty) {
        targetSet.add(date);
      }
    }
  }

  return {
    targetSet,
    reconcileConformeDates,
    missingDigestConformeDates,
    editedFrozenDates,
    conformeStamps,
  };
};

/**
 * R5-08, R7-01 & R11-02: Collects `episodeSourceStamps` for a mutable day against frozen days,
 * sibling target dates, AND `nextMonthBoundary` (`monthTo + 1 <= today`) so late-recorded
 * cross-month discharges on `monthTo + 1` always invalidate earlier mutable days in `month`.
 */
const buildEpisodeSourceStamps = ({
  date,
  status,
  epKeys,
  dayCoverage,
  windowDates,
  nextMonthBoundary,
  editedFrozenDates,
  frozenDays,
  finalTargetDates,
  datasetRows,
  index,
  updateStamps,
  episodeKeysForRows,
}) => {
  const episodeSourceStamps = {};
  if (status.state === 'conforme') return episodeSourceStamps;
  if (nextMonthBoundary) {
    episodeSourceStamps[nextMonthBoundary] = updateStamps.get(nextMonthBoundary) || 'missing';
  }
  const epKeySet = new Set(epKeys);
  if (epKeys.length > 0) {
    for (const frozen of frozenDays) {
      const fEntry = index?.days?.[frozen.date];
      if (fEntry && (fEntry.episodeKeys || []).some(k => epKeySet.has(k))) {
        const stamp = updateStamps.get(frozen.date) || fEntry.recordUpdateTime;
        if (stamp) episodeSourceStamps[frozen.date] = stamp;
      }
    }
    for (const siblingDate of finalTargetDates) {
      if (siblingDate === date) continue;
      const sibRows = datasetRows.filter(r => r.date === siblingDate);
      if (episodeKeysForRows(sibRows).some(k => epKeySet.has(k))) {
        const stamp = updateStamps.get(siblingDate);
        if (stamp) episodeSourceStamps[siblingDate] = stamp;
      }
    }
  }
  for (const fd of editedFrozenDates || []) {
    const stamp = updateStamps.get(fd);
    if (stamp) episodeSourceStamps[fd] = stamp;
  }
  if (dayCoverage?.state === 'sin_censo' || Boolean(dayCoverage?.documentaryReconstruction)) {
    const minFlank = addCalendarDays(date, -7);
    const maxFlank = addCalendarDays(date, 7);
    for (const cand of windowDates || []) {
      if (cand === date || cand < minFlank || cand > maxFlank) continue;
      if (episodeSourceStamps[cand]) continue;
      const stamp = updateStamps.get(cand) || index?.days?.[cand]?.recordUpdateTime;
      if (stamp && stamp !== 'missing') episodeSourceStamps[cand] = stamp;
    }
  }
  return episodeSourceStamps;
};

/**
 * R4-02 Half B, R5-01, R5-02, R5-12 & R6-06: Detects consecutive-day documentary attribution
 * conflicts against already-`conforme` predecessors — BOTH cross-month (Policy v2 official reports
 * AND Policy v3 indices, failing closed with `data-loss` if a v3 `conforme` revision is missing or
 * corrupted!) AND intra-month (mutable day `D` vs frozen `conforme` `D-1`).
 * @param {{
 *   hospital: any;
 *   month: string;
 *   boundsFrom: string;
 *   index: any;
 *   finalTargetDates: string[];
 *   frozenRevisionsByDate: Map<string, any>;
 *   dataset: any;
 *   rawObservations: any[];
 *   rawRecords: any[];
 *   engine: any;
 *   usedBoundaryRevisions?: any[] | null;
 * }} params
 */
const detectConsecutiveDayAttributionConflicts = async ({
  hospital,
  month,
  boundsFrom,
  index,
  finalTargetDates,
  frozenRevisionsByDate,
  dataset,
  rawObservations,
  rawRecords,
  engine,
  usedBoundaryRevisions = null,
}) => {
  const conflictPrevRefs = new Map();
  const deletedEventKeys = new Set();
  for (const obs of rawObservations || []) {
    if (obs?.evaluation?.isDeleted && obs.evaluation.clinicalEpisodeId && obs.eventKey) {
      deletedEventKeys.add(`${obs.censusDate}:${obs.evaluation.clinicalEpisodeId}:${obs.eventKey}`);
    }
  }
  const timedEveningByDate = new Map();
  for (const obs of rawObservations || []) {
    if (!obs?.evaluation || obs.evaluation.isDeleted || !obs.evaluation.category) continue;
    const ep = obs.evaluation.clinicalEpisodeId || '';
    if (ep && obs.eventKey && deletedEventKeys.has(`${obs.censusDate}:${ep}:${obs.eventKey}`)) {
      continue;
    }
    const appDate = engine.cudyrApplicationSourceDate?.(obs.evaluation.recordedAt);
    if (!appDate || appDate !== obs.censusDate) continue;
    let set = timedEveningByDate.get(obs.censusDate);
    if (!set) {
      set = { episodes: new Set(), docs: new Set() };
      timedEveningByDate.set(obs.censusDate, set);
    }
    if (ep) set.episodes.add(ep);
    for (const ctx of obs.captureContexts || []) {
      const dk = normalizeDocKey(ctx?.rut);
      if (dk) set.docs.add(dk);
    }
  }
  // R7-05 & R8-04: Inspect timed evening evaluations in BOTH `dataset.rows` AND raw `rawRecords`
  // (`evaluationScores.cudyr` BEFORE XLS replacement could clear `row.evaluation.recordedAt`)!
  const registerTimedEvening = (date, epId, rut) => {
    let set = timedEveningByDate.get(date);
    if (!set) {
      set = { episodes: new Set(), docs: new Set() };
      timedEveningByDate.set(date, set);
    }
    if (epId) set.episodes.add(epId);
    const dk = normalizeDocKey(rut);
    if (dk) set.docs.add(dk);
  };
  for (const row of dataset.rows || []) {
    if (!row?.evaluation?.recordedAt || !row.evaluation.category) continue;
    const appDate = engine.cudyrApplicationSourceDate?.(row.evaluation.recordedAt);
    if (appDate && appDate === row.date)
      registerTimedEvening(row.date, row.clinicalEpisodeId, row.rut);
  }
  for (const rec of rawRecords || []) {
    for (const fact of engine.collectCudyrDailyFacts(rec)) {
      if (engine.isOfficialTimedDailyCudyrScore?.(fact.patient, rec.date)) {
        registerTimedEvening(rec.date, fact.patient.clinicalEpisodeId, fact.patient.rut);
      }
    }
  }

  let prevMonthCache;
  const loadPrevMonthLastDay = async prevDate => {
    if (prevMonthCache !== undefined) return prevMonthCache;
    const prevMonth = prevDate.slice(0, 7);
    const [prevOfficialSnap, prevIdxSnap] = await getAllDocs(hospital, [
      hospital.collection('cudyrOfficialReports').doc(prevMonth),
      monthRef(hospital, prevMonth),
    ]);
    // R6-06 & R7-07: Check valid legacy Policy v2 official report BEFORE Policy v3, verifying its
    // SHA-256 integrity digest before trusting its decompressed rows!
    if (prevOfficialSnap?.exists && prevOfficialSnap.data()?.policyVersion === 2) {
      const official = await readOfficialReport(hospital, { month: prevMonth });
      if (official.state === 'ready') {
        const parsed = verifyAndUnpackOfficialReport(official);
        if (!parsed) {
          fail(
            `No se pudo verificar el cierre oficial previo ${prevMonth} para validar continuidad.`,
            'data-loss'
          );
        }
        const rows = Array.isArray(parsed.rows)
          ? parsed.rows.filter(r => r?.date === prevDate)
          : [];
        prevMonthCache = {
          prevDate,
          prevMonth,
          prevRevision: official.version,
          prevPolicyVersion: 2,
          rows,
        };
        return prevMonthCache;
      }
    }
    if (
      prevIdxSnap?.exists &&
      prevIdxSnap.data()?.policyVersion === 3 &&
      !isV3MonthIndex(prevIdxSnap.data(), prevMonth)
    ) {
      fail(
        `Índice mensual CUDYR previo ${prevMonth} corrupto o con mes inconsistente.`,
        'data-loss'
      );
    }
    if (!prevIdxSnap?.exists || !isV3MonthIndex(prevIdxSnap.data(), prevMonth)) {
      prevMonthCache = null;
      return null;
    }
    const prevEntry = prevIdxSnap.data().days?.[prevDate];
    if (!prevEntry || prevEntry.state !== 'conforme' || prevEntry.dirty) {
      prevMonthCache = null;
      return null;
    }
    const [prevRevSnap] = await getAllDocs(hospital, [
      dayRevisionRef(hospital, prevMonth, prevDate, prevEntry.revision),
    ]);
    const prevUnpacked = unpackDayRevision(prevRevSnap);
    const valid = await verifyDayRevisionIntegrity(
      prevUnpacked,
      prevEntry.revision,
      prevEntry.fingerprint,
      engine,
      prevDate,
      prevEntry
    );
    // R6-06: Fail closed when the predecessor's immutable `conforme` revision is missing or corrupt!
    if (!valid || !prevUnpacked?.payload?.rows) {
      fail(
        `Falta o no coincide la revisión persistida del día conforme previo ${prevDate}; no se puede validar atribución consecutiva.`,
        'data-loss'
      );
    }
    if (Array.isArray(usedBoundaryRevisions)) {
      usedBoundaryRevisions.push({ month: prevMonth, date: prevDate, entry: prevEntry });
    }
    prevMonthCache = {
      prevDate,
      prevMonth,
      prevRevision: prevEntry.revision,
      prevPolicyVersion: 3,
      rows: prevUnpacked.payload.rows,
    };
    return prevMonthCache;
  };

  for (const date of finalTargetDates) {
    const evening = timedEveningByDate.get(date);
    if (!evening) continue;
    const prevDate = addCalendarDays(date, -1);
    let prevSource = null;
    if (date === boundsFrom) {
      prevSource = await loadPrevMonthLastDay(prevDate);
    } else {
      const prevEntry = index?.days?.[prevDate];
      const prevFrozen = frozenRevisionsByDate.get(prevDate);
      if (
        prevEntry &&
        prevEntry.state === 'conforme' &&
        !prevEntry.dirty &&
        prevFrozen?.payload?.rows
      ) {
        prevSource = {
          prevDate,
          prevMonth: month,
          prevRevision: prevEntry.revision,
          prevPolicyVersion: 3,
          rows: prevFrozen.payload.rows,
        };
      }
    }
    if (!prevSource) continue;

    const claimedEpisodes = new Set();
    const claimedDocs = new Set();
    for (const prevRow of prevSource.rows) {
      if (
        prevRow.monthlyEvidence?.sourceDate === date &&
        prevRow.monthlyEvidence.state === 'found' &&
        !prevRow.evaluation?.recordedAt
      ) {
        if (prevRow.clinicalEpisodeId) claimedEpisodes.add(prevRow.clinicalEpisodeId);
        const dk = normalizeDocKey(prevRow.rut);
        if (dk) claimedDocs.add(dk);
      }
    }
    if (!claimedEpisodes.size && !claimedDocs.size) continue;

    let flagged = false;
    for (const row of dataset.rows) {
      if (row.date !== date || !row.evaluation) continue;
      const dk = normalizeDocKey(row.rut);
      const hasEvening =
        (row.clinicalEpisodeId && evening.episodes.has(row.clinicalEpisodeId)) ||
        (dk && evening.docs.has(dk));
      if (!hasEvening) continue;
      const prevClaimed =
        (row.clinicalEpisodeId && claimedEpisodes.has(row.clinicalEpisodeId)) ||
        (dk && claimedDocs.has(dk));
      if (!prevClaimed) continue;
      row.evaluation = null;
      row.cudyrStatus = 'por_revisar';
      if (row.monthlyEvidence) {
        row.monthlyEvidence = { ...row.monthlyEvidence, state: 'conflict' };
      }
      const warning = `Conflicto de atribución entre días consecutivos: ${prevDate} (ya conforme) registró CUDYR documental de ${date} sin hora; requiere revisión.`;
      if (!row.warnings.includes(warning)) row.warnings.push(warning);
      flagged = true;
    }
    if (flagged) {
      conflictPrevRefs.set(date, {
        prevDate: prevSource.prevDate,
        prevMonth: prevSource.prevMonth,
        prevRevision: prevSource.prevRevision,
        ...(prevSource.prevPolicyVersion === 2 ? { prevPolicyVersion: 2 } : {}),
      });
    }
  }

  return conflictPrevRefs;
};

/**
 * Computes D+1 neighbor dates, frozen episode sibling dates, and mutable anchor dates required
 * for a materialization pass (`cudyrMonthStore.js`).
 */
const computeMaterializationNeighbors = ({
  finalTargetDates,
  frozenDays,
  index,
  today,
  monthTo,
  editedFrozenDates,
}) => {
  const nextMonthBoundary = monthTo ? addCalendarDays(monthTo, 1) : '';
  const neighborDates = [
    ...new Set([
      ...finalTargetDates.map(d => addCalendarDays(d, 1)).filter(nd => nd <= today),
      // R10-04: Always read `monthTo + 1` live when materializing any target day so cross-month
      // late-recorded discharges reach earlier mutable days even when `monthTo` is frozen conforme!
      ...(finalTargetDates.length && nextMonthBoundary && nextMonthBoundary <= today
        ? [nextMonthBoundary]
        : []),
    ]),
  ].sort();
  const targetEpisodeKeySet = new Set(
    finalTargetDates.flatMap(d => index?.days?.[d]?.episodeKeys || [])
  );
  const frozenEpisodeSiblingDates = frozenDays
    .map(d => d.date)
    .filter(d => (index?.days?.[d]?.episodeKeys || []).some(ep => targetEpisodeKeySet.has(ep)));
  // R7-01: Any target that is `sin_censo` or reconstructed (including with 0 prior rows) can
  // recover continuity from frozen days within ±7 days — load those flanking frozen records live!
  const continuityCandidateTargets = finalTargetDates.filter(d => {
    const entry = index?.days?.[d];
    return !entry || entry.recordVersion === 'missing' || Boolean(entry.reconstructed);
  });
  const continuityFlankDates = continuityCandidateTargets.length
    ? frozenDays
        .map(d => d.date)
        .filter(fd =>
          continuityCandidateTargets.some(
            td => fd >= addCalendarDays(td, -7) && fd <= addCalendarDays(td, 7)
          )
        )
    : [];
  // R8-02: Always load live records of any edited frozen `conforme` day in the month!
  const liveNeighborDates = [
    ...new Set([
      ...neighborDates,
      ...frozenEpisodeSiblingDates,
      ...continuityFlankDates,
      ...(editedFrozenDates || []),
    ]),
  ]
    .filter(d => !finalTargetDates.includes(d))
    .sort();
  const mutableAnchorDates = [
    ...new Set(
      finalTargetDates.flatMap(d =>
        (index?.days?.[d]?.dependsOnDates || []).filter(
          dep =>
            !finalTargetDates.includes(dep) &&
            index?.days?.[dep] &&
            index.days[dep].state !== 'conforme'
        )
      )
    ),
  ];
  return { neighborDates, liveNeighborDates, mutableAnchorDates };
};

/** Assembles and verifies a published v3 month projection response against `publishedIndex`. */
const buildPublishedProjectionResponse = async ({
  hospital,
  month,
  detail,
  knownDays,
  windowDates,
  generatedAt,
  publishedIndex,
  frozenRevisionsByDate,
  preparedByDate,
  engine,
}) => {
  const allPayloadsByDate = new Map();
  for (const [date, rev] of frozenRevisionsByDate) {
    allPayloadsByDate.set(date, {
      date,
      revision: rev.revision,
      fingerprint: rev.fingerprint,
      payload: rev.payload,
    });
  }
  for (const [date, prepared] of preparedByDate) {
    const entry = publishedIndex.days[date];
    allPayloadsByDate.set(date, {
      date,
      revision: entry.revision,
      fingerprint: prepared.fingerprint,
      payload: prepared.payload,
    });
  }
  await verifyPayloadAlignment({
    hospital,
    month,
    windowDates,
    publishedIndex,
    allPayloadsByDate,
    engine,
  });
  const changedDays = [];
  const orderedPayloads = [];
  for (const date of windowDates) {
    const entry = publishedIndex.days[date];
    const item = allPayloadsByDate.get(date);
    if (!entry || !item) {
      fail(`Falta el día ${date} en la proyección publicada de ${month}.`, 'data-loss');
    }
    orderedPayloads.push(item.payload);
    if (knownDays[date] === entry.revision) continue;
    changedDays.push({
      date,
      revision: entry.revision,
      fingerprint: entry.fingerprint,
      rows: item.payload.rows,
      coverage: overlayDayCoverage(item.payload.coverage, entry),
      archive: item.payload.archive,
      exclusions: item.payload.exclusions || [],
      issues: item.payload.issues || [],
    });
  }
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
    publishedIndex.monthIssues || [],
    publishedIndex.official || null,
    publishedIndex.days,
    engine.cudyrReportTotals
  );
  // R12-07 & R15-05: Strip official & per-day approvals whenever audit OR evidence integrity fails!
  const officialValid =
    detail === 'full'
      ? detailOfficialValid
      : await verifyIndexOfficialAudit(hospital, month, publishedIndex);
  const stripApprovals = Boolean(detailIncomplete || (publishedIndex.official && !officialValid));
  const readIncomplete = detailIncomplete || stripApprovals;
  const responseMonthIssues =
    publishedIndex.official && !officialValid
      ? [...new Set([...detailMonthIssues, MISMATCHED_EVIDENCE_ISSUE])]
      : detailMonthIssues;
  const finalChangedDays = stripApprovals
    ? changedDays.map(d => ({
        ...d,
        coverage: overlayDayCoverage(d.coverage, publishedIndex.days[d.date], true),
      }))
    : changedDays;
  return {
    policyVersion: 3,
    state: 'ready',
    month,
    revision: publishedIndex.revision,
    reviewRevision: publishedIndex.reviewRevision ?? 0,
    generatedAt,
    days: publicDaysMap(publishedIndex.days, stripApprovals, windowDates),
    changedDays: finalChangedDays,
    removedDates: [],
    monthIssues: responseMonthIssues,
    ...(publishedIndex.official?.version && publishedIndex.official?.approvalId && !stripApprovals
      ? { official: publishedIndex.official }
      : {}),
    ...(fullEvidence ? { evidence: fullEvidence } : {}),
    readIncomplete,
  };
};

/** Returns true iff `existing` index day metadata already matches `prepared` completely. */
const isUnchangedDayEntry = (
  month,
  date,
  existing,
  prepared,
  dependsOnRevisions,
  dependsOnRecordStamps
) =>
  Boolean(
    existing &&
    !existing.dirty &&
    hasValidDayCounters(existing) &&
    hasValidSummaryDigest(month, date, existing) &&
    existing.fingerprint === prepared.fingerprint &&
    existing.contentDigest === prepared.contentDigest &&
    existing.state === prepared.status.state &&
    existing.reason === prepared.status.reason &&
    existing.archiveState === prepared.status.archiveState &&
    existing.censusAccepted === prepared.status.censusAccepted &&
    existing.needsEloisa === prepared.status.needsEloisa &&
    existing.approvable === prepared.status.approvable &&
    existing.eligible === prepared.status.eligible &&
    existing.categorized === prepared.status.categorized &&
    existing.review === prepared.status.review &&
    existing.excluded === prepared.status.excluded &&
    existing.recordUpdateTime === prepared.recordUpdateTime &&
    existing.nextDayRecordUpdateTime === prepared.nextDayRecordUpdateTime &&
    existing.recordVersion === prepared.recordVersion &&
    Boolean(existing.reconstructed) === prepared.reconstructed &&
    JSON.stringify(existing.dependsOnDates || []) === JSON.stringify(prepared.dependsOnDates) &&
    JSON.stringify(existing.dependsOnRevisions || {}) === JSON.stringify(dependsOnRevisions) &&
    JSON.stringify(existing.dependsOnRecordStamps || {}) ===
      JSON.stringify(dependsOnRecordStamps) &&
    JSON.stringify(existing.episodeSourceStamps || {}) ===
      JSON.stringify(prepared.episodeSourceStamps || {}) &&
    JSON.stringify(existing.prevDayConflictRef || null) ===
      JSON.stringify(prepared.prevDayConflictRef || null) &&
    (existing.reevaluateAfterMs ?? null) === (prepared.reevaluateAfterMs ?? null)
  );

module.exports = {
  selectTargetDatesForMonth,
  buildEpisodeSourceStamps,
  detectConsecutiveDayAttributionConflicts,
  computeMaterializationNeighbors,
  buildPublishedProjectionResponse,
  isUnchangedDayEntry,
};
