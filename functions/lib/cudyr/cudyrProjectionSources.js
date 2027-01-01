const { FieldPath } = require('firebase-admin/firestore');
const { addCalendarDays } = require('../hospitalCalendarDay');
const { dischargeKey, dischargeAuditKey } = require('./cudyrDischargeContract');
const { readCudyrSupplements } = require('./cudyrSupplementStore');
const { readCudyrCensusSources } = require('./cudyrCensusSourceStore');
const {
  hasMismatchedDocId,
  observationEvidenceDigest,
  captureEvidenceDigest,
  correctionEvidenceDigest,
  auditEvidenceDigest,
  supplementEvidenceDigest,
  censusSourceEvidenceDigest,
  txGetAllDocs,
  hydrateAndVerifyDayPayloadsEvidence,
} = require('./cudyrEvidenceIntegrity');

const EPISODE_BATCH_SIZE = 30;
const GET_ALL_CHUNK_SIZE = 100;

const monthBounds = month => {
  const [year, number] = month.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, number, 0)).getUTCDate();
  const from = `${month}-01`;
  const to = `${month}-${String(lastDay).padStart(2, '0')}`;
  const next = addCalendarDays(to, 1);
  const dates = Array.from(
    { length: lastDay },
    (_, index) => `${month}-${String(index + 1).padStart(2, '0')}`
  );
  return {
    from,
    to,
    next,
    lastDay,
    dates,
    months: [month, next.slice(0, 7)],
  };
};

const getAllDocs = async (hospital, refs, options) => {
  if (!refs.length) return [];
  const results = [];
  const useBatch = typeof hospital.firestore?.getAll === 'function';
  for (let index = 0; index < refs.length; index += GET_ALL_CHUNK_SIZE) {
    const chunk = refs.slice(index, index + GET_ALL_CHUNK_SIZE);
    const snaps = useBatch
      ? options
        ? await hospital.firestore.getAll(...chunk, options)
        : await hospital.firestore.getAll(...chunk)
      : await Promise.all(chunk.map(ref => ref.get()));
    results.push(...snaps);
  }
  return results;
};

const snapshotUpdateStamp = doc => {
  if (!doc || !doc.exists) return 'missing';
  if (
    doc.updateTime &&
    typeof doc.updateTime.seconds === 'number' &&
    typeof doc.updateTime.nanoseconds === 'number'
  ) {
    return `${doc.updateTime.seconds}:${doc.updateTime.nanoseconds}`;
  }
  const data = typeof doc.data === 'function' ? doc.data() : null;
  const lastUpdated =
    data?.lastUpdated && typeof data.lastUpdated.toDate === 'function'
      ? data.lastUpdated.toDate().toISOString()
      : String(data?.lastUpdated || '');
  return `present:${lastUpdated}:${data?.rayenSync?.at || ''}:${data?.cudyrUpdatedAt || ''}`;
};

const recordVersionFromRaw = (doc, normalized) => {
  if (!doc || !doc.exists || !normalized) return 'missing';
  return `present:${normalized.lastUpdated || ''}:${normalized.rayenSync?.at || ''}:${normalized.cudyrUpdatedAt || ''}`;
};

const readDailyRecordMetaStamps = async (hospital, dates) => {
  const uniqueDates = [...new Set(dates)];
  if (!uniqueDates.length) return new Map();
  const refs = uniqueDates.map(date => hospital.collection('dailyRecords').doc(date));
  const snaps = await getAllDocs(hospital, refs, {
    fieldMask: ['date', 'lastUpdated', 'rayenSync.at', 'cudyrUpdatedAt'],
  });
  const map = new Map();
  uniqueDates.forEach((date, idx) => {
    const snap = snaps[idx];
    map.set(date, {
      exists: Boolean(snap?.exists),
      stamp: snapshotUpdateStamp(snap),
    });
  });
  return map;
};

const readFullDailyRecords = async (
  hospital,
  dates,
  normalizeFirestoreDailyRecordDoc,
  liveNeighborDates = []
) => {
  const uniqueDates = [...new Set(dates)].sort();
  const targetSet = new Set(uniqueDates);
  const uniqueNeighbors = [...new Set(liveNeighborDates)]
    .filter(date => Boolean(date) && !targetSet.has(date))
    .sort();
  const allDates = [...uniqueDates, ...uniqueNeighbors];
  if (!allDates.length) {
    return {
      records: [],
      coverageByDate: new Map(),
      updateStamps: new Map(),
      liveNeighborRecords: [],
      liveNeighborDates: [],
    };
  }
  const refs = allDates.map(date => hospital.collection('dailyRecords').doc(date));
  const snaps = await getAllDocs(hospital, refs);
  const records = [];
  const coverageByDate = new Map();
  const updateStamps = new Map();
  const liveNeighborRecords = [];
  allDates.forEach((date, idx) => {
    const snap = snaps[idx];
    const stamp = snapshotUpdateStamp(snap);
    updateStamps.set(date, stamp);
    if (!targetSet.has(date)) {
      if (snap?.exists) {
        liveNeighborRecords.push(normalizeFirestoreDailyRecordDoc(snap.data() || {}, date));
      }
      return;
    }
    if (!snap?.exists) {
      coverageByDate.set(date, {
        date,
        state: 'sin_censo',
        lastSyncedAt: '',
        runId: '',
        recordVersion: 'missing',
      });
      return;
    }
    const normalized = normalizeFirestoreDailyRecordDoc(snap.data() || {}, date);
    records.push(normalized);
    coverageByDate.set(date, {
      date,
      state: 'disponible',
      lastSyncedAt: normalized.rayenSync?.at || '',
      runId: normalized.rayenSync?.runId || '',
      recordVersion: recordVersionFromRaw(snap, normalized),
    });
  });
  return {
    records,
    coverageByDate,
    updateStamps,
    liveNeighborRecords,
    liveNeighborDates: uniqueNeighbors,
  };
};

const normalizeEvidenceDoc = doc => {
  const raw = doc.data() || {};
  return {
    ...raw,
    id: doc.id,
    ...(hasMismatchedDocId(raw, doc.id) ? { _docIdMismatch: true } : {}),
  };
};

const readCollectionRange = async (collection, from, to) => {
  const snapshot = await collection
    .where('censusDate', '>=', from)
    .where('censusDate', '<=', to)
    .orderBy('censusDate')
    .orderBy(FieldPath.documentId())
    .get();
  // R12-04 & R14-01: Always key by Firestore `doc.id` (preserving compatibility when internal
  // `data.id` is omitted, while explicitly flagging `data.id !== doc.id` mismatches!).
  return snapshot.docs.map(normalizeEvidenceDoc);
};

const readAllSupplementsForMonths = async (hospital, months) => {
  const results = [];
  const uniqueMonths = [...new Set(months)];
  await Promise.all(
    uniqueMonths.map(async month => {
      let cursor;
      const seen = new Set();
      do {
        const page = await readCudyrSupplements(
          hospital,
          {
            month,
            limit: 100,
            ...(cursor ? { cursor } : {}),
          },
          { maxLimit: 100 }
        );
        results.push(...page.reports);
        cursor = page.nextCursor;
        if (cursor) {
          if (seen.has(cursor) || seen.size > 200)
            throw new Error('Supplement pagination could not complete.');
          seen.add(cursor);
        }
      } while (cursor);
    })
  );
  return results;
};

const readAllLegacyCensusSources = async (hospital, months, from, nextDay) => {
  const results = [];
  const uniqueMonths = [...new Set(months)];
  await Promise.all(
    uniqueMonths.map(async month => {
      let cursor;
      const seen = new Set();
      do {
        const page = await readCudyrCensusSources(hospital, {
          month,
          ...(cursor ? { cursor } : {}),
        });
        for (const report of page.reports || []) {
          if (report.date >= from && report.date <= nextDay) {
            results.push(report);
          }
        }
        cursor = page.nextCursor;
        if (cursor) {
          if (seen.has(cursor) || seen.size > 200)
            throw new Error('Legacy census source pagination could not complete.');
          seen.add(cursor);
        }
      } while (cursor);
    })
  );
  return results.sort(
    (a, b) => (a.date || '').localeCompare(b.date || '') || (a.id || '').localeCompare(b.id || '')
  );
};

const hasAnyLegacyCensusSources = async (hospital, from, nextDay) => {
  const snap = await hospital
    .collection('cudyrCensusSources')
    .where('date', '>=', from)
    .where('date', '<=', nextDay)
    .limit(1)
    .get();
  return !snap.empty;
};

const readAllExclusionsForMonth = async (hospital, month) => {
  const snap = await hospital
    .collection('cudyrDailyExclusions')
    .where('month', '==', month)
    .orderBy(FieldPath.documentId())
    .get();
  return snap.docs.map(doc => doc.data());
};

const readVerifiedContextForMonth = async (hospital, month) => {
  const doc = await hospital.collection('cudyrVerifiedContexts').doc(month).get();
  if (!doc.exists) return [];
  const { files: _files, ...review } = doc.data();
  return [review];
};

const readEpisodeCapturesAndCorrections = async (hospital, episodeIds) => {
  const uniqueIds = [...new Set(episodeIds.filter(Boolean))].sort();
  if (!uniqueIds.length) {
    return { captures: [], corrections: [], dischargeAudit: [], orphanDischargeMarkers: new Set() };
  }
  const batches = [];
  for (let index = 0; index < uniqueIds.length; index += EPISODE_BATCH_SIZE) {
    batches.push(uniqueIds.slice(index, index + EPISODE_BATCH_SIZE));
  }
  const capturesCol = hospital.collection('cudyrCaptures');
  const correctionsCol = hospital.collection('cudyrDischargeCorrections');
  const auditCol = hospital.collection('cudyrDischargeAudit');
  const archiveVerCol = hospital.collection('cudyrArchiveVersions');

  // R10-08: Query `cudyrDischargeAudit` AND `cudyrArchiveVersions/discharge-{key}` for ALL episodes
  // (not only surviving `corrections`) so deleting ONLY the current correction doc is always detected!
  const batchResults = await Promise.all(
    batches.map(async ids => {
      const [captureSnap, correctionSnaps, auditSnap, markerSnaps] = await Promise.all([
        capturesCol
          .where('capture.clinicalEpisodeId', 'in', ids)
          .orderBy(FieldPath.documentId())
          .get(),
        getAllDocs(
          hospital,
          ids.map(id => correctionsCol.doc(dischargeKey(id)))
        ),
        auditCol.where('clinicalEpisodeId', 'in', ids).orderBy(FieldPath.documentId()).get(),
        getAllDocs(
          hospital,
          ids.map(id => archiveVerCol.doc(`discharge-${dischargeKey(id)}`))
        ),
      ]);
      const orphanMarkers = [];
      ids.forEach((id, idx) => {
        const corrSnap = correctionSnaps[idx];
        const markerSnap = markerSnaps[idx];
        const markerData = markerSnap?.exists ? markerSnap.data() || {} : null;
        const markerOp = markerData?.operation || '';
        if (!corrSnap?.exists && markerOp) {
          orphanMarkers.push(id);
        } else if (corrSnap?.exists) {
          // R11-14 & R12-15: Every live discharge correction MUST have an intact marker whose
          // `clinicalEpisodeId` and `operation` match the current correction exactly!
          const corr = corrSnap.data();
          if (
            !markerData ||
            !corr?.operationId ||
            markerData.clinicalEpisodeId !== id ||
            markerOp !== dischargeAuditKey(id, corr.operationId)
          ) {
            orphanMarkers.push(id);
          }
        }
      });
      // R11-06: Flag missing/mismatched Firestore docId != entry.id OR duplicate entry.id across distinct audit docs!
      const seenAuditIds = new Set();
      for (const doc of auditSnap.docs) {
        const entry = doc.data() || {};
        const ep = entry.clinicalEpisodeId || '';
        if (ep && (entry.id !== doc.id || (entry.id && seenAuditIds.has(entry.id)))) {
          orphanMarkers.push(ep);
        }
        if (entry.id) seenAuditIds.add(entry.id);
      }
      return {
        captures: captureSnap.docs.map(normalizeEvidenceDoc),
        corrections: correctionSnaps.filter(s => s.exists).map(s => s.data()),
        dischargeAudit: auditSnap.docs.map(doc => {
          const { request: _request, correction: _correction, ...entry } = doc.data();
          return entry;
        }),
        orphanMarkers,
      };
    })
  );

  const captures = batchResults
    .flatMap(item => item.captures)
    .sort(
      (a, b) =>
        (a.censusDate || '').localeCompare(b.censusDate || '') ||
        (a.id || '').localeCompare(b.id || '')
    );
  const corrections = batchResults.flatMap(item => item.corrections);
  const dischargeAudit = batchResults.flatMap(item => item.dischargeAudit);
  const orphanDischargeMarkers = new Set(batchResults.flatMap(item => item.orphanMarkers));

  return {
    captures,
    corrections,
    dischargeAudit,
    orphanDischargeMarkers,
  };
};

/**
 * Loads only the Firestore sources needed to materialize `targetDates` within `month`,
 * reusing `frozenDays` as read-only context without fetching their `dailyRecords` except
 * for `liveNeighborDates` (live D+1 movements needed by mutable target days).
 *
 * @param {{
 *   hospital: any;
 *   month: string;
 *   from: string;
 *   to: string;
 *   targetDates: string[];
 *   liveNeighborDates?: string[];
 *   extraStampDates?: string[];
 *   frozenDays: any[];
 *   legacyCensusDates?: string[];
 *   probeLegacyCensus: boolean;
 *   normalizeFirestoreDailyRecordDoc: any;
 *   collectCudyrDailyFacts: any;
 *   isOfficialTimedDailyCudyrScore?: any;
 *   cudyrApplicationSourceDate?: any;
 * }} params
 */
const loadMonthProjectionSources = async ({
  hospital,
  month,
  from,
  to,
  targetDates,
  liveNeighborDates = [],
  extraStampDates = [],
  frozenDays,
  legacyCensusDates,
  probeLegacyCensus,
  normalizeFirestoreDailyRecordDoc,
  collectCudyrDailyFacts,
  isOfficialTimedDailyCudyrScore,
  cudyrApplicationSourceDate,
}) => {
  const nextDay = addCalendarDays(to, 1);
  const prevDay = addCalendarDays(from, -1);
  const supplementMonths = [...new Set([month, nextDay.slice(0, 7)])];
  const fullReadSet = new Set([...targetDates, ...liveNeighborDates]);
  const metaOnlyDates = [...new Set(extraStampDates)].filter(date => !fullReadSet.has(date));

  const [
    dailyResult,
    extraMetaStamps,
    rawObservations,
    rangeCaptures,
    exclusions,
    reviews,
    supplements,
    legacyExists,
  ] = await Promise.all([
    readFullDailyRecords(
      hospital,
      targetDates,
      normalizeFirestoreDailyRecordDoc,
      liveNeighborDates
    ),
    metaOnlyDates.length
      ? readDailyRecordMetaStamps(hospital, metaOnlyDates)
      : Promise.resolve(new Map()),
    // R9-06: Include `prevDay` (`from - 1`) in the history read so captures on `from` containing
    // legitimate 01:00 observations owned by `prevDay` verify cleanly without false positives!
    readCollectionRange(hospital.collection('cudyrHistory'), prevDay, nextDay),
    readCollectionRange(hospital.collection('cudyrCaptures'), from, to),
    readAllExclusionsForMonth(hospital, month),
    readVerifiedContextForMonth(hospital, month),
    readAllSupplementsForMonths(hospital, supplementMonths),
    legacyCensusDates && legacyCensusDates.length > 0
      ? Promise.resolve(true)
      : probeLegacyCensus
        ? hasAnyLegacyCensusSources(hospital, from, nextDay)
        : Promise.resolve(false),
  ]);

  const updateStamps = new Map(dailyResult.updateStamps);
  for (const [date, meta] of extraMetaStamps) {
    if (!updateStamps.has(date)) updateStamps.set(date, meta.stamp);
  }

  // R3-01: Extract live movements from EVERY D+1 neighbor of a mutable target date (including
  // edited conforme neighbors and month-boundary D+1), superseding stale frozen movements.
  const nextDayMovements = dailyResult.liveNeighborRecords.flatMap(record =>
    collectCudyrDailyFacts(record)
      .map(fact => fact.movement)
      .filter(Boolean)
  );

  const censusSources = legacyExists
    ? await readAllLegacyCensusSources(hospital, supplementMonths, from, nextDay)
    : [];
  const resolvedLegacyDates = [
    ...new Set(censusSources.map(item => item.date).filter(Boolean)),
  ].sort();

  const observations = rawObservations.filter(
    item => item.censusDate >= from && item.censusDate <= to
  );
  const nextDayObservations = rawObservations.filter(item => item.censusDate === nextDay);
  appendTimedDailyNeighborObservations({
    liveNeighborRecords: dailyResult.liveNeighborRecords,
    nextDay,
    nextDayObservations,
    collectCudyrDailyFacts,
    isOfficialTimedDailyCudyrScore,
    cudyrApplicationSourceDate,
  });

  const episodes = [
    ...new Set(
      [
        ...dailyResult.records
          .flatMap(record => collectCudyrDailyFacts(record))
          .map(fact => fact.patient.clinicalEpisodeId),
        ...frozenDays.flatMap(day => day.rows.map(row => row.clinicalEpisodeId)),
        ...observations.map(item => item.evaluation?.clinicalEpisodeId),
        ...rangeCaptures.map(item => item.capture?.clinicalEpisodeId),
        ...reviews.flatMap(review => (review.entries || []).map(entry => entry.clinicalEpisodeId)),
      ].filter(Boolean)
    ),
  ];

  const {
    captures: episodeCaptures,
    corrections,
    dischargeAudit,
    orphanDischargeMarkers,
  } = await readEpisodeCapturesAndCorrections(hospital, episodes);

  const captureMap = new Map(rangeCaptures.map(item => [item.id, item]));
  for (const receipt of episodeCaptures) captureMap.set(receipt.id, receipt);
  const captures = [...captureMap.values()];

  // R9-06, R9-07 & R9-08: Build complete observation lookup map for capture verification
  // (fetching any capture-referenced observation outside `[prevDay, nextDay]` in one batch).
  const allCaptureObsById = new Map();
  for (const obs of rawObservations) {
    if (obs?.id) allCaptureObsById.set(obs.id, obs);
  }
  const missingCaptureObsIds = [
    ...new Set(
      captures
        .flatMap(cap => (Array.isArray(cap.observationIds) ? cap.observationIds : []))
        .filter(oid => Boolean(oid) && !allCaptureObsById.has(oid))
    ),
  ].sort();
  if (missingCaptureObsIds.length > 0) {
    const extraSnaps = await getAllDocs(
      hospital,
      missingCaptureObsIds.map(id => hospital.collection('cudyrHistory').doc(id))
    );
    extraSnaps.forEach((snap, idx) => {
      if (snap?.exists) {
        const raw = snap.data() || {};
        const docId = missingCaptureObsIds[idx];
        allCaptureObsById.set(docId, {
          ...raw,
          id: docId,
          ...(hasMismatchedDocId(raw, docId) ? { _docIdMismatch: true } : {}),
        });
      }
    });
  }

  return {
    records: dailyResult.records,
    coverageByDate: dailyResult.coverageByDate,
    updateStamps,
    nextDayMovements,
    liveNeighborMovementDates: dailyResult.liveNeighborDates,
    loadedEpisodeIds: new Set(episodes),
    observations,
    nextDayObservations,
    allCaptureObsById,
    captures,
    corrections,
    dischargeAudit,
    orphanDischargeMarkers,
    exclusions,
    reviews,
    supplements,
    censusSources,
    legacyCensusDates: resolvedLegacyDates,
  };
};

/**
 * R8-03, R9-04 & R12-02: Projects timed official `evaluationScores.cudyr` from `dailyRecords/{nextDay}`
 * into `nextDayObservations` when `cudyrHistory` does not ALREADY contain a non-deleted evening
 * observation whose application source date is `nextDay` (never blocked by a dawn observation on D+2!).
 */
const appendTimedDailyNeighborObservations = ({
  liveNeighborRecords,
  nextDay,
  nextDayObservations,
  collectCudyrDailyFacts,
  isOfficialTimedDailyCudyrScore,
  cudyrApplicationSourceDate,
}) => {
  const nextDayEveningObsEpisodes = new Set(
    (nextDayObservations || [])
      .filter(
        obs =>
          obs?.evaluation &&
          !obs.evaluation.isDeleted &&
          obs.evaluation.category &&
          (cudyrApplicationSourceDate
            ? cudyrApplicationSourceDate(obs.evaluation.recordedAt) === nextDay
            : false)
      )
      .map(obs => obs.evaluation.clinicalEpisodeId)
      .filter(Boolean)
  );
  for (const neighborRec of liveNeighborRecords || []) {
    if (neighborRec?.date !== nextDay) continue;
    for (const fact of collectCudyrDailyFacts(neighborRec)) {
      const cudyrScore = fact.patient?.evaluationScores?.cudyr;
      const epId = fact.patient?.clinicalEpisodeId || '';
      if (epId && nextDayEveningObsEpisodes.has(epId)) continue;
      if (
        !cudyrScore ||
        !(isOfficialTimedDailyCudyrScore
          ? isOfficialTimedDailyCudyrScore(fact.patient, nextDay)
          : Boolean(cudyrScore.category && cudyrScore.recordedAt))
      ) {
        continue;
      }
      if (epId) nextDayEveningObsEpisodes.add(epId);
      nextDayObservations.push({
        _fromDailyRecord: true,
        id: `daily-eval:${nextDay}:${epId || fact.patient.rut || fact.placement?.bedId || ''}`,
        eventKey: `daily-eval:${nextDay}:${epId}:${cudyrScore.recordedAt}`,
        censusDate: nextDay,
        captureContexts: fact.patient.rut
          ? [
              {
                clinicalEpisodeId: epId,
                rut: fact.patient.rut,
                patientName: fact.patient.patientName || '',
              },
            ]
          : [],
        evaluation: {
          clinicalEpisodeId: epId,
          source: cudyrScore.source,
          category: cudyrScore.category,
          recordedAt: cudyrScore.recordedAt,
          author: cudyrScore.author || '',
          isDeleted: false,
        },
      });
    }
  }
};

/**
 * R9-05: Reads already-conforme / official claims on `nextDay` (day 1 of next month) so the
 * last day of `month` cannot steal an XLS cell already claimed by a frozen `nextDay` even if
 * `evaluationScores.cudyr` was later removed from live `dailyRecords/{nextDay}`!
 * @param {{
 *   hospital: any;
 *   nextDay: string;
 *   nextOfficialSnap: any;
 *   nextMonthIdxSnap: any;
 *   engine: any;
 *   readOfficialReport: any;
 *   verifyAndUnpackOfficialReport: any;
 *   isV3MonthIndex: any;
 *   dayRevisionRef: any;
 *   unpackDayRevision: any;
 *   verifyDayRevisionIntegrity: any;
 *   fail: any;
 *   usedBoundaryRevisions?: any[] | null;
 * }} params
 */
const loadNextMonthBoundaryClaims = async ({
  hospital,
  nextDay,
  nextOfficialSnap,
  nextMonthIdxSnap,
  engine,
  readOfficialReport,
  verifyAndUnpackOfficialReport,
  isV3MonthIndex,
  dayRevisionRef,
  unpackDayRevision,
  verifyDayRevisionIntegrity,
  fail,
  usedBoundaryRevisions = null,
}) => {
  const nextMonth = nextDay.slice(0, 7);
  let rows = [];
  let usedV2 = false;
  if (nextOfficialSnap?.exists && nextOfficialSnap.data()?.policyVersion === 2) {
    const official = await readOfficialReport(hospital, { month: nextMonth });
    if (official.state === 'ready') {
      const parsed = verifyAndUnpackOfficialReport(official);
      if (!parsed) {
        fail(
          `No se pudo verificar el cierre oficial siguiente ${nextMonth} para validar continuidad.`,
          'data-loss'
        );
      }
      rows = Array.isArray(parsed.rows) ? parsed.rows.filter(r => r?.date === nextDay) : [];
      usedV2 = true;
    }
  }
  // R10-02 & R17-05: Fall through stale Policy v2 to Policy v3, failing closed if the next-month
  // v3 index itself is corrupted or has a mismatched internal `month`!
  if (
    !usedV2 &&
    nextMonthIdxSnap?.exists &&
    nextMonthIdxSnap.data()?.policyVersion === 3 &&
    !isV3MonthIndex(nextMonthIdxSnap.data(), nextMonth)
  ) {
    fail(
      `Índice mensual CUDYR siguiente ${nextMonth} corrupto o con mes inconsistente.`,
      'data-loss'
    );
  }
  if (!usedV2 && nextMonthIdxSnap?.exists && isV3MonthIndex(nextMonthIdxSnap.data(), nextMonth)) {
    const nextEntry = nextMonthIdxSnap.data().days?.[nextDay];
    if (nextEntry && nextEntry.state === 'conforme' && !nextEntry.dirty) {
      const [revSnap] = await getAllDocs(hospital, [
        dayRevisionRef(hospital, nextMonth, nextDay, nextEntry.revision),
      ]);
      const unpacked = unpackDayRevision(revSnap);
      const valid = await verifyDayRevisionIntegrity(
        unpacked,
        nextEntry.revision,
        nextEntry.fingerprint,
        engine,
        nextDay,
        nextEntry
      );
      if (!valid || !unpacked?.payload?.rows) {
        fail(
          `Falta o no coincide la revisión persistida del día conforme siguiente ${nextDay}.`,
          'data-loss'
        );
      }
      if (Array.isArray(usedBoundaryRevisions)) {
        usedBoundaryRevisions.push({ month: nextMonth, date: nextDay, entry: nextEntry });
      }
      rows = unpacked.payload.rows;
    }
  }
  const syntheticClaims = [];
  for (const row of rows) {
    const claimsMonthly =
      row?.monthlyEvidence?.sourceDate === nextDay && row.monthlyEvidence.state === 'found';
    const claimsTimedEvening = Boolean(
      row?.evaluation?.category &&
      row.evaluation.recordedAt &&
      engine.cudyrApplicationSourceDate?.(row.evaluation.recordedAt) === nextDay
    );
    if (!claimsMonthly && !claimsTimedEvening) {
      continue;
    }
    const epId = row.clinicalEpisodeId || '';
    syntheticClaims.push({
      _fromDailyRecord: true,
      id: `next-month-claim:${nextDay}:${epId || row.rut || row.key || ''}`,
      eventKey: `next-month-claim:${nextDay}:${epId || row.rut || ''}`,
      censusDate: nextDay,
      captureContexts: row.rut
        ? [{ clinicalEpisodeId: epId, rut: row.rut, patientName: row.patientName || '' }]
        : [],
      evaluation: {
        clinicalEpisodeId: epId,
        source: 'Eloísa · Gestión de Camas',
        category: row.evaluation?.category || row.monthlyEvidence.category || 'C2',
        recordedAt: `${nextDay}T20:00:00-05:00`,
        author: '',
        isDeleted: false,
      },
    });
  }
  return syntheticClaims;
};

/**
 * Hydrates and verifies full audit/evidence arrays on demand (used when `detail: 'full'`).
 * @param {any} hospital
 * @param {any[]} dayPayloads
 * @param {string} [month]
 * @param {any} [officialMeta]
 * @param {Record<string, any> | null} [indexDays]
 * @param {((rows: any[]) => any) | null} [cudyrReportTotals]
 */
const hydrateFullMonthEvidence = (
  hospital,
  dayPayloads,
  month = '',
  officialMeta = null,
  indexDays = null,
  cudyrReportTotals = null
) =>
  hydrateAndVerifyDayPayloadsEvidence({
    hospital,
    dayPayloads,
    month,
    officialMeta,
    indexDays,
    cudyrReportTotals,
    readDocs: refs => getAllDocs(hospital, refs),
    readQuery: q => q.get(),
  });

/** Verifies all referenced audit/evidence docs inside the official approval transaction. */
const verifyDayPayloadsEvidenceInTx = (tx, hospital, dayPayloads) =>
  hydrateAndVerifyDayPayloadsEvidence({
    hospital,
    dayPayloads,
    readDocs: refs => txGetAllDocs(tx, refs),
    readQuery: q => tx.get(q),
  });

module.exports = {
  monthBounds,
  getAllDocs,
  snapshotUpdateStamp,
  readDailyRecordMetaStamps,
  readFullDailyRecords,
  readEpisodeCapturesAndCorrections,
  loadMonthProjectionSources,
  appendTimedDailyNeighborObservations,
  loadNextMonthBoundaryClaims,
  observationEvidenceDigest,
  captureEvidenceDigest,
  correctionEvidenceDigest,
  auditEvidenceDigest,
  supplementEvidenceDigest,
  censusSourceEvidenceDigest,
  hydrateFullMonthEvidence,
  verifyDayPayloadsEvidenceInTx,
};
