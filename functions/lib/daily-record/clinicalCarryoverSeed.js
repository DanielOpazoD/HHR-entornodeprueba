'use strict';

/**
 * Server-side trusted clinical carryover wrapper.
 *
 * The patient-level carryover seed (`seedPatient`) is compiled from the single TypeScript source
 * `src/services/repositories/clinicalCarryoverSeed.ts` by
 * `scripts/build-shared-functions-contracts.mjs` into `generated/sharedDailyRecordContracts.cjs`.
 */

const {
  seedClinicalCarryover: seedPatient,
} = require('../generated/sharedDailyRecordContracts.cjs');

/**
 * @template T
 * @param {T} value
 * @returns {T}
 */
const clone = value => JSON.parse(JSON.stringify(value));

/**
 * Called only for today's missing destination inside the authority transaction. Client values
 * are never clinical evidence: the prior snapshot is re-read on every transaction retry.
 *
 * @param {{
 *   candidate: DailyRecordDoc,
 *   requested: DailyRecordDoc,
 *   priorRecord: DailyRecordDoc | null | undefined,
 * }} params
 * @returns {DailyRecordDoc}
 */
const applyTrustedClinicalCarryover = ({ candidate, requested, priorRecord }) => {
  if (!priorRecord) return candidate;
  const priorPatients = Object.values(priorRecord.beds || {});
  /**
   * @param {DailyRecordPatientDoc | null | undefined} patient
   * @param {boolean} crib
   * @returns {DailyRecordPatientDoc | undefined}
   */
  const find = (patient, crib) => {
    const matches = priorPatients
      .map(bed => (crib ? bed?.clinicalCrib : bed))
      .filter(
        /** @returns {item is DailyRecordPatientDoc} */
        item => Boolean(item) && item?.clinicalEpisodeId === patient?.clinicalEpisodeId
      );
    return matches.length === 1 ? matches[0] : undefined;
  };
  /**
   * @param {DailyRecordPatientDoc} patient
   * @param {DailyRecordPatientDoc | null | undefined} request
   * @param {boolean} crib
   * @returns {DailyRecordPatientDoc}
   */
  const seedRequested = (patient, request, crib) => {
    if (
      typeof priorRecord.date !== 'string' ||
      typeof candidate.date !== 'string' ||
      request?.clinicalCarryover?.sourceDate !== priorRecord.date
    ) {
      return patient;
    }
    // Re-read carried answers in the transaction. A stale client copy must not
    // override a correction made just before midnight or revive a different episode.
    const destination = { ...patient };
    for (const field of ['bedReview', 'dischargeReview', 'deviceReview', 'identityReview']) {
      const answer = /** @type {{day?: string, validThrough?:string} | undefined} */ (
        destination[field]
      );
      if (answer?.validThrough === candidate.date && answer?.day !== candidate.date)
        delete destination[field];
    }
    return /** @type {DailyRecordPatientDoc} */ (
      seedPatient(find(patient, crib), destination, priorRecord.date, candidate.date)
    );
  };
  const next = clone(candidate);
  if (next.beds) {
    for (const [bedId, bed] of Object.entries(next.beds)) {
      if (!bed) continue;
      const seeded = seedRequested(bed, requested.beds?.[bedId], false);
      next.beds[bedId] = seeded;
      if (bed.clinicalCrib)
        seeded.clinicalCrib = seedRequested(
          bed.clinicalCrib,
          requested.beds?.[bedId]?.clinicalCrib,
          true
        );
    }
  }
  return next;
};

module.exports = { applyTrustedClinicalCarryover, seedPatient };
