const { HttpsError } = require('firebase-functions/v2/https');
const { isAdminOrHospitalNurseRole } = require('../auth/rolePredicates');
const { digest, monthValue } = require('./cudyrSupplementContract');
const { hospitalDateTimeParts } = require('../hospitalCalendarDay');
const { approveCudyrMonthV3InTx } = require('./cudyrMonthQueries');
const {
  monthRef,
  monthGuardRef,
  bumpMonthGuardInTx,
  isV3MonthIndex,
} = require('./cudyrMonthInvalidation');
const fail = (message, code = 'invalid-argument') => {
  throw new HttpsError(
    /** @type {import('firebase-functions/v2/https').FunctionsErrorCode} */ (code),
    message
  );
};
const parseCensusApproval = data => {
  const month = monthValue(data.month);
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0));
  // Noon on the following day has elapsed in Pacific/Easter, including DST.
  const next = new Date(last.getTime() + 86400000).toISOString().slice(0, 10);
  const now = hospitalDateTimeParts();
  const local = `${now.date} ${now.time}`;
  if (
    data.hospitalId !== undefined ||
    data.schemaVersion !== 1 ||
    data.confirmed !== true ||
    (data.policyVersion !== undefined && ![1, 2, 3].includes(data.policyVersion)) ||
    data.action !== 'approve_census' ||
    local < next + ' 12:00' ||
    !Number.isSafeInteger(data.expectedRevision) ||
    data.expectedRevision < 0 ||
    (data.expectedMonthRevision !== undefined &&
      (!Number.isSafeInteger(data.expectedMonthRevision) || data.expectedMonthRevision < 0)) ||
    typeof data.operationId !== 'string' ||
    !/^[a-zA-Z0-9-]{16,100}$/.test(data.operationId) ||
    typeof data.reason !== 'string' ||
    data.reason.trim().length < 20 ||
    data.reason.length > 1800 ||
    !Array.isArray(data.days) ||
    data.days.length !== last.getUTCDate() ||
    data.entries !== undefined ||
    data.files !== undefined ||
    data.evaluation !== undefined
  )
    fail('Invalid reconstructed census approval.');
  const policyVersion = data.policyVersion === 3 ? 3 : data.policyVersion === 2 ? 2 : 1;
  const days = data.days.map((day, i) => {
    const date = `${month}-${String(i + 1).padStart(2, '0')}`;
    if (
      day.date !== date ||
      typeof day.fingerprint !== 'string' ||
      !/^[a-f0-9]{64}$/.test(day.fingerprint) ||
      (policyVersion === 3 && (!Number.isSafeInteger(day.revision) || day.revision < 1))
    )
      fail('Every day must have a unique ordered fingerprint.');
    return policyVersion === 3
      ? { date, revision: day.revision, fingerprint: day.fingerprint }
      : { date, fingerprint: day.fingerprint };
  });
  return {
    month,
    days,
    policyVersion,
    ...(data.expectedMonthRevision !== undefined
      ? { expectedMonthRevision: data.expectedMonthRevision }
      : {}),
    reason: data.reason.trim(),
    expectedRevision: data.expectedRevision,
    operationId: data.operationId,
  };
};

const VERIFICATIONS = ['reviewed_documentary_context', 'census_approval_only'];
// Authorized human attestation, not a claim of automatic source equality.
const saveCudyrCensusApproval = async ({ hospital, data, actor, runTransaction }) => {
  if (!isAdminOrHospitalNurseRole(actor.role))
    fail('Review permission required.', 'permission-denied');
  const input = parseCensusApproval(data);
  const ref = hospital.collection('cudyrVerifiedContexts').doc(input.month);
  const audit = ref.collection('revisions').doc(digest([actor.uid, input.operationId]));
  const requestHash = digest(input);
  return runTransaction(async tx => {
    if (input.policyVersion === 3) {
      return approveCudyrMonthV3InTx({
        tx,
        hospital,
        input,
        reviewRef: ref,
        auditRef: audit,
        requestHash,
        actor,
        now: new Date().toISOString(),
      });
    }
    const mRef = monthRef(hospital, input.month);
    const [receipt, prior, monthSnap] = await Promise.all([
      tx.get(audit),
      tx.get(ref),
      tx.get(mRef),
    ]);
    if (receipt.exists) {
      if (receipt.data().requestHash !== requestHash)
        fail('Operation content changed.', 'already-exists');
      return { persisted: true, revision: receipt.data().review.revision };
    }
    if (prior.exists && !VERIFICATIONS.includes(prior.data().verification))
      fail('Unknown monthly review.', 'failed-precondition');
    if ((prior.exists ? prior.data().revision : 0) !== input.expectedRevision)
      fail('La conciliación cambió; recargue antes de aprobar.', 'aborted');
    const now = new Date().toISOString();
    // A month that needed no documentary reconciliation must not claim one.
    const base = prior.exists
      ? prior.data()
      : {
          schemaVersion: 1,
          month: input.month,
          entries: [],
          files: [],
          reconstructedDays: [],
          reviewedBy: actor,
          updatedAt: now,
          verification: 'census_approval_only',
        };
    const review = {
      ...base,
      revision: input.expectedRevision + 1,
      censusApproval: {
        policyVersion: input.policyVersion,
        days: input.days,
        reason: input.reason,
        approvedAt: now,
        approvedBy: actor,
      },
    };
    // Preserve the original review author/date, documents and all episode corrections.
    tx.set(ref, review);
    tx.create(audit, {
      requestHash,
      action: 'approve_census',
      review,
      recordedAt: now,
    });
    // P1-J & R4-10: Keep v3 month index coherent when a v1/v2 approval commits:
    // remove `official`, clear every per-day v3 `approved` badge (so displaced v3 approvals never
    // linger as `reconstructionApproval`), and mark reconstructed days dirty.
    if (monthSnap?.exists && isV3MonthIndex(monthSnap.data(), input.month)) {
      const idx = monthSnap.data();
      const clearedDays = {};
      for (const [dayDate, dayEntry] of Object.entries(idx.days || {})) {
        if (!dayEntry?.approved) {
          clearedDays[dayDate] = dayEntry;
          continue;
        }
        const { approved: _removed, ...rest } = dayEntry;
        clearedDays[dayDate] = dayEntry.reconstructed
          ? {
              ...rest,
              dirty: {
                kind: 'approve-census-v2',
                operationId: input.operationId,
                at: now,
              },
            }
          : rest;
      }
      const nextIdx = {
        ...idx,
        revision: (idx.revision || 0) + 1,
        reviewRevision: review.revision,
        updatedAt: now,
        days: clearedDays,
      };
      delete nextIdx.official;
      tx.set(mRef, nextIdx);
    }
    bumpMonthGuardInTx(tx, monthGuardRef(hospital, input.month), {
      month: input.month,
      kind: 'approve-census-v2',
      operationId: input.operationId,
      now,
    });
    return { persisted: true, revision: review.revision };
  });
};
module.exports = { parseCensusApproval, saveCudyrCensusApproval };
