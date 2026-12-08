const { HttpsError } = require('firebase-functions/v2/https');
const {
  ALLOWED_FIELDS,
  MAX_BATCH_TARGETS,
  applyEstablishedPatchValue,
  assertPersistedDocumentSize,
  canonicalize,
  clonePlainValue,
  digestValue,
  establishedPatchValueMatches,
  isPlainObject,
  parseClinicalEnrichmentPayload,
} = require('./rayenClinicalEnrichmentPayloadParser');

const MAX_RECEIPTS = 16;

const MISMATCH_SECTION_BY_FIELD = Object.freeze({
  devices: 'devices',
  deviceDetails: 'devices',
  deviceInstanceHistory: 'devices',
  evaluationScores: 'scores',
  vitalSigns: 'vitals',
  vitalSignsHistory: 'vitals',
  clinicalSyncCheckpoint: 'checkpoints',
  clinicalCarryover: 'checkpoints',
});

const ADMIN_CUDYR_SOURCE = 'HHR · ajuste administrativo';

const resolveRecordRevision = record => {
  const revision = Number(record?.meta?.revision);
  return Number.isFinite(revision) && revision >= 0 ? revision : 0;
};

const toMillis = value => {
  if (!value) return 0;
  if (typeof value.toDate === 'function') return value.toDate().getTime();
  const millis = new Date(value).getTime();
  return Number.isFinite(millis) ? millis : 0;
};

const assertRecordRevision = (record, payload) => {
  const currentRevision = resolveRecordRevision(record);
  if (payload.baseRevision !== undefined && currentRevision !== payload.baseRevision) {
    throw new HttpsError(
      'aborted',
      `revision_mismatch: expected ${payload.baseRevision}, received ${currentRevision}.`
    );
  }
  if (toMillis(record?.lastUpdated) !== toMillis(payload.expectedLastUpdated)) {
    throw new HttpsError(
      'aborted',
      'version_mismatch: the daily record changed before clinical enrichment.'
    );
  }
  return currentRevision;
};

const assertTargetMatchesEpisode = (record, target) => {
  const bed = record?.beds?.[target.bedId];
  const patient = target.clinicalCrib ? bed?.clinicalCrib : bed;
  if (!isPlainObject(patient) || patient.isBlocked === true) {
    throw new HttpsError('failed-precondition', 'Clinical enrichment target is no longer active.');
  }
  if (String(patient.clinicalEpisodeId || '').trim() !== target.clinicalEpisodeId) {
    throw new HttpsError(
      'failed-precondition',
      'Clinical enrichment target episode no longer matches the census.'
    );
  }
  return patient;
};

const assertHistoricalCudyrPayload = (record, payload) => {
  if (payload.date === payload.authorityDate) return;
  if (payload.checkpoints.length > 0 || payload.patches.length === 0) {
    throw new HttpsError(
      'invalid-argument',
      'Historical clinical enrichment accepts only CUDYR corrections.'
    );
  }
  payload.patches.forEach(target => {
    const patient = assertTargetMatchesEpisode(record, target);
    const fields = Object.keys(target.fields);
    const requestedScores = target.fields.evaluationScores;
    if (
      fields.length !== 1 ||
      fields[0] !== 'evaluationScores' ||
      !isPlainObject(requestedScores) ||
      !Object.prototype.hasOwnProperty.call(requestedScores, 'cudyr') ||
      !isPlainObject(requestedScores.cudyr)
    ) {
      throw new HttpsError(
        'invalid-argument',
        'Historical clinical enrichment accepts only canonical CUDYR score values.'
      );
    }
    // Rolling compatibility: the previous frontend echoed the complete score object. Accept that
    // form only when every adjacent score still matches the authoritative record; new clients send
    // the narrower `{ cudyr }` delta and avoid depending on normalized local projections.
    if (Object.keys(requestedScores).length > 1) {
      const currentScores = isPlainObject(patient.evaluationScores)
        ? clonePlainValue(patient.evaluationScores)
        : {};
      const requestedWithoutCudyr = clonePlainValue(requestedScores);
      delete currentScores.cudyr;
      delete requestedWithoutCudyr.cudyr;
      if (canonicalize(currentScores) !== canonicalize(requestedWithoutCudyr)) {
        throw new HttpsError(
          'invalid-argument',
          'Historical CUDYR enrichment cannot modify other evaluation scores.'
        );
      }
    }
  });
};

/**
 * A synchronization proposal cannot replace an administrator-owned CUDYR result. The client
 * normally removes these operations after its authoritative read; this backend fence covers stale
 * or older clients without exposing any patient or clinical value in the error.
 */
const assertAdministrativeCudyrAuthority = (record, payload) => {
  payload.patches.forEach(target => {
    if (!Object.prototype.hasOwnProperty.call(target.fields, 'evaluationScores')) return;
    const requestedScores = target.fields.evaluationScores;
    const patient = assertTargetMatchesEpisode(record, target);
    const currentCudyr = patient?.evaluationScores?.cudyr;
    if (!isPlainObject(currentCudyr) || currentCudyr.source !== ADMIN_CUDYR_SOURCE) return;
    const hasRequestedCudyr =
      isPlainObject(requestedScores) &&
      Object.prototype.hasOwnProperty.call(requestedScores, 'cudyr');
    const preservesAdministrativeCudyr =
      hasRequestedCudyr &&
      isPlainObject(requestedScores.cudyr) &&
      canonicalize(currentCudyr) === canonicalize(requestedScores.cudyr);
    if (preservesAdministrativeCudyr) return;
    throw new HttpsError(
      'failed-precondition',
      'An administrative CUDYR adjustment cannot be replaced by synchronization.'
    );
  });
};

const resolveHistoricalCudyrTargets = (record, payload) => {
  if (payload.date === payload.authorityDate) return payload.targets;
  return payload.targets.map(target => {
    const patient = assertTargetMatchesEpisode(record, target);
    const currentScores = isPlainObject(patient.evaluationScores)
      ? clonePlainValue(patient.evaluationScores)
      : {};
    return {
      ...target,
      fields: {
        evaluationScores: {
          ...currentScores,
          cudyr: clonePlainValue(target.fields.evaluationScores.cudyr),
        },
      },
    };
  });
};

const applyClinicalEnrichment = (record, patches) => {
  const next = clonePlainValue(record);
  patches.forEach(target => {
    assertTargetMatchesEpisode(next, target);
    const bed = next.beds[target.bedId];
    const patient = target.clinicalCrib ? bed.clinicalCrib : bed;
    Object.entries(target.fields).forEach(([field, value]) => {
      patient[field] = applyEstablishedPatchValue(patient[field], value);
    });
  });
  return next;
};

const clinicalEnrichmentMatches = (record, targets) =>
  targets.every(target => {
    const patient = assertTargetMatchesEpisode(record, target);
    return Object.entries(target.fields).every(([field, value]) =>
      establishedPatchValueMatches(patient[field], value)
    );
  });

const summarizeClinicalEnrichmentMismatches = (record, targets) => {
  const summary = {
    mismatchTargetCount: 0,
    mismatchFieldCount: 0,
    mismatchDeviceFieldCount: 0,
    mismatchScoreFieldCount: 0,
    mismatchVitalFieldCount: 0,
    mismatchCheckpointFieldCount: 0,
  };

  targets.forEach(target => {
    const patient = assertTargetMatchesEpisode(record, target);
    let targetMismatch = false;
    Object.entries(target.fields).forEach(([field, value]) => {
      if (establishedPatchValueMatches(patient[field], value)) return;
      targetMismatch = true;
      summary.mismatchFieldCount += 1;
      const section = MISMATCH_SECTION_BY_FIELD[field];
      if (section === 'devices') summary.mismatchDeviceFieldCount += 1;
      if (section === 'scores') summary.mismatchScoreFieldCount += 1;
      if (section === 'vitals') summary.mismatchVitalFieldCount += 1;
      if (section === 'checkpoints') summary.mismatchCheckpointFieldCount += 1;
    });
    if (targetMismatch) summary.mismatchTargetCount += 1;
  });

  return summary;
};

const resolveReceipts = record =>
  Array.isArray(record?.meta?.clinicalEnrichmentReceipts)
    ? record.meta.clinicalEnrichmentReceipts.filter(isPlainObject)
    : [];

const classifyIdempotency = (record, payload, batchDigest) => {
  const receipts = resolveReceipts(record);
  const matchesReceipt = receipt =>
    receipt.fieldContractVersion === payload.fieldContractVersion &&
    receipt.canonicalDigest === batchDigest;
  const sameMutation = receipts.find(receipt => receipt.mutationId === payload.mutationId);
  if (sameMutation) {
    if (sameMutation.runId === payload.runId && matchesReceipt(sameMutation)) {
      return { status: 'idempotent', receipt: sameMutation };
    }
    throw new HttpsError(
      'failed-precondition',
      'mutationId was already used with a different clinical enrichment payload.'
    );
  }
  const compatibleSameRun = receipts.find(
    receipt => receipt.runId === payload.runId && matchesReceipt(receipt)
  );
  if (compatibleSameRun) {
    return { status: 'idempotent', receipt: compatibleSameRun };
  }
  // One synchronization run may be split into several bounded mutations. The mutation identity
  // remains the strict idempotency boundary; a different digest under the same run is a new chunk.
  return { status: 'new', receipt: null };
};

const buildClinicalEnrichmentMeta = ({ record, payload, canonicalDigest, now }) => {
  const receipts = resolveReceipts(record)
    .filter(receipt => receipt.mutationId !== payload.mutationId)
    .slice(-(MAX_RECEIPTS - 1));
  return {
    ...(isPlainObject(record?.meta) ? clonePlainValue(record.meta) : {}),
    revision: resolveRecordRevision(record) + 1,
    lastMutationId: payload.mutationId,
    lastChangedPaths: payload.targets.flatMap(target =>
      Object.keys(target.fields).map(
        field => `beds.${target.bedId}${target.clinicalCrib ? '.clinicalCrib' : ''}.${field}`
      )
    ),
    updatedAt: now,
    clinicalEnrichmentReceipts: [
      ...receipts,
      {
        runId: payload.runId,
        mutationId: payload.mutationId,
        canonicalDigest,
        fieldContractVersion: payload.fieldContractVersion,
        clinicalTargetCount: payload.patches.length,
        checkpointTargetCount: payload.checkpoints.length,
        appliedAt: now,
      },
    ],
  };
};

const buildHistorySnapshotId = runId => `rayen-clinical-${digestValue(runId).slice(0, 24)}`;

module.exports = {
  ALLOWED_FIELDS,
  MAX_BATCH_TARGETS,
  applyClinicalEnrichment,
  assertAdministrativeCudyrAuthority,
  assertHistoricalCudyrPayload,
  clinicalEnrichmentMatches,
  assertPersistedDocumentSize,
  assertRecordRevision,
  buildClinicalEnrichmentMeta,
  buildHistorySnapshotId,
  classifyIdempotency,
  digestValue,
  parseClinicalEnrichmentPayload,
  resolveHistoricalCudyrTargets,
  resolveRecordRevision,
  summarizeClinicalEnrichmentMismatches,
};
