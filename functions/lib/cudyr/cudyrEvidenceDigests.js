const { canonicalDigest, digest } = require('./cudyrSupplementContract');

const GET_ALL_CHUNK_SIZE = 100;

/**
 * Canonical content digests for all 6 evidence collections covering EVERY clinically relevant
 * and audit-exported field (excluding only volatile verification metadata `lastVerifiedAt` /
 * `lastVerifiedRunId`), shared verbatim between `collectDayEvidenceRefs` and
 * `hydrateAndVerifyDayPayloadsEvidence`.
 */
const observationEvidenceDigest = obs =>
  canonicalDigest({
    id: obs?.id || '',
    censusDate: obs?.censusDate || '',
    captureCensusDate: obs?.captureCensusDate || '',
    firstCapturedAt: obs?.firstCapturedAt || '',
    firstCapturedBy: obs?.firstCapturedBy || '',
    firstCaptureRunId: obs?.firstCaptureRunId || '',
    eventKey: obs?.eventKey || '',
    evaluation: obs?.evaluation ?? null,
    captureContexts: obs?.captureContexts || [],
  });

const captureEvidenceDigest = cap =>
  canonicalDigest({
    id: cap?.id || '',
    censusDate: cap?.censusDate || '',
    receivedAt: cap?.receivedAt || '',
    receivedBy: cap?.receivedBy || '',
    verifiedRunId: cap?.verifiedRunId || '',
    observationIds: cap?.observationIds || [],
    capture: cap?.capture ?? null,
    captureContexts: cap?.captureContexts || [],
  });

const correctionEvidenceDigest = corr =>
  canonicalDigest({
    clinicalEpisodeId: corr?.clinicalEpisodeId || '',
    revision: corr?.revision ?? null,
    actualDischarge: corr?.actualDischarge ?? null,
    previousDischarge: corr?.previousDischarge ?? null,
    reason: corr?.reason || '',
    updatedBy: corr?.updatedBy ?? null,
    updatedAt: corr?.updatedAt || '',
    operationId: corr?.operationId || '',
    authorityDate: corr?.authorityDate || '',
    admissionDate: corr?.admissionDate || '',
  });

const auditEvidenceDigest = entry =>
  canonicalDigest({
    id: entry?.id || '',
    clinicalEpisodeId: entry?.clinicalEpisodeId || '',
    revision: entry?.revision ?? null,
    previousRevision: entry?.previousRevision ?? null,
    actualDischarge: entry?.actualDischarge ?? null,
    previousDischarge: entry?.previousDischarge ?? null,
    reason: entry?.reason || '',
    updatedBy: entry?.updatedBy ?? null,
    updatedAt: entry?.updatedAt || '',
    operationId: entry?.operationId || '',
    authorityDate: entry?.authorityDate || '',
  });

const supplementEvidenceDigest = supp =>
  canonicalDigest({
    id: supp?.id || '',
    month: supp?.month || '',
    contentId: supp?.contentId || '',
    importedAt: supp?.importedAt || '',
    importedBy: supp?.importedBy ?? null,
    file: supp?.file ?? null,
    capture: supp?.capture ?? null,
    report: supp?.report ?? null,
  });

const censusSourceEvidenceDigest = cs =>
  canonicalDigest({
    id: cs?.id || '',
    date: cs?.date || '',
    observedAt: cs?.observedAt || '',
    importedAt: cs?.importedAt || '',
    importedBy: cs?.importedBy ?? null,
    fileHash: cs?.fileHash || '',
    source: cs?.source ?? null,
  });

const txGetAllDocs = async (tx, refs) => {
  if (!refs.length) return [];
  if (typeof tx.getAll === 'function') {
    const out = [];
    for (let i = 0; i < refs.length; i += GET_ALL_CHUNK_SIZE) {
      out.push(...(await tx.getAll(...refs.slice(i, i + GET_ALL_CHUNK_SIZE))));
    }
    return out;
  }
  return Promise.all(refs.map(ref => tx.get(ref)));
};

const verifyBinaryHashSnap = (snap, expectedHash) => {
  if (!snap?.exists) return { missing: true, mismatch: false };
  const data = snap.data() || {};
  if (typeof data.base64 !== 'string' || !data.base64) {
    return { missing: false, mismatch: true };
  }
  const actualHash = digest(Buffer.from(data.base64, 'base64'));
  return {
    missing: false,
    mismatch: actualHash !== expectedHash || (data.sha256 && data.sha256 !== expectedHash),
  };
};

/** R14-01 & R15-02: Distinguishes legitimate omitted `id` from present invalid/mismatched `id` (including `''` or `null`). */
const hasMismatchedDocId = (raw, docId) =>
  Boolean(raw && Object.hasOwn(raw, 'id') && raw.id !== docId);

module.exports = {
  hasMismatchedDocId,
  observationEvidenceDigest,
  captureEvidenceDigest,
  correctionEvidenceDigest,
  auditEvidenceDigest,
  supplementEvidenceDigest,
  censusSourceEvidenceDigest,
  txGetAllDocs,
  verifyBinaryHashSnap,
};
