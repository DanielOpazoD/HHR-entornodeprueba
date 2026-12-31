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
const { addCalendarDays } = require('../hospitalCalendarDay');
const {
  readMonthIndicesForDatesInTx,
  applySupplementDirtyMarksInTx,
} = require('./cudyrMonthInvalidation');

const MAX_SUPPLEMENTS_PAGE_SIZE = 25;
const VERIFICATIONS_COLLECTION = 'cudyrSourceVerifications';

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

/** Immutable source archive; official projection is rebuilt from verified source bytes. */
const saveCudyrSupplement = async ({ hospital, data, actor, runTransaction }) => {
  const input = parseSupplementImport(data);
  const versionRef = hospital.collection('cudyrMonthlySupplements').doc(input.versionId);
  const fileRef = hospital.collection('cudyrSupplementFiles').doc(input.fileHash);
  const receiptRef = hospital
    .collection('cudyrSupplementImports')
    .doc(digest([actor.uid, input.operationId]));
  return runTransaction(async transaction => {
    const receipt = await transaction.get(receiptRef);
    if (receipt.exists) {
      if (receipt.data().requestHash !== input.requestHash)
        throw new HttpsError('already-exists', 'Import operation has different content.');
      return receipt.data().result;
    }
    const version = await transaction.get(versionRef);
    const file = await transaction.get(fileRef);
    const prevMonthLastDate = addCalendarDays(`${input.report.month}-01`, -1);
    const monthMap = !version.exists
      ? await readMonthIndicesForDatesInTx(transaction, hospital, [
          `${input.report.month}-01`,
          prevMonthLastDate,
        ])
      : new Map();
    const importedAt = new Date().toISOString();
    if (!version.exists)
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
    if (!file.exists)
      transaction.create(fileRef, {
        schemaVersion: 1,
        base64: input.base64,
        sha256: input.fileHash,
        byteLength: input.byteLength,
      });
    const result = {
      success: true,
      persisted: true,
      id: input.versionId,
      contentId: input.contentId,
      ...(input.capture ? { captureStored: true } : {}),
      status: version.exists ? 'already-recorded' : 'recorded',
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
    if (!version.exists) {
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

const verifiedSupplementFile = async (hospital, report) => {
  const file = await hospital.collection('cudyrSupplementFiles').doc(report.file.sha256).get();
  if (!file.exists) invalid();
  const bytes = Buffer.from(file.data().base64, 'base64');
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

const readCudyrSupplements = async (hospital, data) => {
  if (
    data.hospitalId !== undefined ||
    (data.verifyBytes !== undefined && typeof data.verifyBytes !== 'boolean')
  )
    invalid();
  const month = monthValue(data.month);
  const limit = data.limit ?? MAX_SUPPLEMENTS_PAGE_SIZE;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_SUPPLEMENTS_PAGE_SIZE) invalid();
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
  const legacySnaps =
    legacyRefs.length === 0
      ? []
      : typeof hospital.firestore?.getAll === 'function'
        ? await hospital.firestore.getAll(...legacyRefs)
        : await Promise.all(legacyRefs.map(ref => ref.get()));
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
    const fileMetaSnaps = await hospital.firestore.getAll(...fileRefs, { fieldMask: ['sha256'] });
    uniqueHashes.forEach((hash, pos) => {
      const snap = fileMetaSnaps[pos];
      attestedFilePresence.set(hash, Boolean(snap?.exists && snap.data()?.sha256 === hash));
    });
  }
  const attestedIndexSet = new Set(attestedIndices);

  for (let index = 0; index < reports.length; index++) {
    const report = reports[index];
    const attestationHash = attestationHashes[index];
    if (!data.verifyBytes && attestedIndexSet.has(index)) {
      if (attestedFilePresence.size > 0 && attestedFilePresence.get(report.file?.sha256) !== true)
        invalid();
      report.bytesVerified = true;
      continue;
    }
    await verifiedSupplementFile(hospital, report);
    report.bytesVerified = true;
    const receiptRef = verificationsCol?.doc(supplementVerificationDocId(report.id));
    if (receiptRef && typeof receiptRef.set === 'function') {
      await receiptRef.set({
        schemaVersion: 1,
        kind: 'monthly_supplement',
        docId: report.id,
        fileHash: report.file.sha256,
        reportHash: attestationHash,
        verifiedAt: new Date().toISOString(),
      });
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
