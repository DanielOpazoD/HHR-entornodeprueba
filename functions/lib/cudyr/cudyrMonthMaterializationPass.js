const { addCalendarDays } = require('../hospitalCalendarDay');
const { dischargeKey } = require('./cudyrDischargeContract');
const {
  hasMismatchedDocId,
  verifyCorrectionAuditChain,
  verifyCaptureObservationsForDate,
} = require('./cudyrEvidenceIntegrity');
const {
  getAllDocs,
  readFullDailyRecords,
  readEpisodeCapturesAndCorrections,
  appendTimedDailyNeighborObservations,
} = require('./cudyrProjectionSources');
const {
  fail,
  dayRevisionRef,
  daySummaryDigest,
  packDayPayload,
  unpackDayRevision,
  createDayEvidenceCache,
  selectDayEvidenceItems,
  hasMismatchedDayEvidenceDocs,
  collectDayEvidenceRefs,
  collectDayDependsOnDates,
  episodeKeysForRows,
  verifyDayRevisionIntegrity,
} = require('./cudyrMonthPayloadCodec');
const { POLICY_V3 } = require('./cudyrMonthInvalidation');
const { buildEpisodeSourceStamps } = require('./cudyrMonthTargetPlanner');

/** Loads and verifies persisted frozen day revisions before materializing `finalTargetDates`. */
const loadFrozenDaysForMaterialization = async ({
  hospital,
  month,
  index,
  finalFrozenDates,
  finalTargetDates,
  missingRevisionDates,
  engine,
}) => {
  const frozenDateList = finalFrozenDates.filter(date => index?.days?.[date]);
  const frozenRefs = frozenDateList.map(date =>
    dayRevisionRef(hospital, month, date, index.days[date].revision)
  );
  const frozenSnaps = await getAllDocs(hospital, frozenRefs);
  const frozenRevisionsByDate = new Map();
  const frozenDays = [];
  for (let i = 0; i < frozenDateList.length; i += 1) {
    const date = frozenDateList[i];
    if (!date) continue;
    const entry = index.days[date];
    const unpacked = unpackDayRevision(frozenSnaps[i]);
    const valid = await verifyDayRevisionIntegrity(
      unpacked,
      entry.revision,
      entry.fingerprint,
      engine,
      date,
      entry
    );
    if (valid && unpacked) {
      frozenRevisionsByDate.set(date, unpacked);
      frozenDays.push({
        date,
        rows: unpacked.payload.rows,
        coverage: unpacked.payload.coverage,
        archive: unpacked.payload.archive,
        exclusions: unpacked.payload.exclusions || [],
        context: unpacked.payload.context,
      });
    } else if (entry.state === 'conforme' && !entry.dirty) {
      fail(`Falta o no coincide el documento inmutable del día conforme ${date}.`, 'data-loss');
    } else {
      finalTargetDates.push(date);
      missingRevisionDates.add(date);
    }
  }
  for (const date of finalFrozenDates) {
    if (!frozenRevisionsByDate.has(date) && !finalTargetDates.includes(date)) {
      finalTargetDates.push(date);
    }
  }
  finalTargetDates.sort();
  return { frozenRevisionsByDate, frozenDays };
};

/**
 * R4-06 Pass B, R5-07, R6-02, R6-03, R7-04 & R11-12:
 * 1) Fetches live records for any frozen episode sibling discovered ONLY in newly read target
 *    records or non-census target sources.
 * 2) Promotes remaining mutable days sharing an episode with newly read discharges/transfers,
 *    replacing stale Pass-A `nextDayMovements`, hydrating newly discovered episode captures,
 *    discharge corrections/audits, AND their capture-referenced observations (`allCaptureObsById`).
 */
const promoteMovementAffectedMutableDays = async ({
  hospital,
  today,
  monthTo,
  index,
  sources,
  finalTargetDates,
  neighborDates,
  liveNeighborDates,
  frozenDays,
  frozenRevisionsByDate,
  engine,
}) => {
  if (!index || !frozenDays.length) return;
  const loadMissingFrozenSiblingsForKeys = async episodeKeySet => {
    if (!episodeKeySet.size) return;
    const targetSetCur = new Set(finalTargetDates);
    const liveNeighborSetCur = new Set(liveNeighborDates);
    const missingFrozenSiblings = frozenDays
      .map(d => d.date)
      .filter(
        d =>
          !targetSetCur.has(d) &&
          !liveNeighborSetCur.has(d) &&
          (index.days?.[d]?.episodeKeys || []).some(ep => episodeKeySet.has(ep))
      )
      .sort();
    if (!missingFrozenSiblings.length) return;
    const siblingDaily = await readFullDailyRecords(
      hospital,
      [],
      engine.normalizeFirestoreDailyRecordDoc,
      missingFrozenSiblings
    );
    for (const [d, stamp] of siblingDaily.updateStamps) sources.updateStamps.set(d, stamp);
    if (siblingDaily.liveNeighborRecords.length > 0) {
      sources.nextDayMovements.push(
        ...siblingDaily.liveNeighborRecords.flatMap(record =>
          engine
            .collectCudyrDailyFacts(record)
            .map(fact => fact.movement)
            .filter(Boolean)
        )
      );
    }
    for (const nd of siblingDaily.liveNeighborDates) {
      if (!sources.liveNeighborMovementDates.includes(nd)) {
        sources.liveNeighborMovementDates.push(nd);
      }
      if (!liveNeighborDates.includes(nd)) liveNeighborDates.push(nd);
    }
  };

  // R7-03: Discover frozen episode siblings from non-census target sources too.
  const targetSetInit = new Set(finalTargetDates);
  const nonCensusTargetEpisodeKeys = new Set(
    [
      ...(sources.observations || [])
        .filter(obs => targetSetInit.has(obs.censusDate))
        .map(obs => obs.evaluation?.clinicalEpisodeId),
      ...(sources.captures || [])
        .filter(cap => targetSetInit.has(cap.censusDate))
        .map(cap => cap.capture?.clinicalEpisodeId),
      ...(sources.reviews || []).flatMap(rev =>
        (rev.entries || []).filter(e => targetSetInit.has(e.date)).map(e => e.clinicalEpisodeId)
      ),
    ]
      .filter(Boolean)
      .map(dischargeKey)
  );
  await loadMissingFrozenSiblingsForKeys(nonCensusTargetEpisodeKeys);

  let scannedRecordCount = 0;
  while (frozenDays.length > 0 && scannedRecordCount < sources.records.length) {
    const newRecords = sources.records.slice(scannedRecordCount);
    scannedRecordCount = sources.records.length;
    const newFacts = newRecords.flatMap(rec => engine.collectCudyrDailyFacts(rec));

    // R6-03: Discover frozen episode siblings from LIVE episodes in `newRecords`.
    const liveEpisodeKeys = new Set(
      newFacts
        .flatMap(fact => [fact.patient?.clinicalEpisodeId, fact.movement?.clinicalEpisodeId])
        .filter(Boolean)
        .map(dischargeKey)
    );
    await loadMissingFrozenSiblingsForKeys(liveEpisodeKeys);

    const movementEpKeys = new Set(
      newFacts
        .filter(
          fact => fact.movement && ['discharges', 'transfers'].includes(fact.movement.section)
        )
        .map(fact => fact.movement.clinicalEpisodeId)
        .filter(Boolean)
        .map(dischargeKey)
    );
    if (!movementEpKeys.size) break;
    const promotedDates = frozenDays
      .map(d => d.date)
      .filter(date => {
        const entry = index.days?.[date];
        return (
          entry &&
          entry.state !== 'conforme' &&
          (entry.episodeKeys || []).some(epKey => movementEpKeys.has(epKey))
        );
      });
    if (!promotedDates.length) break;

    const promotedSet = new Set(promotedDates);
    const targetSetNow = new Set([...finalTargetDates, ...promotedDates]);
    const liveNeighborSet = new Set(liveNeighborDates);
    const promotedEpKeys = new Set(promotedDates.flatMap(d => index.days?.[d]?.episodeKeys || []));
    const promotedFrozenSiblings = frozenDays
      .map(d => d.date)
      .filter(
        d =>
          !targetSetNow.has(d) &&
          !liveNeighborSet.has(d) &&
          (index.days?.[d]?.episodeKeys || []).some(ep => promotedEpKeys.has(ep))
      );
    const promotedNeighbors = [
      ...new Set([
        ...promotedDates
          .map(d => addCalendarDays(d, 1))
          .filter(nd => nd <= today && !targetSetNow.has(nd) && !liveNeighborSet.has(nd)),
        ...promotedFrozenSiblings,
      ]),
    ].sort();

    const extraDaily = await readFullDailyRecords(
      hospital,
      promotedDates,
      engine.normalizeFirestoreDailyRecordDoc,
      promotedNeighbors
    );
    // R6-02: Purge stale Pass-A `nextDayMovements` / `liveNeighborMovementDates` for promoted dates.
    for (let i = sources.nextDayMovements.length - 1; i >= 0; i -= 1) {
      if (promotedSet.has(sources.nextDayMovements[i]?.censusDate)) {
        sources.nextDayMovements.splice(i, 1);
      }
    }
    for (let i = sources.liveNeighborMovementDates.length - 1; i >= 0; i -= 1) {
      if (promotedSet.has(sources.liveNeighborMovementDates[i])) {
        sources.liveNeighborMovementDates.splice(i, 1);
      }
    }
    for (let i = liveNeighborDates.length - 1; i >= 0; i -= 1) {
      if (promotedSet.has(liveNeighborDates[i])) {
        liveNeighborDates.splice(i, 1);
      }
    }

    sources.records.push(...extraDaily.records);
    for (const [d, cov] of extraDaily.coverageByDate) sources.coverageByDate.set(d, cov);
    for (const [d, stamp] of extraDaily.updateStamps) sources.updateStamps.set(d, stamp);

    // R7-04 & R11-12: Load episode captures, discharge corrections, audit docs, AND missing
    // capture-referenced observations (`allCaptureObsById`) for newly discovered Pass-B episodes!
    const loadedEps = sources.loadedEpisodeIds || new Set();
    const newlyDiscoveredEpIds = [
      ...new Set(
        extraDaily.records
          .flatMap(rec => engine.collectCudyrDailyFacts(rec))
          .flatMap(fact => [fact.patient?.clinicalEpisodeId, fact.movement?.clinicalEpisodeId])
          .filter(ep => Boolean(ep) && !loadedEps.has(ep))
      ),
    ];
    if (newlyDiscoveredEpIds.length > 0) {
      const extraMeta = await readEpisodeCapturesAndCorrections(hospital, newlyDiscoveredEpIds);
      for (const ep of newlyDiscoveredEpIds) loadedEps.add(ep);
      const capIds = new Set((sources.captures || []).map(c => c.id));
      for (const cap of extraMeta.captures || []) {
        if (!capIds.has(cap.id)) {
          sources.captures.push(cap);
          capIds.add(cap.id);
        }
      }
      // R11-12: Hydrate `allCaptureObsById` for any newly fetched Pass-B capture observations!
      const extraMissingObsIds = [
        ...new Set(
          (extraMeta.captures || [])
            .flatMap(cap => (Array.isArray(cap?.observationIds) ? cap.observationIds : []))
            .filter(
              oid => typeof oid === 'string' && oid.trim() && !sources.allCaptureObsById?.has(oid)
            )
        ),
      ].sort();
      if (extraMissingObsIds.length > 0 && sources.allCaptureObsById) {
        const extraObsSnaps = await getAllDocs(
          hospital,
          extraMissingObsIds.map(id => hospital.collection('cudyrHistory').doc(id))
        );
        extraObsSnaps.forEach((snap, idx) => {
          if (snap?.exists) {
            const raw = snap.data() || {};
            const docId = extraMissingObsIds[idx];
            sources.allCaptureObsById.set(docId, {
              ...raw,
              id: docId,
              ...(hasMismatchedDocId(raw, docId) ? { _docIdMismatch: true } : {}),
            });
          }
        });
      }
      const corrEps = new Set((sources.corrections || []).map(c => c.clinicalEpisodeId));
      for (const corr of extraMeta.corrections || []) {
        if (!corrEps.has(corr.clinicalEpisodeId)) {
          sources.corrections.push(corr);
          corrEps.add(corr.clinicalEpisodeId);
        }
      }
      // R11-06: Pass B only queries newly discovered episodes, so append all fetched audit docs
      // without collapsing duplicates by `entry.id`.
      for (const entry of extraMeta.dischargeAudit || []) {
        sources.dischargeAudit.push(entry);
      }
      if (sources.orphanDischargeMarkers && extraMeta.orphanDischargeMarkers) {
        for (const ep of extraMeta.orphanDischargeMarkers) {
          sources.orphanDischargeMarkers.add(ep);
        }
      }
    }

    if (extraDaily.liveNeighborRecords.length > 0) {
      sources.nextDayMovements.push(
        ...extraDaily.liveNeighborRecords.flatMap(record =>
          engine
            .collectCudyrDailyFacts(record)
            .map(fact => fact.movement)
            .filter(Boolean)
        )
      );
      if (monthTo) {
        appendTimedDailyNeighborObservations({
          liveNeighborRecords: extraDaily.liveNeighborRecords,
          nextDay: addCalendarDays(monthTo, 1),
          nextDayObservations: sources.nextDayObservations,
          collectCudyrDailyFacts: engine.collectCudyrDailyFacts,
          isOfficialTimedDailyCudyrScore: engine.isOfficialTimedDailyCudyrScore,
          cudyrApplicationSourceDate: engine.cudyrApplicationSourceDate,
        });
      }
    }
    for (const nd of extraDaily.liveNeighborDates) {
      if (!sources.liveNeighborMovementDates.includes(nd)) {
        sources.liveNeighborMovementDates.push(nd);
      }
      if (!liveNeighborDates.includes(nd)) liveNeighborDates.push(nd);
      if (!neighborDates.includes(nd)) neighborDates.push(nd);
    }
    for (const d of promotedDates) {
      finalTargetDates.push(d);
      const nd = addCalendarDays(d, 1);
      if (nd <= today && !neighborDates.includes(nd)) neighborDates.push(nd);
      frozenRevisionsByDate.delete(d);
      const idxPos = frozenDays.findIndex(item => item.date === d);
      if (idxPos >= 0) frozenDays.splice(idxPos, 1);
    }
    finalTargetDates.sort();
    neighborDates.sort();
    liveNeighborDates.sort();
    sources.liveNeighborMovementDates.sort();
  }
};

/** Prepares candidate day payloads, fingerprints, content digests & stamps before publish tx. */
const prepareCandidateDayPayloads = async ({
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
}) => {
  const allObservationsForEvidence = [...sources.observations, ...sources.nextDayObservations];
  const evidenceCache = createDayEvidenceCache({
    observations: allObservationsForEvidence,
    allCaptureObsById: sources.allCaptureObsById,
    captures: sources.captures,
    corrections: sources.corrections,
    dischargeAudit: sources.dischargeAudit,
    supplements: sources.supplements,
    censusSources: sources.censusSources,
  });
  const sharedCaptureCheck =
    typeof engine.createCudyrCaptureCheck === 'function'
      ? engine.createCudyrCaptureCheck(sources.captures, attemptNow)
      : undefined;
  const sharedCaptureGroupsByEpisode =
    typeof engine.buildPrevalidatedCaptureGroupsByEpisode === 'function'
      ? engine.buildPrevalidatedCaptureGroupsByEpisode(sources.captures)
      : undefined;
  const rowsByDate = new Map();
  for (const row of dataset.rows || []) {
    let list = rowsByDate.get(row.date);
    if (!list) {
      list = [];
      rowsByDate.set(row.date, list);
    }
    list.push(row);
  }
  const coverageByDate = new Map((dataset.coverage || []).map(d => [d.date, d]));
  const exclusionsByDate = new Map();
  for (const excl of dataset.exclusions || []) {
    let list = exclusionsByDate.get(excl.date);
    if (!list) {
      list = [];
      exclusionsByDate.set(excl.date, list);
    }
    list.push(excl);
  }
  const { corruptEpisodeIds: corruptAuditEpisodes } = verifyCorrectionAuditChain(
    sources.corrections,
    sources.dischargeAudit
  );
  const preparedByDate = new Map();
  for (const date of finalTargetDates) {
    const dayRows = rowsByDate.get(date) || [];
    const dayCoverage = coverageByDate.get(date) || {
      date,
      state: 'sin_censo',
      lastSyncedAt: '',
      runId: '',
      recordVersion: 'missing',
    };
    const dayArchive = archiveByDate.get(date) || {
      date,
      state: 'pending',
      reason: 'Sin cobertura calculada.',
    };
    const dayExclusions = exclusionsByDate.get(date) || [];
    const dayIssues = [...(dayIssuesByDate.get(date) || [])];
    const dayEpSet = new Set(dayRows.map(r => r.clinicalEpisodeId).filter(Boolean));
    const selectedItems = selectDayEvidenceItems({
      date,
      dayRows,
      observations: allObservationsForEvidence,
      allCaptureObsById: sources.allCaptureObsById,
      captures: sources.captures,
      evidenceCache,
    });
    if (
      verifyCaptureObservationsForDate({
        date,
        dayEpSet,
        captures: sources.captures,
        obsById: sources.allCaptureObsById,
        evidenceCache,
      }) ||
      hasMismatchedDayEvidenceDocs({
        date,
        dayRows,
        observations: allObservationsForEvidence,
        allCaptureObsById: sources.allCaptureObsById,
        captures: sources.captures,
        evidenceCache,
        selectedItems,
      })
    ) {
      dayIssues.push(
        `Evidencia incompleta de captura para ${date}; observación faltante en Firebase.`
      );
    }
    if (
      [...dayEpSet].some(
        ep => corruptAuditEpisodes.has(ep) || sources.orphanDischargeMarkers?.has(ep)
      )
    ) {
      dayIssues.push(
        `Evidencia incompleta o inconsistente de auditoría de alta real para ${date}.`
      );
    }
    const effectiveDayIssues = [...dayIssues, ...monthIssues];
    const evidence = collectDayEvidenceRefs({
      date,
      dayRows,
      dayCoverage,
      observations: allObservationsForEvidence,
      allCaptureObsById: sources.allCaptureObsById,
      captures: sources.captures,
      corrections: sources.corrections,
      dischargeAudit: sources.dischargeAudit,
      supplements: sources.supplements,
      censusSources: sources.censusSources,
      reviews: sources.reviews,
      evidenceCache,
      selectedItems,
    });
    const context = engine.serializeNeonatalContextsForDate(dayRows, neonatalContexts, date);
    const status = engine.classifyCudyrDay({
      date,
      rows: dayRows,
      coverage: dayCoverage,
      archive: dayArchive,
      captures: sources.captures,
      ...(sharedCaptureCheck ? { captureCheck: sharedCaptureCheck } : {}),
      issues: effectiveDayIssues,
      now: attemptNow,
    });
    // R13-10: Canonicalize JSON representation ONCE (stripping `undefined` keys before hashing,
    // packing, and returning) so Firebase callable serialization matches persisted revisions on Read 1!
    const payload = JSON.parse(
      JSON.stringify({
        rows: dayRows,
        coverage: dayCoverage,
        archive: dayArchive,
        issues: dayIssues,
        exclusions: dayExclusions,
        evidence,
        context,
      })
    );
    const [fingerprint, contentDigest] = await Promise.all([
      engine.cudyrDayV3Fingerprint({
        date,
        rows: payload.rows,
        coverage: payload.coverage,
        archive: payload.archive,
        exclusions: payload.exclusions,
        evidence: payload.evidence,
        issues: payload.issues,
        context: payload.context,
      }),
      engine.cudyrDayClientContentDigest({
        date,
        rows: payload.rows,
        coverage: payload.coverage,
        archive: payload.archive,
        exclusions: payload.exclusions,
        issues: payload.issues,
      }),
    ]);
    const { packed, uncompressedBytes } = packDayPayload(payload);
    const nextDate = addCalendarDays(date, 1);
    const dependsOnDates = collectDayDependsOnDates({ date, dayRows, dayCoverage, windowDates });
    const epKeys = episodeKeysForRows(dayRows);
    const episodeSourceStamps = buildEpisodeSourceStamps({
      date,
      status,
      epKeys,
      dayCoverage,
      windowDates,
      nextMonthBoundary: nextMonthDay,
      editedFrozenDates,
      frozenDays,
      finalTargetDates,
      datasetRows: dataset.rows,
      index,
      updateStamps: sources.updateStamps,
      episodeKeysForRows,
    });
    // R16-05: Track earliest maturation time of any valid post-cutoff capture slightly ahead of clock.
    const reevaluateAfterMs =
      status.state === 'pending' &&
      dayArchive.state !== 'complete' &&
      typeof engine.nextFutureCaptureMaturationMs === 'function'
        ? engine.nextFutureCaptureMaturationMs(
            date,
            dayRows,
            sources.captures,
            attemptNow,
            sharedCaptureCheck && sharedCaptureGroupsByEpisode
              ? { complete: sharedCaptureCheck, groupsByEpisode: sharedCaptureGroupsByEpisode }
              : undefined
          )
        : null;
    preparedByDate.set(date, {
      date,
      status,
      fingerprint,
      contentDigest,
      payload,
      packed,
      uncompressedBytes,
      episodeKeys: epKeys,
      recordUpdateTime: sources.updateStamps.get(date) || 'missing',
      nextDayRecordUpdateTime:
        nextDate <= today ? sources.updateStamps.get(nextDate) || 'missing' : '',
      recordVersion: dayCoverage.recordVersion || 'missing',
      reconstructed: Boolean(dayCoverage.documentaryReconstruction),
      dependsOnDates,
      episodeSourceStamps,
      prevDayConflictRef: conflictPrevRefs.get(date) || null,
      reevaluateAfterMs,
    });
  }
  return preparedByDate;
};

/** Builds the immutable day revision payload (when changed) and signed index entry for one materialized day. */
const buildMaterializedDayCommit = ({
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
}) => {
  const contentChanged =
    !existing || existing.fingerprint !== prepared.fingerprint || forceWriteMissingDoc;
  const revisionDoc = contentChanged
    ? {
        ref: dayRevisionRef(hospital, month, date, revision),
        data: {
          schemaVersion: 1,
          policyVersion: POLICY_V3,
          month,
          date,
          revision,
          fingerprint: prepared.fingerprint,
          ...(existing?.fingerprint ? { previousFingerprint: existing.fingerprint } : {}),
          materializedAt: generatedAt,
          cause,
          encoding: 'gzip-json',
          uncompressedBytes: prepared.uncompressedBytes,
          payload: prepared.packed,
        },
      }
    : null;
  const preservedApproval =
    !contentChanged &&
    !existing?.dirty &&
    existing?.approved &&
    existing.approved.fingerprint === prepared.fingerprint
      ? existing.approved
      : undefined;
  const nextEntry = {
    revision,
    fingerprint: prepared.fingerprint,
    contentDigest: prepared.contentDigest,
    state: prepared.status.state,
    ...(prepared.status.reason ? { reason: prepared.status.reason } : {}),
    archiveState: prepared.status.archiveState,
    censusAccepted: prepared.status.censusAccepted,
    approvable: prepared.status.approvable,
    needsEloisa: prepared.status.needsEloisa,
    eligible: prepared.status.eligible,
    categorized: prepared.status.categorized,
    review: prepared.status.review,
    excluded: prepared.status.excluded,
    recordUpdateTime: prepared.recordUpdateTime,
    nextDayRecordUpdateTime: prepared.nextDayRecordUpdateTime,
    recordVersion: prepared.recordVersion,
    reconstructed: prepared.reconstructed,
    episodeKeys: prepared.episodeKeys,
    ...(prepared.dependsOnDates.length
      ? { dependsOnDates: prepared.dependsOnDates, dependsOnRevisions, dependsOnRecordStamps }
      : {}),
    ...(Object.keys(prepared.episodeSourceStamps || {}).length
      ? { episodeSourceStamps: prepared.episodeSourceStamps }
      : {}),
    ...(prepared.prevDayConflictRef ? { prevDayConflictRef: prepared.prevDayConflictRef } : {}),
    ...(typeof prepared.reevaluateAfterMs === 'number'
      ? { reevaluateAfterMs: prepared.reevaluateAfterMs }
      : {}),
    ...(preservedApproval ? { approved: preservedApproval } : {}),
  };
  return {
    revisionDoc,
    fingerprintChanged: existing?.fingerprint !== prepared.fingerprint,
    dayEntry: { ...nextEntry, summaryDigest: daySummaryDigest(month, date, nextEntry) },
  };
};

module.exports = {
  loadFrozenDaysForMaterialization,
  promoteMovementAffectedMutableDays,
  prepareCandidateDayPayloads,
  buildMaterializedDayCommit,
};
