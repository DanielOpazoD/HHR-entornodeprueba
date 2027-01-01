const {
  POLICY_V3,
  monthRef,
  monthGuardRef,
  dischargePublicationRef,
  isV3MonthIndex,
} = require('./cudyrMonthInvalidation');
const { snapshotUpdateStamp } = require('./cudyrProjectionSources');
const {
  fail,
  dayRevisionRef,
  daySummaryDigest,
  assertBaseIndexDaysIntact,
  assertValidMonthIndexDays,
  isAlreadyExistsError,
  unionEpisodeKeys,
} = require('./cudyrMonthPayloadCodec');
const { buildMaterializedDayCommit } = require('./cudyrMonthMaterializationPass');
const {
  applyConformeDependsReconcile,
  verifyTxDayRevisions,
} = require('./cudyrMonthConformeReconcile');
const { isUnchangedDayEntry } = require('./cudyrMonthTargetPlanner');

/**
 * Atomically verifies live index, guards, neighbor/boundary stamps, and referenced immutable day
 * revisions before creating new day revision documents and advancing the Policy v3 month index.
 *
 * @param {any} params
 * @returns {Promise<{ conflict: true } | { conflict: false; index: any }>}
 */
const commitMaterializedMonthTransaction = async ({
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
}) => {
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

  try {
    return await hospital.firestore.runTransaction(async tx => {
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
            (sources.updateStamps.has(ctxDate) && sources.updateStamps.get(ctxDate) !== frozenStamp)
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
      fail('Conflicto de integridad con un documento inmutable existente en CUDYR.', 'data-loss');
    }
    throw txErr;
  }
};

module.exports = {
  commitMaterializedMonthTransaction,
};
