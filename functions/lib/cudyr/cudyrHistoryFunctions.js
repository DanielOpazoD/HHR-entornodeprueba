const { saveReadView, readReadView } = require('./cudyrReadViewStore');
const { saveOfficialReport, readOfficialReport } = require('./cudyrOfficialReportStore');
const { readMonthProjection } = require('./cudyrMonthStore');
const { readIndicatorSummary, readRecoveryPlan } = require('./cudyrMonthQueries');
const {
  readMonthIndicesForDatesInTx,
  applyDirtyMarksToMonthsInTx,
  readMonthIndicesForEpisodeInTx,
} = require('./cudyrMonthInvalidation');
const { dischargeKey } = require('./cudyrDischargeContract');
const { addCalendarDays, hospitalDateTimeParts } = require('../hospitalCalendarDay');

const MAX_PLACEMENT_INVALIDATION_DAYS = 366;
const MAX_PLACEMENT_INVALIDATION_MONTHS = 24;

const parsePlacementTimestampMs = value => {
  if (typeof value !== 'string') return null;
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  if (year < 1900) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
};

/**
 * R4-05: Collects clinical dates AND calendar months covered by `capture.sourcePlacements` so
 * archiving a historical placement receipt (even with 0 evaluations) bumps `monthGuard` and
 * invalidates mutable nights in earlier months (aligned with client 366-day window).
 */
const collectPlacementAffectedRange = (placements, authorityDate) => {
  const dates = new Set();
  const months = new Set();
  if (!Array.isArray(placements) || !placements.length || !authorityDate) {
    return { dates: [], months: [] };
  }
  for (const placement of placements) {
    const startMs = parsePlacementTimestampMs(placement?.sourceStartAt);
    if (startMs === null) continue;
    const startDay = hospitalDateTimeParts(new Date(startMs)).date;
    const endMs = parsePlacementTimestampMs(placement?.sourceEndAt);
    const rawEndDay = endMs !== null ? hospitalDateTimeParts(new Date(endMs)).date : authorityDate;
    const clampedEnd = rawEndDay < authorityDate ? rawEndDay : authorityDate;
    const beginDay = addCalendarDays(startDay, -1);
    const earliestDate = addCalendarDays(clampedEnd, -MAX_PLACEMENT_INVALIDATION_DAYS);
    if (beginDay < earliestDate) dates.add(beginDay);
    let cursor = beginDay > earliestDate ? beginDay : earliestDate;
    let dayGuard = 0;
    while (cursor <= clampedEnd && dayGuard <= MAX_PLACEMENT_INVALIDATION_DAYS + 2) {
      dates.add(cursor);
      cursor = addCalendarDays(cursor, 1);
      dayGuard += 1;
    }
    let mCursor = beginDay.slice(0, 7);
    const mEnd = clampedEnd.slice(0, 7);
    let monthGuard = 0;
    while (mCursor <= mEnd && monthGuard < MAX_PLACEMENT_INVALIDATION_MONTHS) {
      months.add(mCursor);
      const [y = 2026, m = 1] = mCursor.split('-').map(Number);
      mCursor = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
      monthGuard += 1;
    }
  }
  return { dates: [...dates].sort(), months: [...months].sort() };
};
const {
  saveCudyrVerifiedContext,
  readCudyrVerifiedContext,
} = require('./cudyrVerifiedContextStore');
const { saveCudyrCensusSource, readCudyrCensusSources } = require('./cudyrCensusSourceStore');
const { saveCudyrExclusion, readCudyrExclusions } = require('./cudyrExclusionStore');
const { HttpsError } = require('firebase-functions/v2/https');
const { isDeepStrictEqual } = require('node:util');
const { FieldPath } = require('firebase-admin/firestore');
const { HOSPITAL_ID, getHospitalRef } = require('../runtime/runtimeConfig');
const { createSantiagoCallable } = require('../runtime/santiagoCallable');
const { isAdminOrHospitalNurseRole } = require('../auth/rolePredicates');
const {
  assertAuthorizedDailyRecordWriter,
} = require('../daily-record/dailyRecordWriteAuthorityFunctions');
const { assertCudyrArchiveAuthority } = require('../rayen/rayenClinicalBatchAuthority');
const {
  parseArchiveRequest,
  parseHistoryQuery,
  evaluationKey,
  observationKey,
  owningCensusDate,
} = require('./cudyrHistoryContract');
const { episodeContext } = require('./cudyrHistoryContext');
const { captureKey } = require('./cudyrCaptureContract');
const { writeCaptureManifest } = require('./cudyrCaptureManifest');
const { readEpisodeCaptures } = require('./cudyrPlacementContract');
const { saveDischargeCorrection } = require('./cudyrDischargeStore');
const { readDischargeCorrections, readDischargeAudit } = require('./cudyrDischargeRead');
const {
  saveCudyrSupplement,
  readCudyrSupplements,
  readCudyrSupplementFile,
} = require('./cudyrSupplementStore');
const { saveCudyrReview, readCudyrReviews } = require('./cudyrReviewStore');

const createCudyrHistoryFunctions = ({
  firestore,
  resolveRoleForEmail,
  hasCallableClinicalAccess,
}) => {
  const hospital = getHospitalRef(firestore);
  const history = hospital.collection('cudyrHistory');
  const captures = hospital.collection('cudyrCaptures');
  const runArchiveTransaction = async write => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await firestore.runTransaction(write);
      } catch (error) {
        const errorRecord = typeof error === 'object' && error !== null ? error : null;
        const errorCode = errorRecord && 'code' in errorRecord ? errorRecord.code : undefined;
        const errorDetails =
          errorRecord && 'details' in errorRecord ? errorRecord.details : undefined;
        const errorMessage = String(
          errorRecord && 'message' in errorRecord ? errorRecord.message : undefined
        );
        // Concurrent creates of an absent content-addressed document can surface as gRPC 6.
        // Emulator 1.20.4 also returns gRPC 3 for a closed transaction, unlike the SDK's
        // retryable "transaction has expired" response. Restrict this compatibility case
        // to loopback emulators; other INVALID_ARGUMENT errors must still fail immediately.
        const closedEmulatorTransaction =
          errorCode === 3 &&
          /^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || '') &&
          (errorDetails || errorMessage.replace(/^3 INVALID_ARGUMENT: /, '')) ===
            'Transaction is invalid or closed.';
        // Reread the entire authority and archive; never turn this error into an assumed ack.
        if ((errorCode !== 6 && !closedEmulatorTransaction) || attempt >= 2) throw error;
      }
    }
  };
  const archiveCudyrHistoryHandler = async (data, context) => {
    const { email, role } = await assertAuthorizedDailyRecordWriter({
      context,
      resolveRoleForEmail,
    });
    const auth = context.auth;
    if (!auth) {
      throw new HttpsError('unauthenticated', 'Authentication required.');
    }
    const actor = {
      uid: auth.uid,
      email,
      role,
      name: String(auth.token?.name || email).slice(0, 200),
    };
    if (data?.kind === 'save-read-view') return saveReadView({ hospital, data, uid: auth.uid });
    if (data?.kind === 'save-official-report')
      return saveOfficialReport({
        hospital,
        data,
        actor,
      });
    if (data?.kind === 'save-daily-exclusion') {
      if (!isAdminOrHospitalNurseRole(role))
        throw new HttpsError('permission-denied', 'Review permission is required.');
      return saveCudyrExclusion({
        hospital,
        data,
        runTransaction: runArchiveTransaction,
        actor,
      });
    }
    if (data?.kind === 'save-monthly-review' || data?.kind === 'save-verified-context') {
      if (!isAdminOrHospitalNurseRole(role))
        throw new HttpsError('permission-denied', 'Review permission is required.');
      return (data.kind === 'save-verified-context' ? saveCudyrVerifiedContext : saveCudyrReview)({
        hospital,
        data,
        runTransaction: runArchiveTransaction,
        actor,
      });
    }
    if (data?.kind === 'import-monthly-supplement' || data?.kind === 'import-daily-census-source') {
      if (!isAdminOrHospitalNurseRole(role))
        throw new HttpsError('permission-denied', 'Monthly import permission is required.');
      return (
        data.kind === 'import-daily-census-source' ? saveCudyrCensusSource : saveCudyrSupplement
      )({
        hospital,
        data,
        runTransaction: runArchiveTransaction,
        actor,
      });
    }
    if (data?.kind === 'correct-discharge') {
      if (!isAdminOrHospitalNurseRole(role))
        throw new HttpsError('permission-denied', 'Discharge editing permission is required.');
      return saveDischargeCorrection({
        firestore,
        hospital,
        data,
        runTransaction: runArchiveTransaction,
        actor,
      });
    }
    const payload = parseArchiveRequest(data);
    const entries = payload.evaluations.map(evaluation => ({
      evaluation,
      id: observationKey(HOSPITAL_ID, evaluation),
      eventKey: evaluationKey(HOSPITAL_ID, evaluation),
    }));
    const observationRefs = entries.map(entry => history.doc(entry.id));
    const observationIds = entries.map(entry => entry.id);
    const captureRefs = payload.capture
      ? [
          captures.doc(captureKey(HOSPITAL_ID, payload.authorityDate, payload.capture)),
          hospital
            .collection('cudyrCaptureManifests')
            .doc(captureKey(HOSPITAL_ID, payload.authorityDate, { ...payload.capture, part: 0 })),
        ]
      : [];
    const [receiptRef, manifestRef] = captureRefs;
    const results = await runArchiveTransaction(async transaction => {
      const [recordSnapshot, policySnapshot] = await transaction.getAll(
        hospital.collection('dailyRecords').doc(payload.authorityDate),
        hospital.collection('settings').doc('rayenImportPolicy')
      );
      if (!recordSnapshot.exists)
        throw new HttpsError('failed-precondition', 'Synchronization census is missing.');
      const record = recordSnapshot.data();
      assertCudyrArchiveAuthority({
        record,
        policySnapshot,
        payload: {
          date: payload.authorityDate,
          authorityDate: payload.authorityDate,
          runId: payload.runId,
          mode: 'enforced',
        },
      });
      // parseCapture guarantees all observations in a capture belong to its episode.
      const receiptContext = payload.capture
        ? episodeContext(record, payload.capture.clinicalEpisodeId)
        : null;
      const contexts = entries.map(
        ({ evaluation }) => receiptContext ?? episodeContext(record, evaluation.clinicalEpisodeId)
      );
      // Read evidence only after authority succeeds. getAll preserves the reference order.
      // Include D-1 whenever a capture receipt is archived: a post-noon D+1 empty capture
      // proves absence for D (including across month boundaries). `onlyMutable: true` ensures
      // already-conforme days are never reopened.
      const placementRange = collectPlacementAffectedRange(
        payload.capture?.sourcePlacements,
        payload.authorityDate
      );
      // R12-01: Also inspect retroactive movement contexts (`discharges`/`transfers`/`cma`) in
      // `captureContexts` even when `sourcePlacements` is absent, marking affected earlier days &
      // months dirty AND bumping `monthGuard_{m}` during concurrent first materialization!
      const allContextItems = [...(receiptContext || []), ...contexts.flat()].filter(Boolean);
      const movementDates = [];
      const movementMonths = new Set();
      const episodeLookupIds = new Set();
      if (payload.capture?.clinicalEpisodeId && payload.capture?.sourcePlacements?.length > 0) {
        episodeLookupIds.add(payload.capture.clinicalEpisodeId);
      }
      for (const ctx of allContextItems) {
        if (!['discharges', 'transfers', 'cma'].includes(ctx?.section)) continue;
        if (ctx.clinicalEpisodeId) episodeLookupIds.add(ctx.clinicalEpisodeId);
        const startIso = [ctx.movementDate, ctx.admissionDate]
          .filter(v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v))
          .sort()[0];
        if (typeof ctx.movementDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(ctx.movementDate)) {
          movementDates.push(ctx.movementDate, addCalendarDays(ctx.movementDate, -1));
        }
        if (startIso && startIso <= payload.authorityDate) {
          let cursor = startIso.slice(0, 7);
          const endMonth = payload.authorityDate.slice(0, 7);
          let guardCount = 0;
          while (cursor <= endMonth && guardCount < 12) {
            movementMonths.add(cursor);
            const [y = 2026, m = 1] = cursor.split('-').map(Number);
            cursor = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
            guardCount += 1;
          }
        }
      }
      const affectedDates = [
        ...new Set([
          payload.authorityDate,
          ...(payload.capture ? [addCalendarDays(payload.authorityDate, -1)] : []),
          ...placementRange.dates,
          ...movementDates,
          ...entries.flatMap(({ evaluation }) => {
            const owning = owningCensusDate(evaluation.recordedAt);
            const appDate = hospitalDateTimeParts(new Date(evaluation.recordedAt)).date;
            return evaluation.isDeleted || appDate === owning
              ? [owning, addCalendarDays(owning, -1)]
              : [owning];
          }),
        ]),
      ];
      const combinedExtraMonths = [
        ...new Set([...placementRange.months, ...movementMonths]),
      ].sort();
      const episodeLookupList = [...episodeLookupIds].sort();
      const [existing, monthMap, episodeMonthGroups] = await Promise.all([
        transaction.getAll(...observationRefs, ...captureRefs),
        readMonthIndicesForDatesInTx(transaction, hospital, affectedDates, combinedExtraMonths),
        episodeLookupList.length
          ? Promise.all(
              episodeLookupList.map(epId =>
                readMonthIndicesForEpisodeInTx(transaction, hospital, epId)
              )
            )
          : Promise.resolve([]),
      ]);
      const [receiptSnapshot, manifestSnapshot] = existing.slice(entries.length);
      if (
        receiptSnapshot?.exists &&
        (!isDeepStrictEqual(receiptSnapshot.data().capture, payload.capture) ||
          JSON.stringify(receiptSnapshot.data().observationIds) !== JSON.stringify(observationIds))
      )
        throw new HttpsError('already-exists', 'Capture identity has different content.');
      const now = new Date().toISOString();
      const hasNewReceipt = Boolean(receiptRef && !receiptSnapshot.exists);
      if (hasNewReceipt) {
        const receipt = {
          schemaVersion: 1,
          id: receiptRef.id,
          censusDate: payload.authorityDate,
          capture: payload.capture,
          observationIds,
          captureContexts: receiptContext,
          receivedAt: now,
          receivedBy: email,
          verifiedRunId: payload.runId,
        };
        if (Buffer.byteLength(JSON.stringify(receipt), 'utf8') > 40_000)
          throw new HttpsError('resource-exhausted', 'CUDYR receipt exceeds its size limit.');
        transaction.create(receiptRef, receipt);
      }
      if (manifestRef)
        writeCaptureManifest(transaction, manifestRef, manifestSnapshot, payload, observationIds);
      let recordedNew = false;
      const mapped = entries.map(({ evaluation, id, eventKey }, index) => {
        const ref = observationRefs[index];
        if (existing[index].exists) {
          // Identical source content is immutable. Updating verification cannot erase its author.
          if (now >= existing[index].data().lastVerifiedAt) {
            transaction.update(ref, {
              lastVerifiedAt: now,
              lastVerifiedRunId: payload.runId,
            });
          }
          return { id, eventKey, status: 'already-recorded' };
        }
        recordedNew = true;
        const observation = {
          schemaVersion: 1,
          id,
          eventKey,
          evaluation,
          censusDate: owningCensusDate(evaluation.recordedAt),
          attributionRule: 'hhr-night-v1',
          firstCapturedAt: now,
          lastVerifiedAt: now,
          firstCapturedBy: email,
          firstCaptureRunId: payload.runId,
          lastVerifiedRunId: payload.runId,
          captureCensusDate: payload.authorityDate,
          captureContexts: contexts[index],
        };
        // Bounds a 100-row callable page below its response-size limit, including context.
        if (Buffer.byteLength(JSON.stringify(observation), 'utf8') > 40_000) {
          throw new HttpsError('resource-exhausted', 'CUDYR observation exceeds its size limit.');
        }
        transaction.create(ref, observation);
        return { id, eventKey, status: 'recorded' };
      });
      if (recordedNew || hasNewReceipt) {
        const extraEpisodeDates = [];
        const extraEpisodeMonths = [];
        episodeLookupList.forEach((epId, idx) => {
          const epKey = dischargeKey(epId);
          for (const monthDoc of episodeMonthGroups[idx] || []) {
            if (!monthDoc?.exists) continue;
            const idxData = monthDoc.data();
            if (!idxData?.month || !idxData?.days) continue;
            if (!monthMap.has(idxData.month)) {
              monthMap.set(idxData.month, {
                ref: monthDoc.ref,
                guardRef: hospital
                  .collection('cudyrArchiveVersions')
                  .doc(`monthGuard_${idxData.month}`),
                snap: monthDoc,
              });
            }
            extraEpisodeMonths.push(idxData.month);
            for (const [d, entry] of Object.entries(idxData.days)) {
              if (Array.isArray(entry?.episodeKeys) && entry.episodeKeys.includes(epKey)) {
                extraEpisodeDates.push(d);
              }
            }
          }
        });
        const allArchiveDates = [...new Set([...affectedDates, ...extraEpisodeDates])];
        applyDirtyMarksToMonthsInTx(transaction, monthMap, {
          dates: allArchiveDates,
          months: [
            ...new Set([
              ...combinedExtraMonths,
              ...extraEpisodeMonths,
              ...allArchiveDates.map(d => d.slice(0, 7)),
            ]),
          ],
          kind: 'archive-cudyr',
          operationId: payload.runId,
          onlyMutable: true,
          forceGuardBump: true,
          now,
        });
      }
      return mapped;
    });
    return {
      success: true,
      persisted: true,
      results,
      ...(receiptRef ? { captureReceiptId: receiptRef.id } : {}),
    };
  };

  const readCudyrHistoryHandler = async (data, context) => {
    if (!context.auth) throw new HttpsError('unauthenticated', 'Sign in to read CUDYR history.');
    if (!(await hasCallableClinicalAccess(context))) {
      throw new HttpsError('permission-denied', 'Clinical access is required.');
    }
    if (data?.kind === 'month-projection') return readMonthProjection(hospital, data);
    if (data?.kind === 'indicator-summary') return readIndicatorSummary(hospital, data);
    if (data?.kind === 'recovery-plan') return readRecoveryPlan(hospital, data);
    if (data?.kind === 'read-view') return readReadView(hospital, data, context.auth.uid);
    if (data?.kind === 'official-report') return readOfficialReport(hospital, data);
    if (data?.kind === 'daily-exclusions') return readCudyrExclusions(hospital, data);
    if (data?.kind === 'episode-captures') return readEpisodeCaptures(captures, data);
    if (data?.kind === 'discharge-corrections') return readDischargeCorrections(hospital, data);
    if (data?.kind === 'discharge-audit') return readDischargeAudit(hospital, data);
    if (data?.kind === 'verified-context') return readCudyrVerifiedContext(hospital, data);
    if (data?.kind === 'monthly-reviews') return readCudyrReviews(hospital, data);
    if (data?.kind === 'daily-census-sources') return readCudyrCensusSources(hospital, data);
    if (data?.kind === 'monthly-supplements') return readCudyrSupplements(hospital, data);
    if (data?.kind === 'monthly-supplement-file') return readCudyrSupplementFile(hospital, data);
    const { from, to, limit, cursor, kind } = parseHistoryQuery(data);
    let query = (kind === 'captures' ? captures : history)
      .where('censusDate', '>=', from)
      .where('censusDate', '<=', to)
      .orderBy('censusDate')
      .orderBy(FieldPath.documentId());
    if (cursor) query = query.startAfter(cursor.date, cursor.id);
    const snapshot = await query.limit(limit + 1).get();
    const page = snapshot.docs.slice(0, limit).map(doc => doc.data());
    const last = page.at(-1);
    return {
      ...(kind === 'captures' ? { captures: page } : { observations: page }),
      nextCursor: snapshot.size > limit && last ? { date: last.censusDate, id: last.id } : null,
    };
  };

  const archiveCudyrHistorySantiago = createSantiagoCallable(archiveCudyrHistoryHandler, {
    memory: '1GiB',
    cpu: 1,
    concurrency: 10,
  });
  const readCudyrHistorySantiago = createSantiagoCallable(readCudyrHistoryHandler, {
    memory: '1GiB',
    cpu: 1,
    concurrency: 10,
    timeoutSeconds: 120,
  });
  return {
    archiveCudyrHistorySantiago,
    readCudyrHistorySantiago,
  };
};

module.exports = { createCudyrHistoryFunctions };
