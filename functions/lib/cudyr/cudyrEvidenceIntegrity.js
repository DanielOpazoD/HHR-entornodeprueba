const { FieldPath } = require('firebase-admin/firestore');
const { dischargeKey, dischargeAuditKey } = require('./cudyrDischargeContract');
const {
  hasMismatchedDocId,
  observationEvidenceDigest,
  captureEvidenceDigest,
  correctionEvidenceDigest,
  auditEvidenceDigest,
  supplementEvidenceDigest,
  censusSourceEvidenceDigest,
  txGetAllDocs,
  verifyBinaryHashSnap,
} = require('./cudyrEvidenceDigests');
const {
  verifyCorrectionAuditChain,
  hasInvalidMultiPartCaptureGroups,
  verifyCaptureObservationsForDate,
  isValidOfficialApprovalAuditDoc,
  verifyIndexOfficialAudit,
  verifyApprovalDayPayloadsAgainstIndex,
} = require('./cudyrEvidenceValidators');

const EPISODE_BATCH_SIZE = 30;
const DOCUMENTARY_CUDYR_SOURCE = 'Eloísa · informe mensual';
const MISSING_EVIDENCE_ISSUE = 'Evidencia de auditoría incompleta en Firebase; vuelva a consultar.';
const MISMATCHED_EVIDENCE_ISSUE =
  'Inconsistencia entre las revisiones CUDYR y la evidencia guardada en Firebase; vuelva a consultar.';

/**
 * R3-06, R4-03, R4-04, R5-04, R6-07, R6-08 & R11-05..08: Verifies existence, full canonical audit
 * digests, backing binary files, live discharge audit chain, and official approval binding.
 * @param {{
 *   hospital: any;
 *   dayPayloads: any[];
 *   readDocs: (refs: any[]) => Promise<any[]>;
 *   readQuery?: (q: any) => Promise<any>;
 *   month?: string;
 *   officialMeta?: any;
 *   indexDays?: Record<string, any> | null;
 *   cudyrReportTotals?: ((rows: any[]) => any) | null;
 * }} params
 */
const hydrateAndVerifyDayPayloadsEvidence = async ({
  hospital,
  dayPayloads,
  readDocs,
  readQuery = q => q.get(),
  month = '',
  officialMeta = null,
  indexDays = null,
  cudyrReportTotals = null,
}) => {
  const observationIds = new Set();
  const captureIds = new Set();
  const correctionEpisodeIds = new Set();
  const rowEpisodeIds = new Set();
  const auditIds = new Set();
  const supplementIds = new Set();
  const censusSourceIds = new Set();
  const contextEvidenceHashes = new Set();

  const expectedObsDigests = new Map();
  const expectedCapDigests = new Map();
  const expectedCorrDigests = new Map();
  const expectedAuditDigests = new Map();
  const expectedSuppDigests = new Map();
  const expectedCensusDigests = new Map();
  let mismatchCount = 0;

  const recordExpectedDigest = (map, id, digestValue) => {
    if (!id || !digestValue) return;
    const existing = map.get(id);
    if (existing && existing !== digestValue) {
      mismatchCount += 1;
    } else {
      map.set(id, digestValue);
    }
  };

  for (const payload of dayPayloads) {
    const ev = payload.evidence || {};
    for (const obs of ev.observations || []) {
      if (obs?.id) {
        observationIds.add(obs.id);
        recordExpectedDigest(expectedObsDigests, obs.id, obs.digest);
      }
    }
    for (const cid of ev.captureIds || []) captureIds.add(cid);
    for (const [cid, d] of Object.entries(ev.captureDigests || {})) {
      captureIds.add(cid);
      recordExpectedDigest(expectedCapDigests, cid, d);
    }
    for (const [ep, d] of Object.entries(ev.correctionDigests || {})) {
      correctionEpisodeIds.add(ep);
      recordExpectedDigest(expectedCorrDigests, ep, d);
    }
    for (const aid of ev.correctionAuditIds || []) auditIds.add(aid);
    for (const [aid, d] of Object.entries(ev.auditDigests || {})) {
      auditIds.add(aid);
      recordExpectedDigest(expectedAuditDigests, aid, d);
    }
    for (const sid of ev.supplementIds || []) supplementIds.add(sid);
    for (const [sid, d] of Object.entries(ev.supplementDigests || {})) {
      supplementIds.add(sid);
      recordExpectedDigest(expectedSuppDigests, sid, d);
    }
    for (const csid of ev.censusSourceIds || []) censusSourceIds.add(csid);
    for (const [csid, d] of Object.entries(ev.censusSourceDigests || {})) {
      censusSourceIds.add(csid);
      recordExpectedDigest(expectedCensusDigests, csid, d);
    }
    for (const ch of ev.contextEvidenceHashes || []) {
      if (ch) contextEvidenceHashes.add(ch);
    }
    for (const ch of payload.coverage?.documentaryReconstruction?.evidenceHashes || []) {
      if (ch) contextEvidenceHashes.add(ch);
    }
    if (payload.coverage?.censusVerification?.reportId) {
      censusSourceIds.add(payload.coverage.censusVerification.reportId);
    }
    for (const rid of payload.coverage?.censusVerification?.reportIds || []) {
      if (rid) censusSourceIds.add(rid);
    }
    for (const row of payload.rows || []) {
      if (row.clinicalEpisodeId) rowEpisodeIds.add(row.clinicalEpisodeId);
      if (row.evaluation?.observationId) observationIds.add(row.evaluation.observationId);
      if (row.correction?.clinicalEpisodeId)
        correctionEpisodeIds.add(row.correction.clinicalEpisodeId);
      if (row.monthlyEvidence?.reportId) supplementIds.add(row.monthlyEvidence.reportId);
      for (const ch of row.verifiedContext?.evidenceHashes || []) {
        if (ch) contextEvidenceHashes.add(ch);
      }
    }
  }

  const sortedObsIds = [...observationIds].sort();
  const sortedCapIds = [...captureIds].sort();
  const sortedCorrIds = [...correctionEpisodeIds].sort();
  const sortedAuditIds = [...auditIds].sort();
  const sortedSuppIds = [...supplementIds].sort();
  const sortedCensusIds = [...censusSourceIds].sort();
  const sortedContextHashes = [...contextEvidenceHashes].sort();

  const [obsSnaps, capSnaps, corrSnaps, auditSnaps, suppSnaps, censusSnaps, contextEvSnaps] =
    await Promise.all([
      readDocs(sortedObsIds.map(id => hospital.collection('cudyrHistory').doc(id))),
      readDocs(sortedCapIds.map(id => hospital.collection('cudyrCaptures').doc(id))),
      readDocs(
        sortedCorrIds.map(id =>
          hospital.collection('cudyrDischargeCorrections').doc(dischargeKey(id))
        )
      ),
      readDocs(sortedAuditIds.map(id => hospital.collection('cudyrDischargeAudit').doc(id))),
      readDocs(sortedSuppIds.map(id => hospital.collection('cudyrMonthlySupplements').doc(id))),
      readDocs(sortedCensusIds.map(id => hospital.collection('cudyrCensusSources').doc(id))),
      readDocs(sortedContextHashes.map(h => hospital.collection('cudyrContextEvidence').doc(h))),
    ]);

  let missingCount =
    obsSnaps.filter(s => !s?.exists).length +
    capSnaps.filter(s => !s?.exists).length +
    corrSnaps.filter(s => !s?.exists).length +
    auditSnaps.filter(s => !s?.exists).length +
    suppSnaps.filter(s => !s?.exists).length +
    censusSnaps.filter(s => !s?.exists).length;

  // R6-07: Verify every referenced `cudyrContextEvidence/{hash}` exists and matches sha256!
  contextEvSnaps.forEach((snap, idx) => {
    const check = verifyBinaryHashSnap(snap, sortedContextHashes[idx]);
    if (check.missing) missingCount += 1;
    if (check.mismatch) mismatchCount += 1;
  });

  const obsById = new Map();
  obsSnaps.forEach((snap, idx) => {
    if (snap?.exists) {
      const raw = snap.data() || {};
      const docId = sortedObsIds[idx];
      if (hasMismatchedDocId(raw, docId)) mismatchCount += 1;
      obsById.set(docId, { ...raw, id: docId });
    }
  });
  const capById = new Map();
  capSnaps.forEach((snap, idx) => {
    if (snap?.exists) {
      const raw = snap.data() || {};
      const docId = sortedCapIds[idx];
      if (hasMismatchedDocId(raw, docId)) mismatchCount += 1;
      capById.set(docId, { ...raw, id: docId });
    }
  });
  const corrByEpisode = new Map();
  corrSnaps.forEach((snap, idx) => {
    if (snap?.exists) corrByEpisode.set(sortedCorrIds[idx], snap.data());
  });
  const auditById = new Map();
  auditSnaps.forEach((snap, idx) => {
    if (snap?.exists) auditById.set(sortedAuditIds[idx], snap.data());
  });
  const suppById = new Map();
  suppSnaps.forEach((snap, idx) => {
    if (snap?.exists) suppById.set(sortedSuppIds[idx], snap.data());
  });
  const censusById = new Map();
  censusSnaps.forEach((snap, idx) => {
    if (snap?.exists) censusById.set(sortedCensusIds[idx], snap.data());
  });

  // R6-07: Verify every backing binary file in `cudyrSupplementFiles/{sha256}` for supplements
  // and legacy census sources exists and matches its declared sha256!
  const supplementFileHashes = new Set();
  for (const supp of suppById.values()) {
    if (supp?.file?.sha256) supplementFileHashes.add(supp.file.sha256);
  }
  for (const cs of censusById.values()) {
    if (cs?.fileHash) supplementFileHashes.add(cs.fileHash);
  }
  const sortedSuppFileHashes = [...supplementFileHashes].sort();
  // R7-08, R11-04, R12-05 & R13-04: Verify EVERY capture's observationIds are non-blank, unique,
  // match single-part AND multi-part (grouped by captureId + episode + date) cardinality, AND exist!
  const extraRequiredObsIds = new Set();
  for (const cap of capById.values()) {
    const obsList = Array.isArray(cap?.observationIds) ? cap.observationIds : [];
    const hasBlankObsId = obsList.some(oid => typeof oid !== 'string' || !oid.trim());
    const trimmedObs = obsList
      .filter(oid => typeof oid === 'string' && oid.trim())
      .map(o => o.trim());
    const validUniqueObs = new Set(trimmedObs);
    if (hasBlankObsId || validUniqueObs.size !== trimmedObs.length) {
      mismatchCount += 1;
    }
    if (
      cap?.capture?.status === 'observed' &&
      cap.capture.totalParts === 1 &&
      validUniqueObs.size !== Number(cap.capture.totalEvaluations || 0)
    ) {
      mismatchCount += 1;
    }
    for (const oid of validUniqueObs) {
      if (!obsById.has(oid) && !observationIds.has(oid)) {
        extraRequiredObsIds.add(oid);
      }
    }
  }
  if (hasInvalidMultiPartCaptureGroups([...capById.values()])) {
    mismatchCount += 1;
  }
  const extraRequiredAuditIds = new Set();
  for (const corr of corrByEpisode.values()) {
    // R12-06: Reject non-integer or <1 revisions instead of silently skipping!
    if (
      !Number.isSafeInteger(corr?.revision) ||
      corr.revision < 1 ||
      !corr.operationId ||
      !corr.clinicalEpisodeId
    ) {
      mismatchCount += 1;
    } else {
      const expectedAid = dischargeAuditKey(corr.clinicalEpisodeId, corr.operationId);
      if (!auditById.has(expectedAid) && !auditIds.has(expectedAid)) {
        extraRequiredAuditIds.add(expectedAid);
      }
    }
  }
  const sortedExtraObsIds = [...extraRequiredObsIds].sort();
  const sortedExtraAuditIds = [...extraRequiredAuditIds].sort();
  const sortedDischargeMarkerEps = [...new Set([...sortedCorrIds, ...rowEpisodeIds])].sort();
  const officialObj =
    officialMeta && typeof officialMeta === 'object'
      ? officialMeta
      : typeof officialMeta === 'string' && officialMeta
        ? { approvalId: officialMeta }
        : null;
  const officialApprovalId =
    typeof officialObj?.approvalId === 'string' ? officialObj.approvalId : '';
  const auditEpBatches = [];
  for (let i = 0; i < sortedDischargeMarkerEps.length; i += EPISODE_BATCH_SIZE) {
    auditEpBatches.push(sortedDischargeMarkerEps.slice(i, i + EPISODE_BATCH_SIZE));
  }
  const [
    fileSnaps,
    extraObsSnaps,
    extraAuditSnaps,
    dischargeVerSnaps,
    approvalAuditSnaps,
    liveAuditQuerySnaps,
  ] = await Promise.all([
    sortedSuppFileHashes.length
      ? readDocs(sortedSuppFileHashes.map(h => hospital.collection('cudyrSupplementFiles').doc(h)))
      : Promise.resolve([]),
    sortedExtraObsIds.length
      ? readDocs(sortedExtraObsIds.map(id => hospital.collection('cudyrHistory').doc(id)))
      : Promise.resolve([]),
    sortedExtraAuditIds.length
      ? readDocs(sortedExtraAuditIds.map(id => hospital.collection('cudyrDischargeAudit').doc(id)))
      : Promise.resolve([]),
    // R9-09 & R10-08: Cross-check `cudyrArchiveVersions/discharge-{key}` for EVERY episode in the
    // month so BOTH silent rollback AND deleting the current correction doc are caught!
    sortedDischargeMarkerEps.length
      ? readDocs(
          sortedDischargeMarkerEps.map(ep =>
            hospital.collection('cudyrArchiveVersions').doc(`discharge-${dischargeKey(ep)}`)
          )
        )
      : Promise.resolve([]),
    // R9-14, R10-10, R11-07 & R11-08: Verify official v3 approval audit doc exists AND matches `officialMeta` + `indexDays`!
    officialApprovalId && month
      ? readDocs([
          hospital
            .collection('cudyrVerifiedContexts')
            .doc(month)
            .collection('revisions')
            .doc(officialApprovalId),
        ])
      : Promise.resolve([]),
    // R11-05 & R11-06: Query ALL live `cudyrDischargeAudit` docs for month episodes so contradictory
    // or duplicate audit docs inserted after materialization are always caught!
    auditEpBatches.length
      ? Promise.all(
          auditEpBatches.map(ids =>
            readQuery(
              hospital
                .collection('cudyrDischargeAudit')
                .where('clinicalEpisodeId', 'in', ids)
                .orderBy(FieldPath.documentId())
            )
          )
        )
      : Promise.resolve([]),
  ]);
  let officialValid = true;
  if (officialObj && month) {
    if (!officialApprovalId || !approvalAuditSnaps[0]?.exists) {
      missingCount += 1;
      officialValid = false;
    } else if (
      !isValidOfficialApprovalAuditDoc(approvalAuditSnaps[0].data(), officialObj, month, indexDays)
    ) {
      mismatchCount += 1;
      officialValid = false;
    }
  }
  const payloadDates = new Set(dayPayloads.map(p => p?.coverage?.date).filter(Boolean));
  fileSnaps.forEach((snap, idx) => {
    const check = verifyBinaryHashSnap(snap, sortedSuppFileHashes[idx]);
    if (check.missing) missingCount += 1;
    if (check.mismatch) mismatchCount += 1;
  });
  // R8-05, R9-07 & R9-08: Missing capture observation -> missingCount++; restored observation on
  // a materialized date absent from `payload.evidence.observations` -> mismatchCount++; capture
  // listing an observation belonging to a DIFFERENT episode -> mismatchCount++!
  const extraObsById = new Map();
  extraObsSnaps.forEach((snap, idx) => {
    if (!snap?.exists) {
      missingCount += 1;
    } else {
      const obsData = snap.data() || {};
      const extraDocId = sortedExtraObsIds[idx];
      if (hasMismatchedDocId(obsData, extraDocId)) mismatchCount += 1;
      extraObsById.set(extraDocId, { ...obsData, id: extraDocId });
      if (obsData.censusDate && payloadDates.has(obsData.censusDate)) {
        mismatchCount += 1;
      }
    }
  });
  for (const cap of capById.values()) {
    const capEp = cap?.capture?.clinicalEpisodeId || '';
    if (!capEp) continue;
    for (const oid of Array.isArray(cap.observationIds) ? cap.observationIds : []) {
      const obs = obsById.get(oid) || extraObsById.get(oid);
      if (obs && obs.evaluation?.clinicalEpisodeId !== capEp) {
        mismatchCount += 1;
      }
    }
  }
  dischargeVerSnaps.forEach((snap, idx) => {
    const ep = sortedDischargeMarkerEps[idx];
    const corr = corrByEpisode.get(ep);
    if (!corr) {
      if (snap?.exists && snap.data()?.operation) missingCount += 1;
      return;
    }
    // R12-15: Every live discharge correction MUST have an intact marker matching episode & operation!
    if (!snap?.exists) {
      missingCount += 1;
      return;
    }
    const markerData = snap.data() || {};
    if (
      !corr.operationId ||
      markerData.clinicalEpisodeId !== ep ||
      markerData.operation !== dischargeAuditKey(ep, corr.operationId)
    ) {
      mismatchCount += 1;
    }
  });
  const allAuditsByDocId = new Map(auditById);
  extraAuditSnaps.forEach((snap, idx) => {
    if (!snap?.exists) {
      missingCount += 1;
    } else {
      allAuditsByDocId.set(sortedExtraAuditIds[idx], snap.data());
    }
  });
  for (const querySnap of liveAuditQuerySnaps) {
    for (const doc of querySnap?.docs || []) {
      const docData = doc.data();
      if (!allAuditsByDocId.has(doc.id)) {
        allAuditsByDocId.set(doc.id, docData);
      }
    }
  }

  // R8-06, R11-05 & R11-06: Verify correction-to-latest-audit content agreement, docId==id binding,
  // no duplicate IDs/revisions, AND unbroken audit revision chain 1..R!
  const auditChain = verifyCorrectionAuditChain(corrByEpisode, allAuditsByDocId);
  missingCount += auditChain.missingCount;
  mismatchCount += auditChain.mismatchCount;

  for (const [id, expected] of expectedObsDigests) {
    const doc = obsById.get(id);
    if (doc && observationEvidenceDigest(doc) !== expected) mismatchCount += 1;
  }
  for (const [id, expected] of expectedCapDigests) {
    const doc = capById.get(id);
    if (doc && captureEvidenceDigest(doc) !== expected) mismatchCount += 1;
  }
  for (const [ep, expected] of expectedCorrDigests) {
    const doc = corrByEpisode.get(ep);
    if (doc && correctionEvidenceDigest(doc) !== expected) mismatchCount += 1;
  }
  for (const [id, expected] of expectedAuditDigests) {
    const doc = auditById.get(id);
    if (doc && auditEvidenceDigest(doc) !== expected) mismatchCount += 1;
  }
  for (const [id, expected] of expectedSuppDigests) {
    const doc = suppById.get(id);
    if (doc && (doc.bytesVerified === false || supplementEvidenceDigest(doc) !== expected)) {
      mismatchCount += 1;
    }
  }
  for (const [id, expected] of expectedCensusDigests) {
    const doc = censusById.get(id);
    if (doc && (doc.bytesVerified === false || censusSourceEvidenceDigest(doc) !== expected)) {
      mismatchCount += 1;
    }
  }

  for (const payload of dayPayloads) {
    // R11-08: Verify index day totals agree with unpacked payload rows when `indexDays` is supplied.
    if (indexDays && cudyrReportTotals && payload?.coverage?.date) {
      const idxEntry = indexDays[payload.coverage.date];
      if (idxEntry) {
        const totals = cudyrReportTotals(payload.rows || []);
        if (
          totals.eligible !== Number(idxEntry.eligible || 0) ||
          totals.categorized !== Number(idxEntry.categorized || 0) ||
          totals.review !== Number(idxEntry.review || 0) ||
          totals.excluded !== Number(idxEntry.excluded || 0)
        ) {
          mismatchCount += 1;
        }
      }
    }
    for (const row of payload.rows || []) {
      const obsId = row.evaluation?.observationId;
      if (obsId) {
        const obs = obsById.get(obsId);
        if (obs) {
          const ev = obs.evaluation || {};
          if (
            ev.isDeleted === true ||
            ev.category !== row.evaluation.category ||
            (row.clinicalEpisodeId && ev.clinicalEpisodeId !== row.clinicalEpisodeId) ||
            (row.evaluation.sourceEvaluationId &&
              (ev.sourceEvaluationId || '') !== row.evaluation.sourceEvaluationId) ||
            (row.evaluation.recordedAt && (ev.recordedAt || '') !== row.evaluation.recordedAt)
          ) {
            mismatchCount += 1;
          }
        }
      }
      const corrEp = row.correction?.clinicalEpisodeId;
      if (corrEp) {
        const corr = corrByEpisode.get(corrEp);
        if (
          corr &&
          (corr.clinicalEpisodeId !== corrEp ||
            (typeof row.correction.revision === 'number' &&
              corr.revision !== row.correction.revision))
        ) {
          mismatchCount += 1;
        }
      }
      const suppId = row.monthlyEvidence?.reportId;
      if (suppId) {
        const supp = suppById.get(suppId);
        if (supp) {
          if (supp.bytesVerified === false) {
            mismatchCount += 1;
          } else if (
            row.monthlyEvidence.state === 'found' &&
            typeof row.monthlyEvidence.sourceRow === 'number' &&
            row.monthlyEvidence.sourceDate
          ) {
            const patient = supp.report?.patients?.find(
              p => p.sourceRow === row.monthlyEvidence.sourceRow
            );
            const cell = patient?.days?.find(d => d.sourceDate === row.monthlyEvidence.sourceDate);
            if (
              !cell ||
              !cell.category ||
              (row.evaluation?.source === DOCUMENTARY_CUDYR_SOURCE &&
                cell.category !== row.evaluation.category)
            ) {
              mismatchCount += 1;
            }
          }
        }
      }
    }
  }

  // R13-05: Return normalized `obsById` / `capById` entries (preserving Firestore doc IDs!)
  // so multi-month client merges never collapse observations/captures with omitted internal `id`.
  const monthPrefix = month ? `${month}-` : '';
  return {
    observations: [...obsById.values()].filter(
      obs => !monthPrefix || String(obs.censusDate || '').startsWith(monthPrefix)
    ),
    captures: [...capById.values()],
    corrections: corrSnaps.filter(s => s?.exists).map(s => s.data()),
    dischargeAudit: auditSnaps
      .filter(s => s?.exists)
      .map(s => {
        const { request: _request, correction: _correction, ...entry } = s.data();
        return entry;
      }),
    missingCount,
    mismatchCount,
    officialValid,
  };
};

/**
 * Hydrates full evidence arrays and sets fail-closed `readIncomplete` on missing/mismatched docs.
 * @param {any} hospital
 * @param {string} month
 * @param {string} detail
 * @param {any[]} orderedPayloads
 * @param {string[]} baseMonthIssues
 * @param {any} hydrateFullMonthEvidence
 * @param {any} [officialMeta]
 * @param {Record<string, any> | null} [indexDays]
 * @param {((rows: any[]) => any) | null} [cudyrReportTotals]
 */
const buildDetailEvidence = async (
  hospital,
  month,
  detail,
  orderedPayloads,
  baseMonthIssues,
  hydrateFullMonthEvidence,
  officialMeta = null,
  indexDays = null,
  cudyrReportTotals = null
) => {
  if (detail !== 'full') {
    return {
      fullEvidence: undefined,
      monthIssues: baseMonthIssues,
      readIncomplete: false,
      officialValid: true,
    };
  }
  const hydrated = await hydrateFullMonthEvidence(
    hospital,
    orderedPayloads,
    month,
    officialMeta,
    indexDays,
    cudyrReportTotals
  );
  const missing = hydrated.missingCount > 0;
  const mismatched = hydrated.mismatchCount > 0;
  const incomplete = missing || mismatched;
  const monthIssues = incomplete
    ? [
        ...new Set([
          ...baseMonthIssues,
          ...(missing ? [MISSING_EVIDENCE_ISSUE] : []),
          ...(mismatched ? [MISMATCHED_EVIDENCE_ISSUE] : []),
        ]),
      ]
    : baseMonthIssues;
  return {
    fullEvidence: {
      observations: hydrated.observations,
      captures: hydrated.captures,
      corrections: hydrated.corrections,
      dischargeAudit: hydrated.dischargeAudit,
    },
    monthIssues,
    readIncomplete: incomplete,
    officialValid: hydrated.officialValid !== false,
  };
};

module.exports = {
  hasMismatchedDocId,
  observationEvidenceDigest,
  captureEvidenceDigest,
  correctionEvidenceDigest,
  auditEvidenceDigest,
  supplementEvidenceDigest,
  censusSourceEvidenceDigest,
  txGetAllDocs,
  verifyCorrectionAuditChain,
  verifyCaptureObservationsForDate,
  verifyApprovalDayPayloadsAgainstIndex,
  isValidOfficialApprovalAuditDoc,
  verifyIndexOfficialAudit,
  hydrateAndVerifyDayPayloadsEvidence,
  buildDetailEvidence,
  MISMATCHED_EVIDENCE_ISSUE,
};
