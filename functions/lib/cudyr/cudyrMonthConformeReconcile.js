const {
  POLICY_V3,
  monthRef,
  monthGuardRef,
  dischargePublicationRef,
  isV3MonthIndex,
} = require('./cudyrMonthInvalidation');
const {
  fail,
  dayRevisionRef,
  hasValidContentDigest,
  daySummaryDigest,
  hasValidSummaryDigest,
  assertBaseIndexDaysIntact,
  assertValidMonthIndexDays,
  unpackDayRevision,
  verifyDayRevisionIntegrity,
} = require('./cudyrMonthPayloadCodec');
const { monthBounds } = require('./cudyrProjectionSources');

/**
 * R5-06: Mutates `nextDays` in place to reconcile `dependsOnRevisions` on clean `conforme` days
 * whose anchor changed revision without altering the anchor's census `recordUpdateTime`.
 * Returns `{ conflict: true }` if an anchor's census stamp drifted concurrently.
 */
const applyConformeDependsReconcile = ({
  reconcileConformeDates,
  finalTargetDates,
  nextDays,
  resolvedRevisions,
}) => {
  let changed = false;
  for (const date of reconcileConformeDates) {
    if (finalTargetDates?.includes(date)) continue;
    const existing = nextDays[date];
    if (!existing || existing.dirty || existing.state !== 'conforme') continue;
    const nextDepRevs = { ...(existing.dependsOnRevisions || {}) };
    let depUpdated = false;
    for (const dep of existing.dependsOnDates || []) {
      const depEntry = nextDays[dep];
      if (!depEntry) continue;
      const storedStamp = existing.dependsOnRecordStamps?.[dep];
      if (storedStamp && depEntry.recordUpdateTime !== storedStamp) {
        return { conflict: true, changed: false };
      }
      const depRev = resolvedRevisions?.get(dep) ?? depEntry.revision;
      if (typeof depRev === 'number' && nextDepRevs[dep] !== depRev) {
        nextDepRevs[dep] = depRev;
        depUpdated = true;
      }
    }
    if (depUpdated) {
      nextDays[date] = { ...existing, dependsOnRevisions: nextDepRevs };
      changed = true;
    }
  }
  return { conflict: false, changed };
};

/**
 * R5-06 & R13-12: Index-only transaction that reconciles `dependsOnRevisions` and/or recovers
 * missing `contentDigest` from verified immutable revisions on clean `conforme` days without
 * altering clinical content, revisions, or official approval metadata.
 * @param {{
 *   hospital: any;
 *   month: string;
 *   reconcileConformeDates: Set<string>;
 *   missingDigestConformeDates?: Set<string>;
 *   baseIndexRevision: number | null;
 *   baseIndexDays?: Record<string, any> | null;
 *   baseGuardToken: string;
 *   baseDischargePubOp: string;
 *   generatedAt: string;
 *   engine?: any;
 * }} params
 */
const reconcileConformeDependsInIndex = async ({
  hospital,
  month,
  reconcileConformeDates,
  missingDigestConformeDates = new Set(),
  baseIndexRevision,
  baseIndexDays = null,
  baseGuardToken,
  baseDischargePubOp,
  generatedAt,
  engine = null,
}) =>
  hospital.firestore.runTransaction(async tx => {
    const ref = monthRef(hospital, month);
    const gRef = monthGuardRef(hospital, month);
    const dRef = dischargePublicationRef(hospital);
    const [liveSnap, liveGuardSnap, liveDischargeSnap] = await Promise.all([
      tx.get(ref),
      tx.get(gRef),
      tx.get(dRef),
    ]);
    if (
      liveSnap.exists &&
      liveSnap.data()?.policyVersion === POLICY_V3 &&
      !isV3MonthIndex(liveSnap.data(), month)
    ) {
      fail('Índice mensual CUDYR corrupto o con mes inconsistente.', 'data-loss');
    }
    const current =
      liveSnap.exists && isV3MonthIndex(liveSnap.data(), month) ? liveSnap.data() : null;
    // R21-04 & R25-02: Validate EVERY persisted key & summaryDigest inside the index-only reconcile tx!
    if (current) assertValidMonthIndexDays(current, monthBounds(month).dates, month);
    const liveIndexRev = current ? current.revision : null;
    const liveGuardToken = liveGuardSnap?.exists ? liveGuardSnap.data()?.token || '' : '';
    const liveDischargeOp = liveDischargeSnap?.exists
      ? liveDischargeSnap.data()?.operation || ''
      : '';
    if (!current || liveIndexRev !== baseIndexRevision) {
      return { conflict: true };
    }
    // R22-04, R23-03 & R24-01: Check canonical `days` integrity BEFORE any retryable guard or
    // discharge conflict so a concurrent guard bump can NEVER mask an unversioned index mutation!
    assertBaseIndexDaysIntact(baseIndexDays, current.days);
    if (liveGuardToken !== baseGuardToken || liveDischargeOp !== baseDischargePubOp) {
      return { conflict: true };
    }
    const nextDays = { ...current.days };
    let changed = false;
    const digestDates = [...missingDigestConformeDates].filter(
      d =>
        nextDays[d] &&
        nextDays[d].state === 'conforme' &&
        !nextDays[d].dirty &&
        (!hasValidContentDigest(nextDays[d]) || !hasValidSummaryDigest(month, d, nextDays[d]))
    );
    if (digestDates.length > 0 && engine) {
      const revSnaps = await Promise.all(
        digestDates.map(d => tx.get(dayRevisionRef(hospital, month, d, nextDays[d].revision)))
      );
      for (let i = 0; i < digestDates.length; i += 1) {
        const d = digestDates[i];
        if (!d) continue;
        const entry = nextDays[d];
        const unpacked = unpackDayRevision(revSnaps[i]);
        const valid = await verifyDayRevisionIntegrity(
          unpacked,
          entry.revision,
          entry.fingerprint,
          engine,
          d,
          entry
        );
        if (!valid || !unpacked) {
          fail(`Falta o no coincide el documento inmutable del día conforme ${d}.`, 'data-loss');
        }
        const recoveredDigest = await engine.cudyrDayClientContentDigest({
          date: d,
          rows: unpacked.payload.rows || [],
          coverage: unpacked.payload.coverage,
          archive: unpacked.payload.archive,
          exclusions: unpacked.payload.exclusions || [],
          issues: unpacked.payload.issues || [],
        });
        nextDays[d] = {
          ...entry,
          contentDigest: recoveredDigest,
          summaryDigest: daySummaryDigest(month, d, entry),
        };
        changed = true;
      }
    }
    const outcome = applyConformeDependsReconcile({
      reconcileConformeDates,
      finalTargetDates: [],
      nextDays,
      resolvedRevisions: null,
    });
    if (outcome.conflict) return { conflict: true };
    if (!changed && !outcome.changed) return { conflict: false };
    tx.set(ref, {
      ...current,
      revision: (current.revision || 0) + 1,
      updatedAt: generatedAt,
      days: nextDays,
    });
    return { conflict: false };
  });

/**
 * R11-19, R12-17, R13-06, R13-12 & R22-03: Atomically verifies reused target revisions, frozen day
 * revisions (recovering missing `contentDigest` on intact `conforme` days), AND used cross-month
 * boundary v3 revisions inside `runTransaction`.
 * @param {{
 *   current: any;
 *   baseIndexDays?: Record<string, any> | null;
 *   reuseCheckDates: string[];
 *   liveReuseSnaps: any[];
 *   frozenRevCheckDates: string[];
 *   liveFrozenRevSnaps: any[];
 *   uniqueBoundaryRevs: any[];
 *   liveBoundaryRevSnaps: any[];
 *   missingRevisionDates: Set<string>;
 *   missingDigestConformeDates: Set<string>;
 *   engine: any;
 * }} params
 */
const verifyTxDayRevisions = async ({
  current,
  baseIndexDays = null,
  reuseCheckDates,
  liveReuseSnaps,
  frozenRevCheckDates,
  liveFrozenRevSnaps,
  uniqueBoundaryRevs,
  liveBoundaryRevSnaps,
  missingRevisionDates,
  missingDigestConformeDates,
  engine,
}) => {
  const txMissingRevisionDates = new Set(missingRevisionDates);
  for (let i = 0; i < reuseCheckDates.length; i += 1) {
    const d = reuseCheckDates[i];
    if (!d) continue;
    const ex = current?.days?.[d];
    const planned = baseIndexDays?.[d];
    if (
      !ex ||
      (planned && (ex.revision !== planned.revision || ex.fingerprint !== planned.fingerprint))
    ) {
      if (planned?.state === 'conforme') {
        fail(
          `Índice mensual CUDYR alterado sin nueva revisión para el día conforme ${d}.`,
          'data-loss'
        );
      }
      return { conflict: true, txMissingRevisionDates, recoveredConformeDigests: new Map() };
    }
    const valid = await verifyDayRevisionIntegrity(
      unpackDayRevision(liveReuseSnaps[i]),
      ex.revision,
      ex.fingerprint,
      engine,
      d,
      ex
    );
    if (!valid) {
      if (ex.state === 'conforme') {
        fail(`Falta o no coincide el documento inmutable del día conforme ${d}.`, 'data-loss');
      }
      txMissingRevisionDates.add(d);
    }
  }
  const recoveredConformeDigests = new Map();
  for (let i = 0; i < frozenRevCheckDates.length; i += 1) {
    const d = frozenRevCheckDates[i];
    if (!d) continue;
    const ex = current?.days?.[d];
    const planned = baseIndexDays?.[d];
    if (
      !ex ||
      (planned && (ex.revision !== planned.revision || ex.fingerprint !== planned.fingerprint))
    ) {
      if (planned?.state === 'conforme') {
        fail(`Desapareció o cambió sin nueva revisión el día conforme ${d}.`, 'data-loss');
      }
      return { conflict: true, txMissingRevisionDates, recoveredConformeDigests };
    }
    const unpacked = unpackDayRevision(liveFrozenRevSnaps[i]);
    const valid = await verifyDayRevisionIntegrity(
      unpacked,
      ex.revision,
      ex.fingerprint,
      engine,
      d,
      ex
    );
    if (!valid) {
      if (ex.state === 'conforme') {
        fail(`Falta o no coincide el documento inmutable del día conforme ${d}.`, 'data-loss');
      }
      return { conflict: true, txMissingRevisionDates, recoveredConformeDigests };
    }
    if (missingDigestConformeDates.has(d) && unpacked) {
      const recovered = await engine.cudyrDayClientContentDigest({
        date: d,
        rows: unpacked.payload.rows || [],
        coverage: unpacked.payload.coverage,
        archive: unpacked.payload.archive,
        exclusions: unpacked.payload.exclusions || [],
        issues: unpacked.payload.issues || [],
      });
      recoveredConformeDigests.set(d, recovered);
    }
  }
  for (let i = 0; i < uniqueBoundaryRevs.length; i += 1) {
    const item = uniqueBoundaryRevs[i];
    if (!item) continue;
    const valid = await verifyDayRevisionIntegrity(
      unpackDayRevision(liveBoundaryRevSnaps[i]),
      item.entry.revision,
      item.entry.fingerprint,
      engine,
      item.date,
      item.entry
    );
    if (!valid) {
      fail(
        `Falta o no coincide la revisión persistida del día conforme limítrofe ${item.date}.`,
        'data-loss'
      );
    }
  }
  return { conflict: false, txMissingRevisionDates, recoveredConformeDigests };
};

module.exports = {
  applyConformeDependsReconcile,
  reconcileConformeDependsInIndex,
  verifyTxDayRevisions,
};
