const { HttpsError } = require('firebase-functions/v2/https');
const { isAdminOrHospitalNurseRole } = require('../auth/rolePredicates');
const { createHash } = require('node:crypto');
const { gzipSync, gunzipSync } = require('node:zlib');
const { monthValue } = require('./cudyrSupplementContract');
const { hospitalDateTimeParts } = require('../hospitalCalendarDay');
const {
  monthRef,
  monthGuardRef,
  bumpMonthGuardInTx,
  isV3MonthIndex,
} = require('./cudyrMonthInvalidation');
const POLICY = 2;
const fail = (message, code = 'failed-precondition') => {
  throw new HttpsError(
    /** @type {import('firebase-functions/v2/https').FunctionsErrorCode} */ (code),
    message
  );
};
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const bounds = month => {
  const [year, number] = month.split('-').map(Number);
  const last = new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10);
  const next = new Date(Date.UTC(year, number, 1)).toISOString().slice(0, 10);
  return {
    from: month + '-01',
    to: last,
    next,
    months: [month, next.slice(0, 7)],
  };
};
const stamp = doc => [
  doc.ref.path,
  doc.exists === false
    ? 'missing'
    : String(doc.updateTime?.seconds) + ':' + String(doc.updateTime?.nanoseconds),
];
/** Server-side metadata check: no source bytes, parsers or report reconstruction on the read path. */
const sourceDocuments = async (
  hospital,
  month,
  episodes = [],
  transaction,
  includeContent = false
) => {
  const select = query => (includeContent ? query : query.select());
  const b = bounds(month);
  const reviewRef = hospital.collection('cudyrVerifiedContexts').doc(month);
  const review = transaction ? await transaction.get(reviewRef) : await reviewRef.get();
  // The official closure freezes the reconciled census and source clinical context.
  // Routine later census/capture refreshes do not reopen it. Explicit monthly recovery,
  // documentary revisions or daily exceptions require a new approved report revision.
  const queries = [
    hospital.collection('cudyrMonthlySupplements').where('month', 'in', b.months),
    hospital.collection('cudyrDailyExclusions').where('month', '==', month),
  ];
  const pages = await Promise.all(
    queries.map(q =>
      transaction ? transaction.get(select(q).limit(3001)) : select(q).limit(3001).get()
    )
  );
  if (pages.some(p => p.size > 3000)) fail('Too many monthly archive records.');
  const correctionVersionRef = hospital
    .collection('cudyrArchiveVersions')
    .doc('dischargeCorrections');
  const correctionVersion = transaction
    ? await transaction.get(correctionVersionRef)
    : await correctionVersionRef.get();
  // Keep the legacy hospital marker frozen in the fingerprint: upgrading does not
  // reopen existing official months. Legacy writers still invalidate safely.
  // Query only changed episode markers, in bounded Firestore `in` batches.
  const ids = [...new Set(episodes)];
  const correctionPages = await Promise.all(
    Array.from({ length: Math.ceil(ids.length / 30) }, (_, index) => {
      const q = select(
        hospital
          .collection('cudyrArchiveVersions')
          .where('clinicalEpisodeId', 'in', ids.slice(index * 30, (index + 1) * 30))
      ).limit(31);
      return transaction ? transaction.get(q) : q.get();
    })
  );
  if (correctionPages.some(p => p.size > 30)) fail('Too many episode revision markers.');
  return [
    review,
    correctionVersion,
    ...pages.flatMap(p => p.docs),
    ...correctionPages.flatMap(p => p.docs),
  ];
};
const versionsForDocuments = (hospital, docs) => {
  const correctionVersionRef = hospital
    .collection('cudyrArchiveVersions')
    .doc('dischargeCorrections');
  const correctionVersion = docs.find(doc => doc.ref.path === correctionVersionRef.path);
  const hasEpisodeCorrections = docs.some(
    doc =>
      doc.exists !== false &&
      doc.ref.path.startsWith(correctionVersionRef.path.slice(0, -'dischargeCorrections'.length)) &&
      doc.ref.path !== correctionVersionRef.path
  );
  const stamps = docs.map(stamp).sort((a, b) => a[0].localeCompare(b[0]));
  return {
    current: hash([POLICY, stamps]),
    // Before revision markers existed, official snapshots omitted this missing
    // document. Accept that exact metadata fingerprint only while no legacy or
    // relevant episode correction marker exists. Never rewrite the artifact.
    legacy:
      correctionVersion.exists === false && !hasEpisodeCorrections
        ? hash([POLICY, stamps.filter(([path]) => path !== correctionVersionRef.path)])
        : undefined,
  };
};
const sourceVersions = async (hospital, month, episodes = [], transaction) =>
  versionsForDocuments(hospital, await sourceDocuments(hospital, month, episodes, transaction));
const sourceVersion = async (hospital, month, episodes = [], transaction) =>
  (await sourceVersions(hospital, month, episodes, transaction)).current;
// A reconstruction starts before its full episode set is known. Keep a separate
// publication guard so any correction during that read aborts stale publication,
// while an already saved official report checks only its own episodes.
const publicationVersion = async (hospital, month, transaction) => {
  const base = await sourceVersion(hospital, month, [], transaction);
  const ref = hospital.collection('cudyrArchiveVersions').doc('dischargePublication');
  const progress = transaction ? await transaction.get(ref) : await ref.get();
  return progress.exists ? hash([base, stamp(progress)]) : base;
};
const LEGACY_PENDING_CENSUS_VERIFICATION = {
  state: 'pending',
  missing: 0,
  extra: 0,
  reason: 'Falta contrastar los pacientes con el censo histórico de Eloísa.',
};
const fingerprint = (report, date, censusVerificationOverride) => {
  const coverage = report.coverage.find(d => d.date === date);
  const day = {
    date,
    state: coverage?.state,
    censusVerification: censusVerificationOverride ?? coverage?.censusVerification,
    documentaryReconstruction: coverage?.documentaryReconstruction,
  };
  return hash([
    2,
    date,
    report.rows
      .filter(r => r.date === date)
      .map(r => ({
        ...r,
        ...(r.verifiedContext ? { verifiedContext: { ...r.verifiedContext, revision: 0 } } : {}),
      }))
      .sort((a, b) => a.key.localeCompare(b.key)),
    day,
    report.observations,
    report.captures,
    report.corrections,
    report.dischargeAudit,
    report.exclusions || [],
  ]);
};
const validateReport = (report, approval, month) => {
  const b = bounds(month);
  if (
    report?.schemaVersion !== 1 ||
    report.from !== b.from ||
    report.to !== b.to ||
    !Array.isArray(report.rows) ||
    report.rows.length > 5000 ||
    !Array.isArray(report.coverage) ||
    report.coverage.length !== Number(b.to.slice(-2)) ||
    !Array.isArray(report.issues) ||
    report.issues.length ||
    report.rows.some(
      r =>
        !r ||
        typeof r.date !== 'string' ||
        !/^\d{4}-\d\d-\d\d$/.test(r.date) ||
        r.eligibility === 'por_revisar' ||
        r.date < b.from ||
        r.date > b.to
    ) ||
    approval?.policyVersion !== 2
  )
    fail('Se requiere un informe mensual oficial completo.');
  const now = hospitalDateTimeParts();
  const local = `${now.date} ${now.time}`;
  if (local < b.next + ' 12:00') fail('La ventana de aplicación del mes sigue abierta.');
  for (let i = 1; i <= Number(b.to.slice(-2)); i++) {
    const date = month + '-' + String(i).padStart(2, '0');
    const dayCoverage = report.coverage.find(d => d.date === date);
    const expectedFingerprint = approval.days.find(d => d.date === date)?.fingerprint;
    const fingerprintMatches =
      expectedFingerprint === fingerprint(report, date) ||
      (!dayCoverage?.censusVerification &&
        expectedFingerprint === fingerprint(report, date, LEGACY_PENDING_CENSUS_VERIFICATION));
    if (
      report.coverage.filter(
        d => d.date === date && d.state === 'disponible' && d.reconstructionApproval
      ).length !== 1 ||
      !fingerprintMatches
    )
      fail('El contenido cambió respecto del cierre aprobado.');
  }
};
const saveOfficialReport = async ({ hospital, data, actor }) => {
  if (!isAdminOrHospitalNurseRole(actor.role))
    fail('Review permission required.', 'permission-denied');
  if (data.hospitalId !== undefined || data.schemaVersion !== 1)
    fail('Invalid report request.', 'invalid-argument');
  const month = monthValue(data.month),
    report = data.report;
  const episodes = [
    ...new Set((report?.rows || []).map(r => r.clinicalEpisodeId).filter(Boolean)),
  ].sort();
  if (episodes.length > 500) fail('Too many episodes.');
  const ref = hospital.collection('cudyrOfficialReports').doc(month);
  const v3MonthRef = monthRef(hospital, month);
  return hospital.firestore.runTransaction(async tx => {
    const [review, prior, v3MonthSnap] = await Promise.all([
      tx.get(hospital.collection('cudyrVerifiedContexts').doc(month)),
      tx.get(ref),
      tx.get(v3MonthRef),
    ]);
    validateReport(report, review.data()?.censusApproval, month);
    // Reuse a single `sourceDocuments` read for both `sourceVersion` and `publicationVersion`
    // (halving transactional Firestore RPCs under concurrent publisher retries with identical hashes).
    const docs = await sourceDocuments(hospital, month, episodes, tx);
    const version = versionsForDocuments(hospital, docs).current;
    const correctionVersionRef = hospital
      .collection('cudyrArchiveVersions')
      .doc('dischargeCorrections');
    const archivePrefix = correctionVersionRef.path.slice(0, -'dischargeCorrections'.length);
    const baseDocs = docs.filter(
      doc => !doc.ref.path.startsWith(archivePrefix) || doc.ref.path === correctionVersionRef.path
    );
    const baseVersion = versionsForDocuments(hospital, baseDocs).current;
    const pubRef = hospital.collection('cudyrArchiveVersions').doc('dischargePublication');
    const progress = await tx.get(pubRef);
    const pubVersion = progress.exists ? hash([baseVersion, stamp(progress)]) : baseVersion;
    if (data.sourceVersion !== pubVersion)
      fail('Las fuentes cambiaron; vuelva a cargar el mes.', 'aborted');
    // Concurrent publishers reuse the same authoritative artifact; no last-writer replacement.
    if (
      prior.exists &&
      prior.data().policyVersion === POLICY &&
      prior.data().sourceVersion === version
    ) {
      const existing = prior.data();
      return {
        persisted: true,
        version: existing.version,
        savedAt: existing.savedAt,
        sourceVersion: version,
        report: existing.report,
      };
    }
    const clean = {
      ...report,
      coverage: report.coverage.map(day => ({
        ...day,
        reconstructionApproval: {
          approvedAt: review.data().censusApproval.approvedAt,
          approvedBy: review.data().censusApproval.approvedBy.name,
          reason: review.data().censusApproval.reason,
        },
      })),
    };
    delete clean.officialSnapshot;
    delete clean.loadedAt;
    delete clean.cacheVerificationRequired;
    const bytes = Buffer.from(JSON.stringify(clean));
    if (bytes.length > 8_000_000) fail('Report too large.', 'resource-exhausted');
    const packed = gzipSync(bytes);
    if (packed.length > 650_000) fail('Report archive too large.', 'resource-exhausted');
    const snapshot = {
      schemaVersion: 1,
      policyVersion: POLICY,
      month,
      sourceVersion: version,
      version: hash([version, clean]),
      savedAt: new Date().toISOString(),
      savedBy: actor,
      episodes,
      encoding: 'gzip-base64',
      report: packed.toString('base64'),
    };
    tx.create(ref.collection('versions').doc(snapshot.version), snapshot);
    tx.set(ref, snapshot);
    // P1-J: Ensure a concurrent v3 approval cannot overwrite a freshly committed v2 official report.
    if (v3MonthSnap?.exists && isV3MonthIndex(v3MonthSnap.data(), month)) {
      const idx = v3MonthSnap.data();
      const nextIdx = {
        ...idx,
        revision: (idx.revision || 0) + 1,
        updatedAt: snapshot.savedAt,
      };
      delete nextIdx.official;
      tx.set(v3MonthRef, nextIdx);
    }
    bumpMonthGuardInTx(tx, monthGuardRef(hospital, month), {
      month,
      kind: 'official-report-v2',
      operationId: snapshot.version,
      now: snapshot.savedAt,
    });
    return {
      persisted: true,
      version: snapshot.version,
      savedAt: snapshot.savedAt,
      sourceVersion: version,
      report: snapshot.report,
    };
  });
};
// A refreshed following-month workbook must not reopen a closed month when its
// only relevant column (the following first morning) is unchanged. Keep exact
// metadata validation for every other source and for the original workbooks.
const unchangedFollowingMorning = (docs, snapshot, month) => {
  const next = bounds(month).next;
  const savedAt = Date.parse(snapshot.savedAt);
  if (!Number.isFinite(savedAt)) return null;
  const sources = docs.filter(
    doc =>
      doc.ref.path.includes('/cudyrMonthlySupplements/') && doc.data()?.month === next.slice(0, 7)
  );
  const prior = sources.filter(doc => Date.parse(doc.data().importedAt) <= savedAt);
  const added = sources.filter(doc => Date.parse(doc.data().importedAt) > savedAt);
  if (!prior.length || !added.length) return null;
  const column = doc => {
    const source = doc.data();
    if (
      source.capture?.source !== 'extension_monthly_report' ||
      !Array.isArray(source.report?.patients)
    )
      return null;
    const entries = [];
    for (const patient of source.report.patients) {
      if (!Array.isArray(patient.days)) return null;
      const cells = patient.days.filter(day => day.sourceDate === next);
      if (cells.length !== 1) return null;
      const category = cells[0].category;
      // Later admissions add blank rows to the workbook, not applications to
      // the already closed night. Any added/removed/changed positive invalidates.
      if (category) entries.push(JSON.stringify([patient.document, patient.patientName, category]));
    }
    return JSON.stringify(entries.sort());
  };
  prior.sort((a, b) => Date.parse(b.data().importedAt) - Date.parse(a.data().importedAt));
  const expected = column(prior[0]);
  if (expected === null || added.some(doc => column(doc) !== expected)) return null;
  const excluded = new Set(added.map(doc => doc.ref.path));
  return docs.filter(doc => !excluded.has(doc.ref.path));
};
// Restore binding: written only by the operational attestation in cudyrOfficialRestore.js,
// read here so a restored database can serve its official artifact.
const digest = value => {
  const encode = item => {
    if (item === null) return ['null'];
    if (typeof item === 'string' || typeof item === 'boolean') return [typeof item, item];
    if (typeof item === 'bigint') return ['integer', String(item)];
    if (typeof item === 'number') {
      if (Number.isInteger(item) && !Number.isSafeInteger(item))
        throw new Error('restore_unsafe_integer');
      return ['number', Object.is(item, -0) ? '-0' : String(item)];
    }
    if (Array.isArray(item)) return ['array', item.map(encode)];
    if (Buffer.isBuffer(item)) return ['bytes', item.toString('base64')];
    if (item instanceof Date) return ['date', item.toISOString()];
    if (item && typeof item.toDate === 'function' && Number.isInteger(item.nanoseconds))
      return ['timestamp', String(item.seconds), item.nanoseconds];
    if (
      item &&
      (Object.getPrototypeOf(item) === Object.prototype || Object.getPrototypeOf(item) === null)
    )
      return [
        'map',
        Object.keys(item)
          .sort()
          .map(key => [key, encode(item[key])]),
      ];
    throw new Error('restore_unsupported_value');
  };
  return createHash('sha256')
    .update(JSON.stringify(encode(value)))
    .digest('hex');
};
// Use typed protobuf fields for the operational comparison: data() merges integers/doubles.
// Fail closed on SDK changes; emulator acceptance guards this internal SDK adapter.
const documentFields = doc => {
  if (!doc.exists) return null;
  const fields = doc.toDocumentProto?.().fields;
  if (!fields || typeof fields !== 'object') throw new Error('restore_typed_snapshot_unavailable');
  return fields;
};
const databaseName = hospital =>
  `projects/${hospital.firestore.projectId}/databases/${hospital.firestore.databaseId}`;
const matchesRestoreBinding = (binding, hospital, month, snapshot, current, artifact) =>
  binding?.schemaVersion === 1 &&
  binding.database === databaseName(hospital) &&
  binding.hospital === hospital.path &&
  binding.month === month &&
  binding.restoredSourceVersion === current &&
  binding.originalSourceVersion === snapshot.sourceVersion &&
  binding.reportVersion === snapshot.version &&
  binding.artifactHash === digest(documentFields(artifact));

/**
 * Single authoritative Policy v2 validity check shared between `readOfficialReport` and
 * Policy v3 approval (`approveCudyrMonthV3InTx`), covering exact source version, unchanged
 * following-morning workbook, and operational restore binding.
 */
const resolveOfficialV2StateInTx = async (hospital, month, tx, knownEpisodes = []) => {
  const doc = await tx.get(hospital.collection('cudyrOfficialReports').doc(month));
  const snapshot = doc.data();
  if (!doc.exists || !snapshot || snapshot.policyVersion !== POLICY) {
    return { active: false, doc, snapshot: null, versions: null };
  }
  const episodes = snapshot.episodes || knownEpisodes || [];
  if (
    !Array.isArray(episodes) ||
    episodes.length > 500 ||
    episodes.some(id => typeof id !== 'string' || id.length > 120)
  ) {
    fail('Invalid episodes.', 'invalid-argument');
  }
  const versions = await sourceVersions(hospital, month, episodes, tx);
  const originalMatches =
    snapshot.sourceVersion === versions.current ||
    Boolean(versions.legacy && snapshot.sourceVersion === versions.legacy);
  let followingMorningMatches = false;
  if (!originalMatches) {
    const documents = await sourceDocuments(hospital, month, episodes, tx, true);
    const unchanged = unchangedFollowingMorning(documents, snapshot, month);
    if (unchanged) {
      const previous = versionsForDocuments(hospital, unchanged);
      followingMorningMatches =
        snapshot.sourceVersion === previous.current ||
        Boolean(previous.legacy && snapshot.sourceVersion === previous.legacy);
    }
  }
  let restoredMatches = false;
  if (!originalMatches && !followingMorningMatches) {
    const binding = await tx.get(
      hospital
        .collection('cudyrOfficialReports')
        .doc(month)
        .collection('restorations')
        .doc(versions.current)
    );
    restoredMatches = matchesRestoreBinding(
      binding.data(),
      hospital,
      month,
      snapshot,
      versions.current,
      doc
    );
  }
  return {
    active: originalMatches || followingMorningMatches || restoredMatches,
    doc,
    snapshot,
    versions,
  };
};

const readOfficialReport = async (hospital, data) => {
  if (data.hospitalId !== undefined) fail('Invalid report request.', 'invalid-argument');
  const month = monthValue(data.month);
  return hospital.firestore.runTransaction(async tx => {
    const state = await resolveOfficialV2StateInTx(hospital, month, tx, data.episodes || []);
    if (!state.active || !state.snapshot) {
      return { state: 'missing', sourceVersion: await publicationVersion(hospital, month, tx) };
    }
    const { snapshot } = state;
    const version = snapshot.sourceVersion;
    return {
      state: data.knownVersion === snapshot.version ? 'unchanged' : 'ready',
      sourceVersion: version,
      version: snapshot.version,
      savedAt: snapshot.savedAt,
      ...(data.knownVersion === snapshot.version
        ? {}
        : { encoding: snapshot.encoding, report: snapshot.report }),
    };
  });
};
/**
 * R7-07: Verifies the SHA-256 integrity of a Policy v2 official report payload (`hash([sourceVersion, parsed]) === version`)
 * before trusting its decompressed rows or totals on the server.
 */
const verifyAndUnpackOfficialReport = official => {
  if (!official?.report || !official?.version || !official?.sourceVersion) return null;
  try {
    const parsed = JSON.parse(
      gunzipSync(Buffer.from(String(official.report), 'base64')).toString('utf8')
    );
    if (hash([official.sourceVersion, parsed]) !== official.version) return null;
    return parsed;
  } catch {
    return null;
  }
};

module.exports = {
  saveOfficialReport,
  readOfficialReport,
  verifyAndUnpackOfficialReport,
  resolveOfficialV2StateInTx,
  unchangedFollowingMorning,
  sourceVersion,
  sourceVersions,
  sourceDocuments,
  versionsForDocuments,
  validateReport,
  fingerprint,
  bounds,
  databaseName,
  digest,
  documentFields,
  matchesRestoreBinding,
};
