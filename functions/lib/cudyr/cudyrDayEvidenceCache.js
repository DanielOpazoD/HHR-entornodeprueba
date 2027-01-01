const { addCalendarDays } = require('../hospitalCalendarDay');
const { dischargeAuditKey } = require('./cudyrDischargeContract');
const {
  observationEvidenceDigest,
  captureEvidenceDigest,
  correctionEvidenceDigest,
  auditEvidenceDigest,
  supplementEvidenceDigest,
  censusSourceEvidenceDigest,
} = require('./cudyrProjectionSources');

const normalizeDocKey = value =>
  String(value || '')
    .replace(/[.\s-]/g, '')
    .toUpperCase();

/** Coordinates concurrent first-time cold materializations of the same month in one instance. */
const inFlightColdMaterializations = new Map();

/**
 * Returns `{ waited: true }` if another call in this instance is already cold-materializing
 * `coldKey` (after awaiting it), or `{ waited: false, release }` after claiming the slot.
 * @param {string | null} coldKey
 * @param {boolean} alreadyWaited
 */
const acquireColdMaterializationSlot = async (coldKey, alreadyWaited) => {
  if (!coldKey) return { waited: false, release: null };
  if (!alreadyWaited) {
    const existing = inFlightColdMaterializations.get(coldKey);
    if (existing) {
      await existing;
      return { waited: true, release: null };
    }
  }
  if (inFlightColdMaterializations.has(coldKey)) return { waited: false, release: null };
  let finish = () => {};
  const flight = new Promise(resolve => {
    finish = () => resolve(undefined);
  });
  inFlightColdMaterializations.set(coldKey, flight);
  return {
    waited: false,
    release: () => {
      if (inFlightColdMaterializations.get(coldKey) === flight) {
        inFlightColdMaterializations.delete(coldKey);
      }
      finish();
    },
  };
};

const pushToMapList = (map, key, item) => {
  let list = map.get(key);
  if (!list) {
    list = [];
    map.set(key, list);
  }
  list.push(item);
};

/**
 * Per-pass evidence index & memoized SHA-256 digest cache for `prepareCandidateDayPayloads`.
 * Eliminates 31× redundant canonical digest re-hashing of immutable supplements, captures,
 * observations, corrections, audits, and census sources across all days in a month.
 * @param {{
 *   observations?: any[];
 *   allCaptureObsById?: Map<string, any> | null;
 *   captures?: any[];
 *   corrections?: any[];
 *   dischargeAudit?: any[];
 *   supplements?: any[];
 *   censusSources?: any[];
 * }} params
 */
const createDayEvidenceCache = ({
  observations = [],
  allCaptureObsById = null,
  captures = [],
  corrections = [],
  dischargeAudit = [],
  supplements = [],
  censusSources = [],
}) => {
  const capturesByDate = new Map();
  const capturesByEpisode = new Map();
  const noEpisodeCapturesByPrevDate = new Map();
  let hasMultiPartCaptures = false;
  for (const cap of captures) {
    if (!cap) continue;
    if (Number(cap.capture?.totalParts || 0) > 1) hasMultiPartCaptures = true;
    if (cap.censusDate) pushToMapList(capturesByDate, cap.censusDate, cap);
    const ep = cap.capture?.clinicalEpisodeId || '';
    if (ep) {
      pushToMapList(capturesByEpisode, ep, cap);
    } else if (cap.censusDate) {
      pushToMapList(noEpisodeCapturesByPrevDate, addCalendarDays(cap.censusDate, -1), cap);
    }
  }

  const realObsById = new Map();
  for (const obs of observations) {
    if (obs?.id && !obs._fromDailyRecord) realObsById.set(obs.id, obs);
  }
  const realObsByDate = new Map();
  const movementObsByEpisode = new Map();
  for (const obs of realObsById.values()) {
    if (obs.censusDate) pushToMapList(realObsByDate, obs.censusDate, obs);
    const ep = obs.evaluation?.clinicalEpisodeId;
    if (
      ep &&
      (obs.captureContexts || []).some(
        ctx =>
          ctx?.clinicalEpisodeId === ep && ['discharges', 'transfers', 'cma'].includes(ctx.section)
      )
    ) {
      pushToMapList(movementObsByEpisode, ep, obs);
    }
  }

  const correctionsByEpisode = new Map();
  for (const corr of corrections) {
    if (corr?.clinicalEpisodeId) pushToMapList(correctionsByEpisode, corr.clinicalEpisodeId, corr);
  }
  const auditsByEpisode = new Map();
  for (const entry of dischargeAudit) {
    if (entry?.clinicalEpisodeId) pushToMapList(auditsByEpisode, entry.clinicalEpisodeId, entry);
  }

  const supplementById = new Map(supplements.filter(s => s?.id).map(s => [s.id, s]));
  const baseSupplementIds = [...supplementById.keys()].sort();
  const censusById = new Map(censusSources.filter(s => s?.id).map(s => [s.id, s]));
  const censusIdsByDate = new Map();
  for (const cs of censusSources) {
    if (cs?.date && cs.id) pushToMapList(censusIdsByDate, cs.date, cs.id);
  }

  const makeMemo = (keyFn, digestFn) => {
    const memo = new Map();
    return item => {
      const k = keyFn(item);
      let cached = memo.get(k);
      if (cached === undefined) {
        cached = digestFn(item);
        memo.set(k, cached);
      }
      return cached;
    };
  };

  const getSupplementDigest = makeMemo(s => s.id, supplementEvidenceDigest);
  for (const supp of supplementById.values()) getSupplementDigest(supp);

  return {
    capturesByDate,
    capturesByEpisode,
    noEpisodeCapturesByPrevDate,
    hasMultiPartCaptures,
    realObsById,
    realObsByDate,
    movementObsByEpisode,
    allCaptureObsById,
    correctionsByEpisode,
    auditsByEpisode,
    supplementById,
    baseSupplementIds,
    censusById,
    censusIdsByDate,
    captureInvalidMemo: new Map(),
    getCaptureDigest: makeMemo(c => c.id, captureEvidenceDigest),
    getObservationDigest: makeMemo(o => o.id, observationEvidenceDigest),
    getCorrectionDigest: makeMemo(c => c.clinicalEpisodeId, correctionEvidenceDigest),
    getAuditDigest: makeMemo(e => e.id, auditEvidenceDigest),
    getSupplementDigest,
    getCensusDigest: makeMemo(cs => cs.id, censusSourceEvidenceDigest),
  };
};

/**
 * @param {{
 *   date: string;
 *   dayRows: any[];
 *   observations: any[];
 *   allCaptureObsById: Map<string, any> | null;
 *   captures: any[];
 *   evidenceCache?: any;
 * }} params
 */
const selectDayEvidenceItems = ({
  date,
  dayRows,
  observations,
  allCaptureObsById,
  captures,
  evidenceCache = null,
}) => {
  const dayEpisodeIds = new Set(dayRows.map(r => r.clinicalEpisodeId).filter(Boolean));
  const dayDocKeys = new Set(dayRows.map(r => normalizeDocKey(r.rut)).filter(Boolean));
  const rowObsIds = new Set(dayRows.map(r => r.evaluation?.observationId).filter(Boolean));
  const nextDate = addCalendarDays(date, 1);

  if (evidenceCache) {
    const capSet = new Set();
    for (const cap of evidenceCache.capturesByDate.get(date) || []) capSet.add(cap);
    for (const ep of dayEpisodeIds) {
      for (const cap of evidenceCache.capturesByEpisode.get(ep) || []) capSet.add(cap);
    }
    const matchingCaptures = [...capSet];
    const captureObsIds = new Set();
    for (const cap of matchingCaptures) {
      for (const oid of Array.isArray(cap?.observationIds) ? cap.observationIds : []) {
        if (oid) captureObsIds.add(oid);
      }
    }

    const matchingObsMap = new Map();
    for (const obs of evidenceCache.realObsByDate.get(date) || []) {
      matchingObsMap.set(obs.id, obs);
    }
    for (const oid of rowObsIds) {
      const obs = evidenceCache.realObsById.get(oid);
      if (obs) matchingObsMap.set(obs.id, obs);
    }
    const fallbackObs = evidenceCache.allCaptureObsById || allCaptureObsById;
    for (const oid of captureObsIds) {
      const obs = evidenceCache.realObsById.get(oid) || fallbackObs?.get(oid);
      if (obs?.id && !obs._fromDailyRecord) matchingObsMap.set(obs.id, obs);
    }
    for (const ep of dayEpisodeIds) {
      for (const obs of evidenceCache.movementObsByEpisode.get(ep) || []) {
        matchingObsMap.set(obs.id, obs);
      }
    }
    for (const obs of evidenceCache.realObsByDate.get(nextDate) || []) {
      if (
        (obs.evaluation?.clinicalEpisodeId &&
          dayEpisodeIds.has(obs.evaluation.clinicalEpisodeId)) ||
        (obs.captureContexts || []).some(
          ctx => ctx?.rut && dayDocKeys.has(normalizeDocKey(ctx.rut))
        )
      ) {
        matchingObsMap.set(obs.id, obs);
      }
    }
    return { dayEpisodeIds, matchingCaptures, matchingObs: [...matchingObsMap.values()] };
  }

  const matchingCaptures = captures.filter(
    cap =>
      cap.censusDate === date ||
      (cap.capture?.clinicalEpisodeId && dayEpisodeIds.has(cap.capture.clinicalEpisodeId))
  );
  const captureObsIds = new Set();
  for (const cap of matchingCaptures) {
    for (const oid of Array.isArray(cap?.observationIds) ? cap.observationIds : []) {
      if (oid) captureObsIds.add(oid);
    }
  }

  // R4-04, R5-05, R8-03, R10-06 & R15-03: Capture ALL real observations for `date`, next-day
  // attribution (including D+1 matched ONLY by RUT!), AND any observation referenced by
  // `matchingCaptures[*].observationIds`. Skip synthetic `_fromDailyRecord` projections.
  const obsMap = new Map();
  for (const obs of observations) {
    if (obs?.id && !obs._fromDailyRecord) obsMap.set(obs.id, obs);
  }
  if (allCaptureObsById) {
    for (const oid of captureObsIds) {
      const obs = allCaptureObsById.get(oid);
      if (obs?.id && !obs._fromDailyRecord && !obsMap.has(obs.id)) obsMap.set(obs.id, obs);
    }
  }
  const matchingObs = [...obsMap.values()].filter(
    obs =>
      obs.censusDate === date ||
      rowObsIds.has(obs.id) ||
      captureObsIds.has(obs.id) ||
      // R11-03: Any real observation carrying a movement context (discharge/transfer/cma) for an
      // episode on `date` — including across month boundaries (`nextMonthDay`) — is determinant evidence!
      (obs.evaluation?.clinicalEpisodeId &&
        dayEpisodeIds.has(obs.evaluation.clinicalEpisodeId) &&
        (obs.captureContexts || []).some(
          ctx =>
            ctx?.clinicalEpisodeId === obs.evaluation.clinicalEpisodeId &&
            ['discharges', 'transfers', 'cma'].includes(ctx.section)
        )) ||
      (obs.censusDate === nextDate &&
        ((obs.evaluation?.clinicalEpisodeId &&
          dayEpisodeIds.has(obs.evaluation.clinicalEpisodeId)) ||
          (obs.captureContexts || []).some(
            ctx => ctx?.rut && dayDocKeys.has(normalizeDocKey(ctx.rut))
          )))
  );
  return { dayEpisodeIds, matchingCaptures, matchingObs };
};

/** R15-03: Checks `_docIdMismatch` across the EXACT same observation & capture universe bound by `collectDayEvidenceRefs`. */
const hasMismatchedDayEvidenceDocs = params => {
  const { matchingCaptures, matchingObs } = params.selectedItems || selectDayEvidenceItems(params);
  return (
    matchingCaptures.some(cap => Boolean(cap?._docIdMismatch)) ||
    matchingObs.some(obs => Boolean(obs?._docIdMismatch))
  );
};

/**
 * @param {{
 *   date: string;
 *   dayRows: any[];
 *   dayCoverage: any;
 *   observations: any[];
 *   allCaptureObsById: Map<string, any> | null;
 *   captures: any[];
 *   corrections: any[];
 *   dischargeAudit: any[];
 *   supplements: any[];
 *   censusSources: any[];
 *   reviews: any[];
 *   evidenceCache?: any;
 *   selectedItems?: any;
 * }} params
 */
const collectDayEvidenceRefs = ({
  date,
  dayRows,
  dayCoverage,
  observations,
  allCaptureObsById,
  captures,
  corrections,
  dischargeAudit,
  supplements,
  censusSources,
  reviews,
  evidenceCache = null,
  selectedItems = null,
}) => {
  const { dayEpisodeIds, matchingCaptures, matchingObs } =
    selectedItems ||
    selectDayEvidenceItems({
      date,
      dayRows,
      observations,
      allCaptureObsById,
      captures,
      evidenceCache,
    });
  const getCapDigest = evidenceCache ? evidenceCache.getCaptureDigest : captureEvidenceDigest;
  const getObsDigest = evidenceCache
    ? evidenceCache.getObservationDigest
    : observationEvidenceDigest;
  const getCorrDigest = evidenceCache
    ? evidenceCache.getCorrectionDigest
    : correctionEvidenceDigest;
  const getAudDigest = evidenceCache ? evidenceCache.getAuditDigest : auditEvidenceDigest;
  const getSuppDigest = evidenceCache
    ? evidenceCache.getSupplementDigest
    : supplementEvidenceDigest;
  const getCenDigest = evidenceCache ? evidenceCache.getCensusDigest : censusSourceEvidenceDigest;

  const captureIds = [...new Set(matchingCaptures.map(cap => cap.id).filter(Boolean))].sort();
  const captureDigests = {};
  for (const cap of matchingCaptures) {
    if (cap?.id) captureDigests[cap.id] = getCapDigest(cap);
  }
  const dayObservations = matchingObs
    .map(obs => ({
      id: obs.id,
      lastVerifiedAt: obs.lastVerifiedAt || '',
      lastVerifiedRunId: obs.lastVerifiedRunId || '',
      digest: getObsDigest(obs),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));

  const correctionDigests = {};
  const requiredCorrAuditIds = [];
  const matchingCorrections = evidenceCache
    ? [...dayEpisodeIds].flatMap(ep => evidenceCache.correctionsByEpisode.get(ep) || [])
    : (corrections || []).filter(
        corr => corr?.clinicalEpisodeId && dayEpisodeIds.has(corr.clinicalEpisodeId)
      );
  for (const corr of matchingCorrections) {
    correctionDigests[corr.clinicalEpisodeId] = getCorrDigest(corr);
    if (typeof corr.revision === 'number' && corr.revision >= 1 && corr.operationId) {
      requiredCorrAuditIds.push(dischargeAuditKey(corr.clinicalEpisodeId, corr.operationId));
    }
  }

  const matchingAudit = evidenceCache
    ? [...dayEpisodeIds].flatMap(ep => evidenceCache.auditsByEpisode.get(ep) || [])
    : dischargeAudit.filter(
        entry => entry.clinicalEpisodeId && dayEpisodeIds.has(entry.clinicalEpisodeId)
      );
  const correctionAuditIds = [
    ...new Set([...matchingAudit.map(entry => entry.id).filter(Boolean), ...requiredCorrAuditIds]),
  ].sort();
  const auditDigests = {};
  for (const entry of matchingAudit) {
    if (entry?.id) auditDigests[entry.id] = getAudDigest(entry);
  }

  const supplementById = evidenceCache
    ? evidenceCache.supplementById
    : new Map(supplements.filter(s => s?.id).map(s => [s.id, s]));
  const extraRowSuppIds = dayRows
    .map(r => r.monthlyEvidence?.reportId)
    .filter(sid => Boolean(sid) && !(evidenceCache && evidenceCache.supplementById.has(sid)));
  const supplementIds =
    evidenceCache && extraRowSuppIds.length === 0
      ? [...evidenceCache.baseSupplementIds]
      : [
          ...new Set([
            ...dayRows.map(r => r.monthlyEvidence?.reportId).filter(Boolean),
            ...(evidenceCache
              ? evidenceCache.baseSupplementIds
              : supplements.map(s => s.id).filter(Boolean)),
          ]),
        ].sort();
  const supplementDigests = {};
  for (const sid of supplementIds) {
    const supp = supplementById.get(sid);
    if (supp) supplementDigests[sid] = getSuppDigest(supp);
  }

  const censusById = evidenceCache
    ? evidenceCache.censusById
    : new Map(censusSources.filter(s => s?.id).map(s => [s.id, s]));
  const censusSourceIds = [
    ...new Set(
      [
        dayCoverage?.censusVerification?.reportId,
        ...(dayCoverage?.censusVerification?.reportIds || []),
        ...(evidenceCache
          ? evidenceCache.censusIdsByDate.get(date) || []
          : censusSources.filter(s => s.date === date).map(s => s.id)),
      ].filter(Boolean)
    ),
  ].sort();
  const censusSourceDigests = {};
  for (const csid of censusSourceIds) {
    const cs = censusById.get(csid);
    if (cs) censusSourceDigests[csid] = getCenDigest(cs);
  }

  const reviewRevision = reviews[0]?.revision;
  const contextEvidenceHashes = [
    ...new Set(
      [
        ...(dayCoverage?.documentaryReconstruction?.evidenceHashes || []),
        ...dayRows.flatMap(r => r.verifiedContext?.evidenceHashes || []),
        ...(reviews || []).flatMap(rev => [
          ...(rev.entries || []).filter(e => e.date === date).flatMap(e => e.evidenceHashes || []),
          ...(rev.reconstructedDays || [])
            .filter(d => d.date === date)
            .flatMap(d => d.evidenceHashes || []),
        ]),
      ].filter(Boolean)
    ),
  ].sort();
  return {
    observations: dayObservations,
    captureIds,
    captureDigests,
    ...(Object.keys(correctionDigests).length ? { correctionDigests } : {}),
    correctionAuditIds,
    ...(Object.keys(auditDigests).length ? { auditDigests } : {}),
    supplementIds,
    ...(Object.keys(supplementDigests).length ? { supplementDigests } : {}),
    censusSourceIds,
    ...(Object.keys(censusSourceDigests).length ? { censusSourceDigests } : {}),
    ...(contextEvidenceHashes.length ? { contextEvidenceHashes } : {}),
    ...(typeof reviewRevision === 'number' ? { reviewRevision } : {}),
  };
};

module.exports = {
  normalizeDocKey,
  acquireColdMaterializationSlot,
  createDayEvidenceCache,
  selectDayEvidenceItems,
  hasMismatchedDayEvidenceDocs,
  collectDayEvidenceRefs,
};
