const { HttpsError } = require('firebase-functions/v2/https');
const { addCalendarDays } = require('../hospitalCalendarDay');
const { dischargeAuditKey } = require('./cudyrDischargeContract');
const { canonicalDigest } = require('./cudyrSupplementContract');

const lastDayOfMonthNumber = month => {
  const [year = 2026, num = 1] = String(month || '')
    .split('-')
    .map(Number);
  return new Date(Date.UTC(year, num, 0)).getUTCDate();
};

/**
 * R8-06, R11-05, R11-06 & R12-06: Verifies every discharge correction (`revision >= 1`) agrees
 * with its latest audit doc, binds Firestore `docId === entry.id` without collapsing duplicate IDs,
 * rejects invalid revision types, AND verifies an unbroken audit revision chain `1..revision`.
 */
const verifyCorrectionAuditChain = (corrInput, auditInput) => {
  const corrList = corrInput instanceof Map ? [...corrInput.values()] : corrInput || [];
  const auditPairs =
    auditInput instanceof Map
      ? [...auditInput.entries()]
      : (auditInput || []).map(a => [a?.id || '', a]);
  const allAuditsById = new Map();
  let missingCount = 0;
  let mismatchCount = 0;
  const corruptEpisodeIds = new Set();
  const auditsByEpisode = new Map();
  const seenAuditIds = new Set();
  for (const [docId, entry] of auditPairs) {
    if (!entry || typeof entry !== 'object') continue;
    const ep = entry.clinicalEpisodeId || '';
    if (docId && entry.id !== docId) {
      mismatchCount += 1;
      if (ep) corruptEpisodeIds.add(ep);
    }
    if (entry.id) {
      if (seenAuditIds.has(entry.id)) {
        mismatchCount += 1;
        if (ep) corruptEpisodeIds.add(ep);
      } else {
        seenAuditIds.add(entry.id);
        allAuditsById.set(entry.id, entry);
      }
    }
    if (!ep) continue;
    if (typeof entry.revision !== 'number') {
      mismatchCount += 1;
      corruptEpisodeIds.add(ep);
      continue;
    }
    let epMap = auditsByEpisode.get(ep);
    if (!epMap) {
      epMap = new Map();
      auditsByEpisode.set(ep, epMap);
    }
    if (epMap.has(entry.revision)) {
      mismatchCount += 1;
      corruptEpisodeIds.add(ep);
    } else {
      epMap.set(entry.revision, entry);
    }
  }
  const corrEpisodesSeen = new Set();
  for (const corr of corrList) {
    if (
      !corr ||
      typeof corr !== 'object' ||
      !corr.clinicalEpisodeId ||
      !Number.isSafeInteger(corr.revision) ||
      corr.revision < 1 ||
      !corr.operationId
    ) {
      mismatchCount += 1;
      if (corr?.clinicalEpisodeId) corruptEpisodeIds.add(corr.clinicalEpisodeId);
      continue;
    }
    corrEpisodesSeen.add(corr.clinicalEpisodeId);
    let corrupt = false;
    const latestAid = dischargeAuditKey(corr.clinicalEpisodeId, corr.operationId);
    const latestAudit = latestAid ? allAuditsById.get(latestAid) : null;
    if (!latestAudit) {
      missingCount += 1;
      corrupt = true;
    } else if (
      latestAudit.clinicalEpisodeId !== corr.clinicalEpisodeId ||
      latestAudit.revision !== corr.revision ||
      latestAudit.operationId !== corr.operationId ||
      canonicalDigest(latestAudit.actualDischarge ?? null) !==
        canonicalDigest(corr.actualDischarge ?? null) ||
      (latestAudit.reason || '') !== (corr.reason || '')
    ) {
      mismatchCount += 1;
      corrupt = true;
    }
    const epAudits = auditsByEpisode.get(corr.clinicalEpisodeId) || new Map();
    if (epAudits.size !== corr.revision) {
      mismatchCount += 1;
      corrupt = true;
    }
    for (const rev of epAudits.keys()) {
      if (rev < 1 || rev > corr.revision) {
        mismatchCount += 1;
        corrupt = true;
      }
    }
    for (let rev = 1; rev <= corr.revision; rev += 1) {
      const revEntry = epAudits.get(rev);
      if (!revEntry) {
        missingCount += 1;
        corrupt = true;
        continue;
      }
      if (
        revEntry.previousRevision !== rev - 1 ||
        (rev === 1 && (revEntry.previousDischarge ?? null) !== null)
      ) {
        mismatchCount += 1;
        corrupt = true;
      }
      if (rev > 1) {
        const prevEntry = epAudits.get(rev - 1);
        if (
          prevEntry &&
          canonicalDigest(revEntry.previousDischarge ?? null) !==
            canonicalDigest(prevEntry.actualDischarge ?? null)
        ) {
          mismatchCount += 1;
          corrupt = true;
        }
      }
    }
    if (corrupt) corruptEpisodeIds.add(corr.clinicalEpisodeId);
  }
  for (const ep of auditsByEpisode.keys()) {
    if (!corrEpisodesSeen.has(ep)) {
      missingCount += 1;
      corruptEpisodeIds.add(ep);
    }
  }
  return { missingCount, mismatchCount, corruptEpisodeIds };
};

/**
 * R13-04: Shared multi-part capture group integrity validator keyed by
 * `(capture.id, clinicalEpisodeId, censusDate)` — matching `captureKey` so sibling episodes
 * sharing one sync `captureId` are never mixed.
 */
const hasInvalidMultiPartCaptureGroups = captures => {
  const multiPartGroups = new Map();
  for (const cap of captures || []) {
    if (!cap?.capture?.id || Number(cap.capture.totalParts || 0) <= 1) continue;
    const gk = `${cap.capture.id}::${cap.capture.clinicalEpisodeId || ''}::${cap.censusDate || ''}`;
    const list = multiPartGroups.get(gk) || [];
    list.push(cap);
    multiPartGroups.set(gk, list);
  }
  for (const parts of multiPartGroups.values()) {
    const first = parts[0]?.capture;
    if (!first) continue;
    const partNums = parts.map(p => p.capture?.part);
    const allIds = parts.flatMap(p => (Array.isArray(p.observationIds) ? p.observationIds : []));
    const uniqueAll = new Set(allIds);
    if (
      parts.length > Number(first.totalParts || 0) ||
      new Set(partNums).size !== partNums.length ||
      parts.some(
        p =>
          p.capture?.totalParts !== first.totalParts ||
          p.capture?.totalEvaluations !== first.totalEvaluations
      ) ||
      uniqueAll.size !== allIds.length ||
      (parts.length === first.totalParts && uniqueAll.size !== Number(first.totalEvaluations || 0))
    ) {
      return true;
    }
  }
  return false;
};

const isSingleCaptureInvalid = (cap, obsById) => {
  if (cap?._docIdMismatch) return true;
  const capEp = cap?.capture?.clinicalEpisodeId || '';
  const obsIds = Array.isArray(cap.observationIds) ? cap.observationIds : [];
  if (obsIds.some(oid => typeof oid !== 'string' || !oid.trim())) return true;
  const uniqueObsIds = new Set(obsIds);
  if (uniqueObsIds.size !== obsIds.length) return true;
  if (
    cap.capture?.status === 'observed' &&
    cap.capture.totalParts === 1 &&
    uniqueObsIds.size !== Number(cap.capture.totalEvaluations || 0)
  ) {
    return true;
  }
  return obsIds.some(oid => {
    const obs = obsById.get(oid);
    return (
      !obs || obs._docIdMismatch || Boolean(capEp && obs.evaluation?.clinicalEpisodeId !== capEp)
    );
  });
};

/**
 * R9-06..R13-04: Materialization-time capture integrity check. Validates EVERY capture matching
 * `date` or any episode on `date`, rejecting blank/duplicate observationIds, single-part OR
 * multi-part totalEvaluations/totalParts contradictions, missing observations, or cross-episode obs.
 * @param {{ date: string; dayEpSet: Set<string>; captures: any[]; obsById: Map<string, any>; evidenceCache?: any }} params
 */
const verifyCaptureObservationsForDate = ({
  date,
  dayEpSet,
  captures,
  obsById,
  evidenceCache = null,
}) => {
  let applicable;
  if (evidenceCache) {
    const capSet = new Set();
    for (const cap of evidenceCache.capturesByDate.get(date) || []) capSet.add(cap);
    for (const ep of dayEpSet) {
      for (const cap of evidenceCache.capturesByEpisode.get(ep) || []) capSet.add(cap);
    }
    for (const cap of evidenceCache.noEpisodeCapturesByPrevDate.get(date) || []) capSet.add(cap);
    applicable = [...capSet];
  } else {
    applicable = (captures || []).filter(cap => {
      const capEp = cap?.capture?.clinicalEpisodeId || '';
      return (
        cap?.censusDate === date ||
        (Boolean(capEp) && dayEpSet.has(capEp)) ||
        (cap?.censusDate && addCalendarDays(cap.censusDate, -1) === date && !capEp)
      );
    });
  }
  const memo = evidenceCache?.captureInvalidMemo;
  for (const cap of applicable) {
    let invalid = memo ? memo.get(cap) : undefined;
    if (invalid === undefined) {
      invalid = isSingleCaptureInvalid(cap, obsById);
      if (memo) memo.set(cap, invalid);
    }
    if (invalid) return true;
  }
  if (evidenceCache && !evidenceCache.hasMultiPartCaptures) return false;
  return hasInvalidMultiPartCaptureGroups(applicable);
};

/**
 * R10-10, R11-07, R11-08, R12-08, R12-16 & R13-11: Validates that a v3 official approval audit doc
 * matches `officialMeta` (including `savedAt`, `approvedBy`, `approvedByUid`, `reason`, `dayTotals`
 * digest) AND agrees with every day in `indexDays` (`revision`, `fingerprint`, `conforme`, `!dirty`,
 * totals, and per-day `approved` metadata including `approvedByUid`) when supplied.
 * @param {any} auditDoc
 * @param {any} officialMeta
 * @param {string} month
 * @param {Record<string, any> | null} [indexDays]
 */
const isValidOfficialApprovalAuditDoc = (auditDoc, officialMeta, month, indexDays = null) => {
  if (
    !officialMeta ||
    typeof officialMeta !== 'object' ||
    typeof officialMeta.approvalId !== 'string' ||
    !officialMeta.approvalId ||
    typeof officialMeta.version !== 'string' ||
    !officialMeta.version ||
    typeof officialMeta.savedAt !== 'string' ||
    !officialMeta.savedAt ||
    typeof officialMeta.approvedBy !== 'string' ||
    !officialMeta.approvedBy.trim() ||
    typeof officialMeta.approvedByUid !== 'string' ||
    !officialMeta.approvedByUid.trim() ||
    typeof officialMeta.reason !== 'string' ||
    !officialMeta.reason.trim()
  ) {
    return false;
  }
  if (!auditDoc || typeof auditDoc !== 'object' || auditDoc.action !== 'approve_census') {
    return false;
  }
  const review = auditDoc.review;
  const approval = review?.censusApproval;
  if (
    !review ||
    review.month !== month ||
    review.revision !== officialMeta.approvalRevision ||
    !approval ||
    approval.policyVersion !== 3 ||
    !Array.isArray(approval.days) ||
    approval.days.length !== lastDayOfMonthNumber(month) ||
    !approval.dayTotals ||
    typeof approval.dayTotals !== 'object' ||
    Array.isArray(approval.dayTotals) ||
    approval.approvedAt !== officialMeta.savedAt ||
    approval.reason !== officialMeta.reason ||
    approval.approvedBy?.name !== officialMeta.approvedBy ||
    typeof approval.approvedBy?.uid !== 'string' ||
    !approval.approvedBy.uid.trim() ||
    approval.approvedBy.uid !== officialMeta.approvedByUid
  ) {
    return false;
  }
  const expectedDigest = canonicalDigest({
    policyVersion: 3,
    month,
    days: approval.days,
    dayTotals: approval.dayTotals,
    approvedByUid: officialMeta.approvedByUid,
  });
  if (expectedDigest !== officialMeta.version) return false;
  if (indexDays) {
    for (const approvedDay of approval.days) {
      const entry = indexDays[approvedDay.date];
      const expectedTotals = approval.dayTotals[approvedDay.date];
      if (
        !entry ||
        entry.dirty ||
        entry.state !== 'conforme' ||
        entry.revision !== approvedDay.revision ||
        entry.fingerprint !== approvedDay.fingerprint ||
        !expectedTotals ||
        Number(entry.eligible || 0) !== Number(expectedTotals.eligible) ||
        Number(entry.categorized || 0) !== Number(expectedTotals.categorized) ||
        Number(entry.review || 0) !== Number(expectedTotals.review) ||
        Number(entry.excluded || 0) !== Number(expectedTotals.excluded) ||
        !entry.approved ||
        entry.approved.approvedAt !== approval.approvedAt ||
        entry.approved.approvedBy !== approval.approvedBy.name ||
        entry.approved.approvedByUid !== approval.approvedBy.uid ||
        entry.approved.reason !== approval.reason ||
        entry.approved.approvalRevision !== officialMeta.approvalRevision ||
        entry.approved.fingerprint !== approvedDay.fingerprint
      ) {
        return false;
      }
    }
  }
  return true;
};

/** R12-07: Single-doc audit check used by `control` / `unchanged` projection paths on official v3 months. */
const verifyIndexOfficialAudit = async (hospital, month, index) => {
  if (!index?.official) return true;
  const approvalId = typeof index.official.approvalId === 'string' ? index.official.approvalId : '';
  if (!approvalId || !index.official.version) return false;
  const snap = await hospital
    .collection('cudyrVerifiedContexts')
    .doc(month)
    .collection('revisions')
    .doc(approvalId)
    .get();
  return Boolean(
    snap?.exists && isValidOfficialApprovalAuditDoc(snap.data(), index.official, month, index.days)
  );
};

/**
 * R9-10: Recomputes per-day approval eligibility and summary counts from verified unpacked day
 * payloads inside `approveCudyrMonthV3InTx` so corrupt index metadata (`approvable`, `categorized`,
 * etc.) can never force an invalid or inflated official close.
 */
const verifyApprovalDayPayloadsAgainstIndex = ({
  inputDays,
  indexDays,
  monthIssues,
  unpackedPayloads,
  captures,
  now,
  engine,
}) => {
  for (let i = 0; i < inputDays.length; i += 1) {
    const expected = inputDays[i];
    const payload = unpackedPayloads[i];
    const entry = expected ? indexDays?.[expected.date] : null;
    if (!expected || !payload || !entry) continue;
    const derived = engine.classifyCudyrDay({
      date: expected.date,
      rows: payload.rows || [],
      coverage: payload.coverage,
      archive: payload.archive,
      captures: captures || [],
      issues: [...(payload.issues || []), ...(monthIssues || [])],
      now,
    });
    if (!derived.approvable) {
      throw new HttpsError(
        'failed-precondition',
        `El día ${expected.date} no cumple los requisitos de cierre oficial según su revisión persistida.`
      );
    }
    // R18-03 & R19-01: Strict integer & boolean invariant equality on approval!
    if (
      !Number.isInteger(entry.eligible) ||
      !Number.isInteger(entry.categorized) ||
      !Number.isInteger(entry.review) ||
      !Number.isInteger(entry.excluded) ||
      entry.approvable !== true ||
      entry.needsEloisa !== false ||
      derived.eligible !== entry.eligible ||
      derived.categorized !== entry.categorized ||
      derived.review !== entry.review ||
      derived.review !== 0 ||
      derived.excluded !== entry.excluded ||
      derived.needsEloisa !== false ||
      derived.archiveState !== entry.archiveState ||
      derived.archiveState !== 'complete'
    ) {
      throw new HttpsError(
        'data-loss',
        `Inconsistencia entre el índice mensual y la revisión persistida para ${expected.date}; no se puede aprobar.`
      );
    }
  }
};

module.exports = {
  verifyCorrectionAuditChain,
  hasInvalidMultiPartCaptureGroups,
  verifyCaptureObservationsForDate,
  isValidOfficialApprovalAuditDoc,
  verifyIndexOfficialAudit,
  verifyApprovalDayPayloadsAgainstIndex,
};
