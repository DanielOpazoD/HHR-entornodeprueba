const { HttpsError } = require('firebase-functions/v2/https');
const {
  parseSupplementImport,
  parseReport,
  verifySupplementBytes,
  computeSupplementContentId,
  canonicalDigest,
  digest,
  monthValue,
  invalid,
} = require('./cudyrSupplementContract');
const { FieldPath } = require('firebase-admin/firestore');
const { addCalendarDays, hospitalDateTimeParts } = require('../hospitalCalendarDay');
const {
  readMonthIndicesForDatesInTx,
  applySupplementDirtyMarksInTx,
} = require('./cudyrMonthInvalidation');

const MAX_SUPPLEMENTS_PAGE_SIZE = 25;
const VERIFICATIONS_COLLECTION = 'cudyrSourceVerifications';

const latestOverdueCensusDay = isoInstant => {
  const parsed = Date.parse(isoInstant);
  if (!Number.isFinite(parsed)) return '';
  const { date, hour } = hospitalDateTimeParts(new Date(parsed));
  return addCalendarDays(date, hour >= 12 ? -1 : -2);
};

const effectiveOverdueCoverageDay = (observedAt, importedAt) => {
  const obs = latestOverdueCensusDay(observedAt);
  const imp = latestOverdueCensusDay(importedAt);
  if (!obs || !imp) return '';
  return obs < imp ? obs : imp;
};

const supplementVerificationDocId = id => `supplement_${id}`;

const supplementAttestationHash = ({ id, contentId, month, fileSha256, capture, report }) =>
  canonicalDigest({
    schemaVersion: 1,
    id,
    contentId: contentId || '',
    month: month || report?.month || '',
    fileSha256,
    capture: capture ?? null,
    report,
  });

const hasStoredAttestationFields = report =>
  report?.reportHash !== undefined || report?.bytesVerifiedHash !== undefined;

const hasValidStoredAttestation = (report, attestationHash) =>
  report?.bytesVerified === true &&
  typeof report.file?.sha256 === 'string' &&
  report.bytesVerifiedHash === report.file.sha256 &&
  report.reportHash === attestationHash;

const latestSupplementRef = (hospital, month) =>
  hospital.collection('cudyrArchiveVersions').doc(`latestMonthlySupplement_${month}`);

/**
 * Exact sheet + patient row/column layout digest (excluding `generatedLabel` print timestamp)
 * so reused captures always preserve identical `sourceRow`, `ordinal`, and `sourceColumn`
 * coordinates for downstream evidence references.
 */
const supplementLayoutDigest = report =>
  canonicalDigest({ sheet: report?.sheet || '', patients: report?.patients || [] });

/**
 * Reuses the latest attested extension capture for a month when its clinical content (`contentId`)
 * and patient row/column layout (`layoutDigest`) are identical and no new census day crossed the
 * 11:59 Rapa Nui cutoff since that capture.
 * Uses a single O(1) pointer doc (`latestMonthlySupplement_<month>`) so an A -> B -> A reversal
 * within the same cutoff window is never misidentified as unchanged.
 *
 * @param {any} transaction
 * @param {any} hospital
 * @param {any} input
 * @param {string} importedAt
 * @param {any} latestSnap
 */
const findReusableExtensionSupplementInTx = async (
  transaction,
  hospital,
  input,
  importedAt,
  latestSnap,
  incomingLayoutDigest
) => {
  if (input.capture?.source !== 'extension_monthly_report' || !latestSnap?.exists) return null;
  const incomingCoverageDay = effectiveOverdueCoverageDay(input.capture.observedAt, importedAt);
  if (!incomingCoverageDay) return null;
  const latest = latestSnap.data();
  if (
    !latest ||
    typeof latest.id !== 'string' ||
    latest.month !== input.report.month ||
    latest.contentId !== input.contentId ||
    (typeof latest.layoutDigest === 'string' && latest.layoutDigest !== incomingLayoutDigest)
  )
    return null;
  const incomingObservedMs = Date.parse(input.capture.observedAt);
  const incomingImportedMs = Date.parse(importedAt);
  const latestObservedMs = Date.parse(latest.observedAt);
  const latestImportedMs = Date.parse(latest.importedAt);
  if (
    !Number.isFinite(latestObservedMs) ||
    !Number.isFinite(latestImportedMs) ||
    latestObservedMs > incomingObservedMs ||
    latestImportedMs > incomingImportedMs
  )
    return null;
  const latestCoverageDay = effectiveOverdueCoverageDay(latest.observedAt, latest.importedAt);
  if (!latestCoverageDay || latestCoverageDay < incomingCoverageDay) return null;
  const candidateSnap = await transaction.get(
    hospital.collection('cudyrMonthlySupplements').doc(latest.id)
  );
  if (!candidateSnap?.exists) return null;
  const candidate = candidateSnap.data();
  if (
    !candidate ||
    candidate.month !== input.report.month ||
    candidate.contentId !== input.contentId ||
    candidate.capture?.source !== 'extension_monthly_report' ||
    candidate.capture.observedAt !== latest.observedAt ||
    candidate.importedAt !== latest.importedAt ||
    supplementLayoutDigest(candidate.report) !== incomingLayoutDigest
  )
    return null;
  const expectedHash = supplementAttestationHash({
    id: candidate.id,
    contentId: candidate.contentId,
    month: candidate.month,
    fileSha256: candidate.file?.sha256,
    capture: candidate.capture,
    report: candidate.report,
  });
  if (!hasValidStoredAttestation(candidate, expectedHash)) return null;
  const candidateFileSnap = await transaction.get(
    hospital.collection('cudyrSupplementFiles').doc(candidate.file.sha256)
  );
  return candidateFileSnap?.exists ? candidate : null;
};

/** Immutable source archive; official projection is rebuilt from verified source bytes. */
const saveCudyrSupplement = async ({ hospital, data, actor, runTransaction }) => {
  const input = parseSupplementImport(data);
  const incomingLayoutDigest = supplementLayoutDigest(input.report);
  const versionRef = hospital.collection('cudyrMonthlySupplements').doc(input.versionId);
  const fileRef = hospital.collection('cudyrSupplementFiles').doc(input.fileHash);
  const receiptRef = hospital
    .collection('cudyrSupplementImports')
    .doc(digest([actor.uid, input.operationId]));
  const isExtensionCapture = input.capture?.source === 'extension_monthly_report';
  const latestRef = isExtensionCapture ? latestSupplementRef(hospital, input.report.month) : null;
  return runTransaction(async transaction => {
    const receipt = await transaction.get(receiptRef);
    if (receipt.exists) {
      if (receipt.data().requestHash !== input.requestHash)
        throw new HttpsError('already-exists', 'Import operation has different content.');
      return receipt.data().result;
    }
    const version = await transaction.get(versionRef);
    const file = await transaction.get(fileRef);
    const latestSnap = latestRef ? await transaction.get(latestRef) : null;
    const importedAt = new Date().toISOString();
    const reusable = !version.exists
      ? await findReusableExtensionSupplementInTx(
          transaction,
          hospital,
          input,
          importedAt,
          latestSnap,
          incomingLayoutDigest
        )
      : null;
    const needsWrite = !version.exists && !reusable;
    const prevMonthLastDate = addCalendarDays(`${input.report.month}-01`, -1);
    const monthMap = needsWrite
      ? await readMonthIndicesForDatesInTx(transaction, hospital, [
          `${input.report.month}-01`,
          prevMonthLastDate,
        ])
      : new Map();
    if (needsWrite)
      transaction.create(versionRef, {
        schemaVersion: 1,
        id: input.versionId,
        contentId: input.contentId,
        month: input.report.month,
        report: input.report,
        reportHash: supplementAttestationHash({
          id: input.versionId,
          contentId: input.contentId,
          month: input.report.month,
          fileSha256: input.fileHash,
          capture: input.capture,
          report: input.report,
        }),
        bytesVerified: true,
        bytesVerifiedHash: input.fileHash,
        importedAt,
        importedBy: actor,
        verification: 'user_imported',
        ...(input.capture ? { capture: input.capture } : {}),
        file: { name: input.fileName, sha256: input.fileHash, byteLength: input.byteLength },
      });
    if (!reusable && !file.exists)
      transaction.create(fileRef, {
        schemaVersion: 1,
        base64: input.base64,
        sha256: input.fileHash,
        byteLength: input.byteLength,
      });
    if (needsWrite && latestRef && input.capture) {
      const prevLatest = latestSnap?.exists ? latestSnap.data() : null;
      const prevObservedMs = prevLatest ? Date.parse(prevLatest.observedAt) : -Infinity;
      const nextObservedMs = Date.parse(input.capture.observedAt);
      if (!prevLatest || !Number.isFinite(prevObservedMs) || nextObservedMs >= prevObservedMs) {
        transaction.set(latestRef, {
          schemaVersion: 1,
          id: input.versionId,
          contentId: input.contentId,
          layoutDigest: incomingLayoutDigest,
          month: input.report.month,
          fileSha256: input.fileHash,
          observedAt: input.capture.observedAt,
          importedAt,
        });
      }
    }
    const effectiveId = reusable ? reusable.id : input.versionId;
    const result = {
      success: true,
      persisted: true,
      id: effectiveId,
      contentId: input.contentId,
      ...(input.capture ? { captureStored: true } : {}),
      status: needsWrite ? 'recorded' : 'already-recorded',
    };
    transaction.create(receiptRef, {
      schemaVersion: 1,
      requestHash: input.requestHash,
      importedAt,
      importedBy: actor,
      fileName: input.fileName,
      fileHash: input.fileHash,
      result,
    });
    if (needsWrite) {
      applySupplementDirtyMarksInTx(transaction, monthMap, {
        reportMonth: input.report.month,
        previousMonthLastDate: prevMonthLastDate,
        operationId: input.operationId,
        now: importedAt,
      });
    }
    return result;
  });
};

const verifySupplementAgainstFileSnap = (report, fileSnap) => {
  if (!fileSnap?.exists) invalid();
  const bytes = Buffer.from(fileSnap.data().base64, 'base64');
  if (digest(bytes) !== report.file.sha256) invalid();
  verifySupplementBytes(bytes, report.report);
  const normalized = parseReport(report.report);
  const expectedContentId = computeSupplementContentId(normalized);
  if (report.month !== undefined && report.month !== normalized.month) invalid();
  if (report.contentId !== undefined && report.contentId !== expectedContentId) invalid();
  const normalizedCapture =
    report.capture !== undefined
      ? { source: report.capture?.source, observedAt: report.capture?.observedAt }
      : undefined;
  const expectedVersionId = digest([
    expectedContentId,
    report.file.sha256,
    normalized,
    ...(normalizedCapture ? [normalizedCapture] : []),
  ]);
  if (report.id !== expectedVersionId) invalid();
  return { ...report.file, base64: bytes.toString('base64') };
};

const verifiedSupplementFile = async (hospital, report) => {
  const file = await hospital.collection('cudyrSupplementFiles').doc(report.file.sha256).get();
  return verifySupplementAgainstFileSnap(report, file);
};

const fetchDocsBatched = async (hospital, refs, options, chunkSize = 100) => {
  if (!refs.length) return [];
  if (typeof hospital.firestore?.getAll !== 'function') {
    return Promise.all(refs.map(ref => ref.get()));
  }
  const results = [];
  for (let i = 0; i < refs.length; i += chunkSize) {
    const chunk = refs.slice(i, i + chunkSize);
    const snaps = options
      ? await hospital.firestore.getAll(...chunk, options)
      : await hospital.firestore.getAll(...chunk);
    results.push(...snaps);
  }
  return results;
};

// The callable's existing clinical-access guard also protects original file downloads.
const readCudyrSupplementFile = async (hospital, data) => {
  if (
    data.hospitalId !== undefined ||
    typeof data.id !== 'string' ||
    !/^[a-f0-9]{64}$/.test(data.id)
  )
    invalid();
  const report = await hospital.collection('cudyrMonthlySupplements').doc(data.id).get();
  if (!report.exists) throw new HttpsError('not-found', 'Monthly source not found.');
  return verifiedSupplementFile(hospital, report.data());
};

/**
 * @param {any} hospital
 * @param {any} data
 * @param {{ maxLimit?: number }} [internalOptions]
 */
const readCudyrSupplements = async (hospital, data, internalOptions = undefined) => {
  if (
    data.hospitalId !== undefined ||
    (data.verifyBytes !== undefined && typeof data.verifyBytes !== 'boolean')
  )
    invalid();
  const month = monthValue(data.month);
  const requestedMax = internalOptions?.maxLimit;
  const maxPageSize =
    typeof requestedMax === 'number' &&
    Number.isInteger(requestedMax) &&
    requestedMax >= MAX_SUPPLEMENTS_PAGE_SIZE
      ? requestedMax
      : MAX_SUPPLEMENTS_PAGE_SIZE;
  const limit = data.limit ?? MAX_SUPPLEMENTS_PAGE_SIZE;
  if (!Number.isInteger(limit) || limit < 1 || limit > maxPageSize) invalid();
  let query = hospital
    .collection('cudyrMonthlySupplements')
    .where('month', '==', month)
    .orderBy(FieldPath.documentId());
  if (data.cursor !== undefined) {
    if (typeof data.cursor !== 'string' || !/^[a-f0-9]{64}$/.test(data.cursor)) invalid();
    query = query.startAfter(data.cursor);
  }
  const snapshot = await query.limit(limit + 1).get();
  const reports = snapshot.docs.slice(0, limit).map(doc => doc.data());
  const attestationHashes = reports.map(report =>
    supplementAttestationHash({
      id: report.id,
      contentId: report.contentId,
      month: report.month,
      fileSha256: report.file?.sha256,
      capture: report.capture,
      report: report.report,
    })
  );
  const legacyIndices = [];
  for (let index = 0; index < reports.length; index++) {
    const report = reports[index];
    const attestationHash = attestationHashes[index];
    if (hasStoredAttestationFields(report) && !hasValidStoredAttestation(report, attestationHash))
      invalid();
    if (!data.verifyBytes && !hasValidStoredAttestation(report, attestationHash))
      legacyIndices.push(index);
  }
  // Legacy documents predate write-time attestation; store their one-time receipt in a side
  // collection so immutable archive documents never change updateTime.
  const verificationsCol =
    legacyIndices.length > 0 ? hospital.collection(VERIFICATIONS_COLLECTION) : null;
  const legacyRefs = verificationsCol
    ? legacyIndices.map(index =>
        verificationsCol.doc(supplementVerificationDocId(reports[index].id))
      )
    : [];
  const legacySnaps = await fetchDocsBatched(hospital, legacyRefs);
  const receiptByIndex = new Map(legacyIndices.map((index, pos) => [index, legacySnaps[pos]]));

  // Confirm archived binary files still exist with one metadata-only batch read (zero base64 transfer).
  const attestedIndices = [];
  if (!data.verifyBytes) {
    for (let index = 0; index < reports.length; index++) {
      const report = reports[index];
      const attestationHash = attestationHashes[index];
      const receipt = receiptByIndex.get(index)?.data?.();
      const attested =
        hasValidStoredAttestation(report, attestationHash) ||
        Boolean(
          receipt &&
          receipt.kind === 'monthly_supplement' &&
          receipt.fileHash === report.file?.sha256 &&
          receipt.reportHash === attestationHash
        );
      if (attested) attestedIndices.push(index);
    }
  }
  const attestedFilePresence = new Map();
  if (attestedIndices.length > 0 && typeof hospital.firestore?.getAll === 'function') {
    const uniqueHashes = [...new Set(attestedIndices.map(index => reports[index].file.sha256))];
    const filesCol = hospital.collection('cudyrSupplementFiles');
    const fileRefs = uniqueHashes.map(hash => filesCol.doc(hash));
    const fileMetaSnaps = await fetchDocsBatched(hospital, fileRefs, { fieldMask: ['sha256'] });
    uniqueHashes.forEach((hash, pos) => {
      const snap = fileMetaSnaps[pos];
      attestedFilePresence.set(hash, Boolean(snap?.exists && snap.data()?.sha256 === hash));
    });
  }
  const attestedIndexSet = new Set(attestedIndices);

  const unattestedIndices = [];
  for (let index = 0; index < reports.length; index++) {
    const report = reports[index];
    if (!data.verifyBytes && attestedIndexSet.has(index)) {
      if (attestedFilePresence.size > 0 && attestedFilePresence.get(report.file?.sha256) !== true)
        invalid();
      report.bytesVerified = true;
      continue;
    }
    unattestedIndices.push(index);
  }

  if (unattestedIndices.length > 0) {
    const filesCol = hospital.collection('cudyrSupplementFiles');
    const uniqueHashes = [
      ...new Set(unattestedIndices.map(index => reports[index].file?.sha256).filter(Boolean)),
    ];
    const fileSnapByHash = new Map();
    for (let i = 0; i < uniqueHashes.length; i += 16) {
      const chunk = uniqueHashes.slice(i, i + 16);
      const snaps = await fetchDocsBatched(
        hospital,
        chunk.map(hash => filesCol.doc(hash))
      );
      chunk.forEach((hash, pos) => fileSnapByHash.set(hash, snaps[pos]));
    }
    const pendingReceipts = [];
    for (const index of unattestedIndices) {
      const report = reports[index];
      const attestationHash = attestationHashes[index];
      verifySupplementAgainstFileSnap(report, fileSnapByHash.get(report.file?.sha256));
      report.bytesVerified = true;
      const receiptRef = verificationsCol?.doc(supplementVerificationDocId(report.id));
      if (receiptRef && typeof receiptRef.set === 'function') {
        pendingReceipts.push({
          ref: receiptRef,
          payload: {
            schemaVersion: 1,
            kind: 'monthly_supplement',
            docId: report.id,
            fileHash: report.file.sha256,
            reportHash: attestationHash,
            verifiedAt: new Date().toISOString(),
          },
        });
      }
    }
    if (pendingReceipts.length > 0) {
      await Promise.all(pendingReceipts.map(item => item.ref.set(item.payload)));
    }
  }
  return { reports, nextCursor: snapshot.size > limit ? reports.at(-1).id : null };
};
module.exports = {
  saveCudyrSupplement,
  readCudyrSupplements,
  readCudyrSupplementFile,
  supplementAttestationHash,
};
