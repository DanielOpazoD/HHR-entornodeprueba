const { HttpsError } = require('firebase-functions/v2/https');
const { createHash } = require('node:crypto');
const { gzipSync, gunzipSync } = require('node:zlib');
const { addCalendarDays, isCalendarDay } = require('../hospitalCalendarDay');
const { dischargeKey, dischargeAuditKey } = require('./cudyrDischargeContract');
const { POLICY_V3, monthRef } = require('./cudyrMonthInvalidation');
const { buildDetailEvidence: buildDetailEvidenceCore } = require('./cudyrEvidenceIntegrity');
const {
  getAllDocs,
  observationEvidenceDigest,
  captureEvidenceDigest,
  correctionEvidenceDigest,
  auditEvidenceDigest,
  supplementEvidenceDigest,
  censusSourceEvidenceDigest,
  hydrateFullMonthEvidence,
} = require('./cudyrProjectionSources');

const MAX_DAY_COMPRESSED_BYTES = 512 * 1024;
const MAX_DAY_UNCOMPRESSED_BYTES = 4 * 1024 * 1024;
const CONTINUITY_ANCHOR_PATTERN =
  /Contexto recuperado entre los censos (\d{4}-\d{2}-\d{2}) y (\d{4}-\d{2}-\d{2})/;

/**
 * @param {string} message
 * @param {import('firebase-functions/v2/https').FunctionsErrorCode} [code]
 * @returns {never}
 */
const fail = (message, code = 'invalid-argument') => {
  throw new HttpsError(code, message);
};

const dayRevisionRef = (hospital, month, date, revision) =>
  monthRef(hospital, month).collection('days').doc(`${date}_r${revision}`);

const validDayApproval = entry => {
  if (!entry || entry.dirty || !entry.approved) return undefined;
  if (entry.approved.fingerprint && entry.approved.fingerprint !== entry.fingerprint) {
    return undefined;
  }
  if (
    typeof entry.approved.approvedAt !== 'string' ||
    !entry.approved.approvedAt ||
    typeof entry.approved.approvedBy !== 'string' ||
    !entry.approved.approvedBy.trim() ||
    typeof entry.approved.reason !== 'string' ||
    !entry.approved.reason.trim()
  ) {
    return undefined;
  }
  return {
    approvedAt: entry.approved.approvedAt,
    approvedBy: entry.approved.approvedBy,
    reason: entry.approved.reason,
  };
};

const VALID_DAY_STATES = new Set(['open', 'pending', 'conforme']);

const hasValidContentDigest = entry =>
  typeof entry?.contentDigest === 'string' && /^[a-f0-9]{64}$/.test(entry.contentDigest);

/** R16-04 & R18-05: Structural, state-consistency & arithmetic integrity check for persisted day summary counters. */
const hasValidDayCounters = entry =>
  Boolean(
    entry &&
    typeof entry === 'object' &&
    !Array.isArray(entry) &&
    VALID_DAY_STATES.has(entry.state) &&
    Number.isInteger(entry.revision) &&
    entry.revision >= 1 &&
    typeof entry.fingerprint === 'string' &&
    entry.fingerprint.length > 0 &&
    Number.isInteger(entry.eligible) &&
    entry.eligible >= 0 &&
    Number.isInteger(entry.categorized) &&
    entry.categorized >= 0 &&
    entry.categorized <= entry.eligible &&
    Number.isInteger(entry.review) &&
    entry.review >= 0 &&
    Number.isInteger(entry.excluded) &&
    entry.excluded >= 0 &&
    (entry.state !== 'conforme' ||
      (entry.review === 0 &&
        entry.approvable === true &&
        entry.needsEloisa === false &&
        entry.censusAccepted === true &&
        entry.archiveState === 'complete')) &&
    (entry.state !== 'open' ||
      (entry.approvable === false && entry.needsEloisa === false && entry.archiveState === 'open'))
  );

const canonicalJson = value => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value)
    .filter(k => value[k] !== undefined)
    .sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
};

/**
 * R25-02: O(1) cryptographic integrity digest over every summary field persisted in
 * `cudyrMonths/{month}.days[date]` so 1-call indicator reads detect unversioned counter/state
 * tampering without reading daily revision subcollection docs.
 */
const daySummaryDigest = (month, date, entry) =>
  createHash('sha256')
    .update(
      canonicalJson([
        'cudyr-v3-day-summary-v1',
        month,
        date,
        entry?.revision ?? null,
        entry?.fingerprint ?? '',
        entry?.state ?? '',
        entry?.archiveState ?? '',
        Boolean(entry?.censusAccepted),
        Boolean(entry?.approvable),
        Boolean(entry?.needsEloisa),
        entry?.eligible ?? null,
        entry?.categorized ?? null,
        entry?.review ?? null,
        entry?.excluded ?? null,
      ])
    )
    .digest('hex');

const hasValidSummaryDigest = (month, date, entry) =>
  typeof entry?.summaryDigest === 'string' &&
  /^[a-f0-9]{64}$/.test(entry.summaryDigest) &&
  entry.summaryDigest === daySummaryDigest(month, date, entry);

/**
 * @param {any} entry
 * @param {string} [month]
 * @param {string} [date]
 */
const isValidIndicatorDayEntry = (entry, month, date) =>
  hasValidContentDigest(entry) &&
  hasValidDayCounters(entry) &&
  (!month || !date || hasValidSummaryDigest(month, date, entry));

/**
 * R18-06, R19-05, R20-01, R20-03 & R25-02: Validates EVERY persisted key in `index.days` against `validMonthDates`.
 * @param {any} index
 * @param {Iterable<string>} validMonthDates
 * @param {string} [month]
 */
const assertValidMonthIndexDays = (index, validMonthDates, month) => {
  if (!index?.days || typeof index.days !== 'object' || Array.isArray(index.days)) return;
  const validSet = validMonthDates instanceof Set ? validMonthDates : new Set(validMonthDates);
  const resolvedMonth = month || (typeof index.month === 'string' ? index.month : '');
  for (const key of Object.keys(index.days)) {
    if (!validSet.has(key)) {
      fail(`Índice mensual CUDYR con fecha fuera de mes (${key}).`, 'data-loss');
    }
    const persisted = index.days[key];
    if (
      !persisted ||
      typeof persisted !== 'object' ||
      Array.isArray(persisted) ||
      !Number.isInteger(persisted.revision) ||
      persisted.revision < 1
    ) {
      fail(`Índice mensual CUDYR con entrada diaria inválida para ${key}.`, 'data-loss');
    }
    if (persisted.state === 'conforme' && !persisted.dirty && !hasValidDayCounters(persisted)) {
      fail(`Índice mensual CUDYR con contadores inconsistentes para ${key}.`, 'data-loss');
    }
    if (
      resolvedMonth &&
      persisted.state === 'conforme' &&
      !persisted.dirty &&
      persisted.summaryDigest !== undefined &&
      !hasValidSummaryDigest(resolvedMonth, key, persisted)
    ) {
      fail(`Índice mensual CUDYR con resumen diario alterado para ${key}.`, 'data-loss');
    }
  }
};

/**
 * R22-03, R22-04, R23-02, R23-03 & R23-04: When `liveIndexRev === baseIndexRevision`, the entire
 * persisted `index.days` map (exact bidirectional key set + every day counter/state/dirty/metadata)
 * MUST match the pre-tx snapshot byte-for-byte; any unversioned mutation fails closed with `data-loss`.
 */
const assertBaseIndexDaysIntact = (baseDays, liveDays) => {
  if (!baseDays && !liveDays) return;
  if (canonicalJson(baseDays || {}) !== canonicalJson(liveDays || {})) {
    fail('Índice mensual CUDYR alterado sin nueva revisión mensual.', 'data-loss');
  }
};

const isAlreadyExistsError = err => {
  if (!err || typeof err !== 'object') return false;
  const code = /** @type {any} */ (err).code;
  const msg = String(/** @type {any} */ (err).message || '');
  return (
    code === 6 ||
    code === 'already-exists' ||
    code === 'ALREADY_EXISTS' ||
    /ALREADY_EXISTS/i.test(msg)
  );
};

const publicDaySummary = (date, entry, stripApproval = false) => {
  const approved = stripApproval ? undefined : validDayApproval(entry);
  return {
    date,
    revision: entry.revision,
    fingerprint: entry.fingerprint,
    ...(entry.contentDigest ? { contentDigest: entry.contentDigest } : {}),
    ...(entry.summaryDigest ? { summaryDigest: entry.summaryDigest } : {}),
    state: entry.state,
    ...(entry.reason ? { reason: entry.reason } : {}),
    archiveState: entry.archiveState,
    censusAccepted: Boolean(entry.censusAccepted),
    approvable: Boolean(entry.approvable),
    needsEloisa: Boolean(entry.needsEloisa),
    eligible: Number(entry.eligible || 0),
    categorized: Number(entry.categorized || 0),
    review: Number(entry.review || 0),
    excluded: Number(entry.excluded || 0),
    ...(entry.dirty ? { dirty: true } : {}),
    ...(entry.state !== 'conforme' && entry.recordVersion
      ? { recordVersion: entry.recordVersion }
      : {}),
    ...(approved ? { approved } : {}),
  };
};

/**
 * @param {Record<string, any>} days
 * @param {boolean} [stripApproval]
 * @param {string[] | null} [allowedDates]
 */
const publicDaysMap = (days, stripApproval = false, allowedDates = null) => {
  const allowed = Array.isArray(allowedDates) ? new Set(allowedDates) : null;
  const result = {};
  for (const date of Object.keys(days || {}).sort()) {
    if (allowed && !allowed.has(date)) continue;
    result[date] = publicDaySummary(date, days[date], stripApproval);
  }
  return result;
};

const overlayDayCoverage = (coverage, entry, stripApproval = false) => {
  if (!coverage) return coverage;
  const { reconstructionApproval: _priorApproval, ...base } = coverage;
  const approved = stripApproval ? undefined : validDayApproval(entry);
  return {
    ...base,
    ...(entry?.state !== 'conforme' && entry?.recordVersion
      ? { recordVersion: entry.recordVersion }
      : {}),
    ...(approved ? { reconstructionApproval: approved } : {}),
  };
};

const partitionDatasetIssues = (issues, month) => {
  const dayIssuesByDate = new Map();
  const monthIssues = [];
  const prefix = `${month}-`;
  const datePattern = /\b(20\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))\b/g;

  for (const issue of [...new Set((issues || []).filter(Boolean))]) {
    const matchedDates = [];
    for (const match of String(issue).matchAll(datePattern)) {
      const candidate = match[1];
      if (candidate && candidate.startsWith(prefix) && isCalendarDay(candidate)) {
        matchedDates.push(candidate);
      }
    }
    if (matchedDates.length > 0) {
      for (const date of [...new Set(matchedDates)]) {
        const list = dayIssuesByDate.get(date) || [];
        list.push(issue);
        dayIssuesByDate.set(date, list);
      }
    } else {
      monthIssues.push(issue);
    }
  }

  return { dayIssuesByDate, monthIssues };
};

const packDayPayload = payload => {
  const json = JSON.stringify(payload);
  const rawBytes = Buffer.byteLength(json, 'utf8');
  if (rawBytes > MAX_DAY_UNCOMPRESSED_BYTES) {
    fail('Daily CUDYR projection exceeds uncompressed size budget.', 'resource-exhausted');
  }
  const packed = gzipSync(Buffer.from(json, 'utf8'));
  if (packed.length > MAX_DAY_COMPRESSED_BYTES) {
    fail('Daily CUDYR projection exceeds compressed size budget.', 'resource-exhausted');
  }
  return { packed, uncompressedBytes: rawBytes };
};

const unpackDayRevision = doc => {
  if (!doc || !doc.exists) return null;
  const data = doc.data();
  if (!data || data.policyVersion !== POLICY_V3 || data.encoding !== 'gzip-json') return null;
  const buffer = Buffer.isBuffer(data.payload)
    ? data.payload
    : data.payload instanceof Uint8Array
      ? Buffer.from(data.payload)
      : typeof data.payload === 'string'
        ? Buffer.from(data.payload, 'base64')
        : null;
  if (!buffer) return null;
  let payload;
  try {
    const json = gunzipSync(buffer).toString('utf8');
    payload = JSON.parse(json);
  } catch {
    return null;
  }
  // R8-12 & R9-16: Reject valid gzip-JSON with malformed payload shape or null/primitive elements
  // so mutable days self-heal and immutable conforme days fail closed with `data-loss`.
  if (
    !payload ||
    typeof payload !== 'object' ||
    Array.isArray(payload) ||
    !Array.isArray(payload.rows) ||
    !payload.rows.every(
      r =>
        r &&
        typeof r === 'object' &&
        !Array.isArray(r) &&
        typeof r.key === 'string' &&
        typeof r.date === 'string'
    ) ||
    !payload.coverage ||
    typeof payload.coverage !== 'object' ||
    Array.isArray(payload.coverage) ||
    !payload.archive ||
    typeof payload.archive !== 'object' ||
    Array.isArray(payload.archive) ||
    (payload.exclusions !== undefined &&
      (!Array.isArray(payload.exclusions) ||
        !payload.exclusions.every(e => e && typeof e === 'object' && !Array.isArray(e)))) ||
    (payload.issues !== undefined &&
      (!Array.isArray(payload.issues) || !payload.issues.every(i => typeof i === 'string'))) ||
    (payload.evidence !== undefined &&
      (!payload.evidence ||
        typeof payload.evidence !== 'object' ||
        Array.isArray(payload.evidence)))
  ) {
    return null;
  }
  return {
    date: data.date,
    revision: data.revision,
    fingerprint: data.fingerprint,
    materializedAt: data.materializedAt,
    payload,
  };
};

const normalizeDocKey = value =>
  String(value || '')
    .replace(/[.\s-]/g, '')
    .toUpperCase();

const selectDayEvidenceItems = ({ date, dayRows, observations, allCaptureObsById, captures }) => {
  const dayEpisodeIds = new Set(dayRows.map(r => r.clinicalEpisodeId).filter(Boolean));
  const dayDocKeys = new Set(dayRows.map(r => normalizeDocKey(r.rut)).filter(Boolean));
  const rowObsIds = new Set(dayRows.map(r => r.evaluation?.observationId).filter(Boolean));
  const nextDate = addCalendarDays(date, 1);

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
  const { matchingCaptures, matchingObs } = selectDayEvidenceItems(params);
  return (
    matchingCaptures.some(cap => Boolean(cap?._docIdMismatch)) ||
    matchingObs.some(obs => Boolean(obs?._docIdMismatch))
  );
};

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
}) => {
  const { dayEpisodeIds, matchingCaptures, matchingObs } = selectDayEvidenceItems({
    date,
    dayRows,
    observations,
    allCaptureObsById,
    captures,
  });
  const captureIds = [...new Set(matchingCaptures.map(cap => cap.id).filter(Boolean))].sort();
  const captureDigests = {};
  for (const cap of matchingCaptures) {
    if (cap?.id) captureDigests[cap.id] = captureEvidenceDigest(cap);
  }
  const dayObservations = matchingObs
    .map(obs => ({
      id: obs.id,
      lastVerifiedAt: obs.lastVerifiedAt || '',
      lastVerifiedRunId: obs.lastVerifiedRunId || '',
      digest: observationEvidenceDigest(obs),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));

  const correctionDigests = {};
  const requiredCorrAuditIds = [];
  for (const corr of corrections || []) {
    if (corr?.clinicalEpisodeId && dayEpisodeIds.has(corr.clinicalEpisodeId)) {
      correctionDigests[corr.clinicalEpisodeId] = correctionEvidenceDigest(corr);
      if (typeof corr.revision === 'number' && corr.revision >= 1 && corr.operationId) {
        requiredCorrAuditIds.push(dischargeAuditKey(corr.clinicalEpisodeId, corr.operationId));
      }
    }
  }

  const matchingAudit = dischargeAudit.filter(
    entry => entry.clinicalEpisodeId && dayEpisodeIds.has(entry.clinicalEpisodeId)
  );
  const correctionAuditIds = [
    ...new Set([...matchingAudit.map(entry => entry.id).filter(Boolean), ...requiredCorrAuditIds]),
  ].sort();
  const auditDigests = {};
  for (const entry of matchingAudit) {
    if (entry?.id) auditDigests[entry.id] = auditEvidenceDigest(entry);
  }

  const supplementById = new Map(supplements.filter(s => s?.id).map(s => [s.id, s]));
  const supplementIds = [
    ...new Set(
      [
        ...dayRows.map(r => r.monthlyEvidence?.reportId).filter(Boolean),
        ...supplements.map(s => s.id).filter(Boolean),
      ].filter(Boolean)
    ),
  ].sort();
  const supplementDigests = {};
  for (const sid of supplementIds) {
    const supp = supplementById.get(sid);
    if (supp) supplementDigests[sid] = supplementEvidenceDigest(supp);
  }

  const censusById = new Map(censusSources.filter(s => s?.id).map(s => [s.id, s]));
  const censusSourceIds = [
    ...new Set(
      [
        dayCoverage?.censusVerification?.reportId,
        ...(dayCoverage?.censusVerification?.reportIds || []),
        ...censusSources.filter(s => s.date === date).map(s => s.id),
      ].filter(Boolean)
    ),
  ].sort();
  const censusSourceDigests = {};
  for (const csid of censusSourceIds) {
    const cs = censusById.get(csid);
    if (cs) censusSourceDigests[csid] = censusSourceEvidenceDigest(cs);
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

/**
 * R3-03 & R4-01: Collects flanking anchor dates within the month for continuity-reconstructed,
 * `sin_censo`, `hhr_first_night_recovery`, and unlinked `eloisa_monthly_report` days so anchor
 * edits or exclusions automatically invalidate every dependent day.
 */
const collectDayDependsOnDates = ({ date, dayRows, dayCoverage, windowDates }) => {
  const deps = new Set();
  const windowSet = new Set(windowDates || []);
  const nextDate = addCalendarDays(date, 1);
  for (const row of dayRows || []) {
    if (row.contextSource === 'hhr_census_continuity') {
      for (const warning of row.warnings || []) {
        const match = CONTINUITY_ANCHOR_PATTERN.exec(String(warning));
        if (!match) continue;
        if (match[1] && match[1] !== date) deps.add(match[1]);
        if (match[2] && match[2] !== date) deps.add(match[2]);
      }
    } else if (row.contextSource === 'hhr_first_night_recovery') {
      if (row.authorityDate && row.authorityDate !== date && windowSet.has(row.authorityDate)) {
        deps.add(row.authorityDate);
      }
      if (windowSet.has(nextDate)) deps.add(nextDate);
    } else if (row.contextSource === 'eloisa_monthly_report') {
      if (windowSet.has(nextDate)) deps.add(nextDate);
    }
  }
  if (dayCoverage?.state === 'sin_censo' || Boolean(dayCoverage?.documentaryReconstruction)) {
    const centerMs = Date.parse(date);
    for (const candidate of windowDates || []) {
      if (candidate === date) continue;
      const diffDays = Math.abs(Date.parse(candidate) - centerMs) / 86400000;
      if (diffDays >= 1 && diffDays <= 6) deps.add(candidate);
    }
  }
  return [...deps].sort();
};

/**
 * R4-06: Expands `targetSet` to include any mutable day in `windowDates` that shares an episode
 * (`episodeKeys`) with a recalculating target day, so an earlier/later discharge added to D01
 * automatically re-evaluates sibling mutable days of the same episode.
 */
const expandMutableEpisodeTargets = (targetSet, windowDates, index) => {
  if (!index || !targetSet.size) return;
  let added = true;
  while (added) {
    added = false;
    const episodeSet = new Set();
    for (const date of targetSet) {
      for (const epKey of index.days?.[date]?.episodeKeys || []) episodeSet.add(epKey);
    }
    if (!episodeSet.size) break;
    for (const date of windowDates) {
      if (targetSet.has(date)) continue;
      const entry = index.days?.[date];
      if (!entry || entry.state === 'conforme') continue;
      if ((entry.episodeKeys || []).some(epKey => episodeSet.has(epKey))) {
        targetSet.add(date);
        added = true;
      }
    }
  }
};

const episodeKeysForRows = rows =>
  [
    ...new Set(
      rows
        .map(r => r.clinicalEpisodeId)
        .filter(Boolean)
        .map(dischargeKey)
    ),
  ].sort();

const unionEpisodeKeys = days => {
  const keys = new Set();
  for (const entry of Object.values(days || {})) {
    for (const key of entry.episodeKeys || []) keys.add(key);
  }
  return [...keys].sort();
};

const parseKnownDays = value => {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value))
    fail('Invalid knownDays parameter.');
  const keys = Object.keys(value);
  if (keys.length > 31) fail('Too many knownDays entries.');
  const result = {};
  for (const date of keys) {
    if (!isCalendarDay(date)) fail('Invalid date in knownDays.');
    const rev = value[date];
    if (!Number.isSafeInteger(rev) || rev < 0) fail('Invalid revision in knownDays.');
    result[date] = rev;
  }
  return result;
};

/**
 * P2-D, R3-05, R10-09, R11-08 & R11-15: Verifies revision, date binding, exclusions date, totals & fingerprint.
 * @param {any} unpacked
 * @param {number} expectedRevision
 * @param {string} expectedFingerprint
 * @param {any} engine
 * @param {string} [expectedDate]
 * @param {Record<string, any> | null} [expectedEntry]
 */
const verifyDayRevisionIntegrity = async (
  unpacked,
  expectedRevision,
  expectedFingerprint,
  engine,
  expectedDate = '',
  expectedEntry = null
) => {
  if (!unpacked) return false;
  if (unpacked.revision !== expectedRevision || unpacked.fingerprint !== expectedFingerprint) {
    return false;
  }
  if (expectedDate) {
    if (
      unpacked.date !== expectedDate ||
      unpacked.payload?.coverage?.date !== expectedDate ||
      unpacked.payload?.archive?.date !== expectedDate ||
      !(unpacked.payload?.rows || []).every(r => r?.date === expectedDate) ||
      !(unpacked.payload?.exclusions || []).every(e => e?.date === expectedDate)
    ) {
      return false;
    }
  }
  if (expectedEntry && engine?.cudyrReportTotals) {
    const totals = engine.cudyrReportTotals(unpacked.payload?.rows || []);
    // R17-07: Strict integer comparison (no `Number(null || 0)` coercion) so corrupted counters fail closed!
    if (
      !Number.isInteger(expectedEntry.eligible) ||
      !Number.isInteger(expectedEntry.categorized) ||
      !Number.isInteger(expectedEntry.review) ||
      !Number.isInteger(expectedEntry.excluded) ||
      totals.eligible !== expectedEntry.eligible ||
      totals.categorized !== expectedEntry.categorized ||
      totals.review !== expectedEntry.review ||
      totals.excluded !== expectedEntry.excluded
    ) {
      return false;
    }
  }
  const actualFingerprint = await engine.cudyrDayV3Fingerprint({
    date: unpacked.date,
    rows: unpacked.payload?.rows || [],
    coverage: unpacked.payload?.coverage,
    archive: unpacked.payload?.archive,
    exclusions: unpacked.payload?.exclusions || [],
    evidence: unpacked.payload?.evidence,
    issues: unpacked.payload?.issues || [],
    ...(unpacked.payload?.context !== undefined ? { context: unpacked.payload.context } : {}),
  });
  if (actualFingerprint !== expectedFingerprint) return false;
  if (
    expectedEntry &&
    hasValidContentDigest(expectedEntry) &&
    engine?.cudyrDayClientContentDigest
  ) {
    const actualDigest = await engine.cudyrDayClientContentDigest({
      date: unpacked.date,
      rows: unpacked.payload?.rows || [],
      coverage: unpacked.payload?.coverage,
      archive: unpacked.payload?.archive,
      exclusions: unpacked.payload?.exclusions || [],
      issues: unpacked.payload?.issues || [],
    });
    if (actualDigest !== expectedEntry.contentDigest) return false;
  }
  return true;
};

const verifyPayloadAlignment = async ({
  hospital,
  month,
  windowDates,
  publishedIndex,
  allPayloadsByDate,
  engine,
}) => {
  const mismatchedDates = [];
  for (const date of windowDates) {
    const entry = publishedIndex.days[date];
    if (!entry) continue;
    const item = allPayloadsByDate.get(date);
    if (!item || item.revision !== entry.revision || item.fingerprint !== entry.fingerprint) {
      mismatchedDates.push(date);
    }
  }
  if (!mismatchedDates.length) return;
  const refs = mismatchedDates.map(date =>
    dayRevisionRef(hospital, month, date, publishedIndex.days[date].revision)
  );
  const snaps = await getAllDocs(hospital, refs);
  for (let i = 0; i < mismatchedDates.length; i += 1) {
    const date = mismatchedDates[i];
    if (!date) continue;
    const entry = publishedIndex.days[date];
    const unpacked = unpackDayRevision(snaps[i]);
    const valid = await verifyDayRevisionIntegrity(
      unpacked,
      entry.revision,
      entry.fingerprint,
      engine,
      date,
      entry
    );
    if (!valid) {
      fail(
        `Inconsistencia entre el índice CUDYR y la revisión persistida para ${date}.`,
        'data-loss'
      );
    }
    allPayloadsByDate.set(date, unpacked);
  }
};

/**
 * @param {any} hospital
 * @param {string} month
 * @param {string} detail
 * @param {any[]} payloads
 * @param {string[]} baseMonthIssues
 * @param {any} [officialMeta]
 * @param {Record<string, any> | null} [indexDays]
 * @param {((rows: any[]) => any) | null} [cudyrReportTotals]
 */
const buildDetailEvidence = (
  hospital,
  month,
  detail,
  payloads,
  baseMonthIssues,
  officialMeta = null,
  indexDays = null,
  cudyrReportTotals = null
) =>
  buildDetailEvidenceCore(
    hospital,
    month,
    detail,
    payloads,
    baseMonthIssues,
    hydrateFullMonthEvidence,
    officialMeta,
    indexDays,
    cudyrReportTotals
  );

module.exports = {
  fail,
  dayRevisionRef,
  hasValidContentDigest,
  daySummaryDigest,
  hasValidSummaryDigest,
  hasValidDayCounters,
  isValidIndicatorDayEntry,
  assertBaseIndexDaysIntact,
  assertValidMonthIndexDays,
  isAlreadyExistsError,
  publicDaySummary,
  publicDaysMap,
  overlayDayCoverage,
  partitionDatasetIssues,
  packDayPayload,
  unpackDayRevision,
  normalizeDocKey,
  hasMismatchedDayEvidenceDocs,
  collectDayEvidenceRefs,
  collectDayDependsOnDates,
  expandMutableEpisodeTargets,
  episodeKeysForRows,
  unionEpisodeKeys,
  parseKnownDays,
  verifyDayRevisionIntegrity,
  verifyPayloadAlignment,
  buildDetailEvidence,
};
