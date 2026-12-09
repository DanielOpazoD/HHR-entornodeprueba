const { iso } = require('./dailyRecordRestoreSource');
const { readClinicalDerivedLayout } = require('../generated/sharedDailyRecordContracts.cjs');
/** @typedef {'discharges' | 'transfers' | 'cma'} MovementListKey */
/** @typedef {import('./dailyRecordRestoreSource').RestoreState} RestoreState */

/**
 * @param {unknown} value
 * @returns {string}
 */
const text = value => (typeof value === 'string' ? value : '');
/**
 * @param {unknown} value
 * @returns {value is JsonRecord}
 */
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * @param {DailyRecordPatientDoc | JsonRecord | null | undefined} patient
 * @param {string} bedId
 */
const identity = (patient, bedId) => ({
  bedId,
  patientName: text(patient?.patientName),
  rut: text(patient?.rut),
  documentType: text(patient?.documentType),
  clinicalEpisodeId: text(patient?.clinicalEpisodeId),
});

/**
 * @param {RestoreState} params
 */
const summarizeRestoreState = ({ record, docs }) => {
  /** @type {Array<[string, DailyRecordPatientDoc]>} */
  const beds = Object.entries(record.beds || {}).filter(
    /** @returns {entry is [string, DailyRecordPatientDoc]} */
    entry => isRecord(entry[1])
  );
  const occupied = beds.filter(([, patient]) => !patient.isBlocked && patient.patientName);
  /** @type {Array<DailyRecordPatientDoc | JsonRecord>} */
  const patients = [
    ...beds.flatMap(([, patient]) => [patient, patient.clinicalCrib]),
    .../** @type {readonly MovementListKey[]} */ (['discharges', 'transfers', 'cma']).flatMap(
      field =>
        (record[field] || [])
          .filter(item => !item.deletedAt)
          .flatMap(item => {
            const original = isRecord(item.originalData) ? item.originalData : null;
            const crib = isRecord(original?.clinicalCrib) ? original.clinicalCrib : null;
            return [original, crib];
          })
    ),
  ].filter(
    /** @returns {patient is DailyRecordPatientDoc | JsonRecord} */
    patient => Boolean(patient)
  );
  /**
   * @param {MovementListKey} field
   */
  const movements = field =>
    (record[field] || [])
      .filter(item => !item.deletedAt)
      .map(item => ({
        ...identity(
          { ...(isRecord(item.originalData) ? item.originalData : {}), ...item },
          text(item.bedId || item.bedName)
        ),
        id: String(item.id ?? ''),
        date: text(item.movementDate),
        time: text(item.time),
      }));
  const layout = readClinicalDerivedLayout(record);
  return {
    lastUpdated: iso(record.lastUpdated),
    revision: Number(record.meta?.revision) || 0,
    occupiedBeds: occupied.map(([bedId, patient]) => identity(patient, bedId)),
    clinicalCribs: beds
      .filter(([, patient]) => patient.clinicalCrib?.patientName)
      .map(([bedId, patient]) => identity(patient.clinicalCrib, bedId)),
    discharges: movements('discharges'),
    transfers: movements('transfers'),
    cma: movements('cma'),
    episodeDocuments: docs.map(({ id, data }) => ({
      clinicalEpisodeId: id,
      lastUpdated: iso(data.updatedAt),
      currentGeneration:
        layout.status === 'marked' &&
        data.layoutGeneration === layout.layout.generation &&
        data.date === record.date,
    })),
    // Conservative: warn for every CUDYR or official discharge, even without a sanitization flag.
    warnings: [
      ...(record.cudyrLocked ||
      record.cudyrCompletedAt ||
      record.medicalSignature ||
      record.censusVerified ||
      record.verifiedAt
        ? ['El día tiene cierre, firma o verificación.']
        : []),
      ...(patients.some(patient => {
        const scores = isRecord(patient.evaluationScores) ? patient.evaluationScores : null;
        return Boolean(patient.cudyr || scores?.cudyr);
      })
        ? ['El día contiene CUDYR: puede incluir resultados saneados.']
        : []),
      ...((record.discharges || []).some(item => {
        const original = isRecord(item.originalData) ? item.originalData : null;
        return !item.deletedAt && Boolean(item.time || original?.dischargeVerification);
      })
        ? ['El día contiene altas con horas de egreso que pueden ser oficiales de Eloísa.']
        : []),
    ],
  };
};
module.exports = { summarizeRestoreState };
