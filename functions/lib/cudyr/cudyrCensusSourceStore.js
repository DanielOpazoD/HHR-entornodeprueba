const { isDeepStrictEqual } = require('node:util');
const {
  readCudyrWorkbookMatrix,
  parseCudyrCensusSource,
} = require('../generated/cudyrSourceParser.cjs');
const { createHash } = require('node:crypto');
const { isCalendarDay, addCalendarDays } = require('../hospitalCalendarDay');
const { HttpsError } = require('firebase-functions/v2/https');
const { canonicalDigest } = require('./cudyrSupplementContract');
const {
  readMonthIndicesForDatesInTx,
  applyDirtyMarksToMonthsInTx,
} = require('./cudyrMonthInvalidation');
const invalid = () => {
  throw new HttpsError('invalid-argument', 'Invalid historical census source.');
};
const validDate = value => isCalendarDay(value) && value.startsWith('20');
const parseCensusSource = data => {
  if (
    data?.hospitalId !== undefined ||
    data?.confirmed !== true ||
    !validDate(data?.source?.date) ||
    !Array.isArray(data.source.patients) ||
    data.source.patients.length > 500 ||
    typeof data.observedAt !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(data.observedAt) ||
    !Number.isFinite(Date.parse(data.observedAt)) ||
    Date.parse(data.observedAt) > Date.now() + 60000 ||
    typeof data.base64 !== 'string' ||
    data.base64.length > 349528 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(data.base64)
  )
    invalid();
  const bytes = Buffer.from(data.base64, 'base64');
  if (bytes.length > 262144 || bytes.subarray(0, 8).toString('hex') !== 'd0cf11e0a1b11ae1')
    invalid();
  const patients = data.source.patients.map(p => {
    if (
      typeof p?.name !== 'string' ||
      !p.name.trim() ||
      p.name.length > 2000 ||
      ['discharged', 'transferred', 'deceased'].some(k => typeof p[k] !== 'boolean')
    )
      invalid();
    return {
      name: p.name,
      discharged: p.discharged,
      transferred: p.transferred,
      deceased: p.deceased,
    };
  });
  const source = { date: data.source.date, patients };
  try {
    const parsed = parseCudyrCensusSource(readCudyrWorkbookMatrix(Uint8Array.from(bytes).buffer));
    if (!isDeepStrictEqual(parsed, source)) invalid();
  } catch {
    invalid();
  }
  const fileHash = createHash('sha256').update(bytes).digest('hex');
  const id = createHash('sha256')
    .update(JSON.stringify([source, fileHash, data.observedAt]))
    .digest('hex');
  return { id, source, fileHash, observedAt: data.observedAt, base64: data.base64 };
};
const VERIFICATIONS_COLLECTION = 'cudyrSourceVerifications';

const censusAttestationHash = ({ id, date, source, fileHash, observedAt }) =>
  canonicalDigest({
    schemaVersion: 1,
    id,
    date,
    fileHash,
    observedAt,
    source,
  });

const censusVerificationDocId = id => `census_${id}`;

const hasStoredCensusAttestationFields = report =>
  report?.sourceHash !== undefined || report?.bytesVerifiedHash !== undefined;

const hasValidCensusAttestation = (report, attestationHash) =>
  report?.bytesVerified === true &&
  typeof report.fileHash === 'string' &&
  report.bytesVerifiedHash === report.fileHash &&
  report.sourceHash === attestationHash &&
  report.date === report.source?.date;

const saveCudyrCensusSource = async ({ hospital, data, actor, runTransaction }) => {
  const input = parseCensusSource(data);
  const ref = hospital.collection('cudyrCensusSources').doc(input.id);
  const file = hospital.collection('cudyrSupplementFiles').doc(input.fileHash);
  return runTransaction(async tx => {
    const affectedDates = [input.source.date, addCalendarDays(input.source.date, -1)];
    const [prior, priorFile, monthMap] = await Promise.all([
      tx.get(ref),
      tx.get(file),
      readMonthIndicesForDatesInTx(tx, hospital, affectedDates),
    ]);
    const now = new Date().toISOString();
    if (!prior.exists) {
      tx.create(ref, {
        id: input.id,
        date: input.source.date,
        month: input.source.date.slice(0, 7),
        source: input.source,
        sourceHash: censusAttestationHash({
          id: input.id,
          date: input.source.date,
          source: input.source,
          fileHash: input.fileHash,
          observedAt: input.observedAt,
        }),
        bytesVerified: true,
        bytesVerifiedHash: input.fileHash,
        observedAt: input.observedAt,
        importedAt: now,
        importedBy: actor,
        fileHash: input.fileHash,
      });
      applyDirtyMarksToMonthsInTx(tx, monthMap, {
        dates: affectedDates,
        kind: 'census-source',
        operationId: input.id,
        onlyMutable: true,
        addLegacyCensusDate: input.source.date,
        now,
      });
    }
    if (!priorFile.exists)
      tx.create(file, {
        schemaVersion: 1,
        base64: input.base64,
        sha256: input.fileHash,
        byteLength: Buffer.from(input.base64, 'base64').length,
      });
    return { persisted: true, id: input.id };
  });
};
const readCudyrCensusSources = async (hospital, data) => {
  if (
    data?.hospitalId !== undefined ||
    !/^20\d{2}-(0[1-9]|1[0-2])$/.test(data?.month || '') ||
    (data.verifyBytes !== undefined && typeof data.verifyBytes !== 'boolean')
  )
    invalid();
  const { FieldPath } = require('firebase-admin/firestore');
  let q = hospital
    .collection('cudyrCensusSources')
    .where('month', '==', data.month)
    .orderBy(FieldPath.documentId());
  if (data.cursor !== undefined) {
    if (typeof data.cursor !== 'string' || !/^[a-f0-9]{64}$/.test(data.cursor)) invalid();
    q = q.startAfter(data.cursor);
  }
  const snapshot = await q.limit(33).get(),
    reports = snapshot.docs.slice(0, 32).map(d => d.data());
  const attestationHashes = reports.map(report =>
    censusAttestationHash({
      id: report.id,
      date: report.date,
      source: report.source,
      fileHash: report.fileHash,
      observedAt: report.observedAt,
    })
  );
  const legacyIndices = [];
  for (let index = 0; index < reports.length; index++) {
    const report = reports[index];
    const attestationHash = attestationHashes[index];
    if (
      hasStoredCensusAttestationFields(report) &&
      !hasValidCensusAttestation(report, attestationHash)
    )
      invalid();
    if (!data.verifyBytes && !hasValidCensusAttestation(report, attestationHash))
      legacyIndices.push(index);
  }
  const verificationsCol =
    legacyIndices.length > 0 ? hospital.collection(VERIFICATIONS_COLLECTION) : null;
  const legacyRefs = verificationsCol
    ? legacyIndices.map(index => verificationsCol.doc(censusVerificationDocId(reports[index].id)))
    : [];
  const legacySnaps =
    legacyRefs.length === 0
      ? []
      : typeof hospital.firestore?.getAll === 'function'
        ? await hospital.firestore.getAll(...legacyRefs)
        : await Promise.all(legacyRefs.map(ref => ref.get()));
  const receiptByIndex = new Map(legacyIndices.map((index, pos) => [index, legacySnaps[pos]]));

  const attestedIndices = [];
  const needsFileVerification = [];
  for (let index = 0; index < reports.length; index++) {
    const report = reports[index];
    const attestationHash = attestationHashes[index];
    if (!data.verifyBytes && hasValidCensusAttestation(report, attestationHash)) {
      attestedIndices.push(index);
      continue;
    }
    const receipt = receiptByIndex.get(index)?.data?.();
    if (
      !data.verifyBytes &&
      receipt &&
      receipt.kind === 'daily_census_source' &&
      receipt.fileHash === report.fileHash &&
      receipt.sourceHash === attestationHash &&
      report.date === report.source?.date
    ) {
      attestedIndices.push(index);
      continue;
    }
    needsFileVerification.push(index);
  }

  // Confirm archived binary files still exist with one metadata-only batch read (zero base64 transfer).
  if (attestedIndices.length > 0 && typeof hospital.firestore?.getAll === 'function') {
    const uniqueHashes = [...new Set(attestedIndices.map(index => reports[index].fileHash))];
    const filesCol = hospital.collection('cudyrSupplementFiles');
    const fileRefs = uniqueHashes.map(hash => filesCol.doc(hash));
    const fileMetaSnaps = await hospital.firestore.getAll(...fileRefs, { fieldMask: ['sha256'] });
    const present = new Map(
      uniqueHashes.map((hash, pos) => [
        hash,
        Boolean(fileMetaSnaps[pos]?.exists && fileMetaSnaps[pos].data()?.sha256 === hash),
      ])
    );
    for (const index of attestedIndices) {
      if (present.get(reports[index].fileHash) !== true) invalid();
    }
  }

  if (needsFileVerification.length > 0) {
    const uniqueHashes = [...new Set(needsFileVerification.map(index => reports[index].fileHash))];
    const filesCol = hospital.collection('cudyrSupplementFiles');
    const fileRefs = uniqueHashes.map(hash => filesCol.doc(hash));
    const fileSnaps =
      fileRefs.length === 0
        ? []
        : typeof hospital.firestore?.getAll === 'function'
          ? await hospital.firestore.getAll(...fileRefs)
          : await Promise.all(fileRefs.map(ref => ref.get()));
    const filesByHash = new Map(uniqueHashes.map((hash, index) => [hash, fileSnaps[index]]));
    for (const index of needsFileVerification) {
      const report = reports[index];
      const file = filesByHash.get(report.fileHash);
      if (!file?.exists) invalid();
      const parsed = parseCensusSource({
        confirmed: true,
        source: report.source,
        base64: file.data().base64,
        observedAt: report.observedAt,
      });
      if (
        parsed.fileHash !== report.fileHash ||
        parsed.id !== report.id ||
        report.date !== parsed.source.date
      )
        invalid();
      const receiptRef = verificationsCol?.doc(censusVerificationDocId(report.id));
      if (receiptRef && typeof receiptRef.set === 'function') {
        await receiptRef.set({
          schemaVersion: 1,
          kind: 'daily_census_source',
          docId: report.id,
          fileHash: report.fileHash,
          sourceHash: attestationHashes[index],
          verifiedAt: new Date().toISOString(),
        });
      }
    }
  }
  return { reports, nextCursor: snapshot.size > 32 ? reports.at(-1).id : null };
};
module.exports = {
  parseCensusSource,
  saveCudyrCensusSource,
  readCudyrCensusSources,
  censusAttestationHash,
};
