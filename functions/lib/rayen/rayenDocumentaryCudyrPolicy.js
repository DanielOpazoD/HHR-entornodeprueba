const { HttpsError } = require('firebase-functions/v2/https');
const SOURCE = 'Eloísa · informe mensual';
const DOCUMENTARY_FIELD_CONTRACT_VERSION = 3;
/** @typedef {import('./rayenClinicalEnrichmentPayloadParser').ClinicalEnrichmentTarget} ClinicalEnrichmentTarget */
/** @typedef {import('./rayenClinicalEnrichmentPayloadParser').ParsedClinicalEnrichmentPayload} ParsedClinicalEnrichmentPayload */
/**
 * @typedef {{
 *   rut?: unknown,
 *   patientName?: unknown,
 *   clinicalEpisodeId?: unknown,
 *   documentType?: unknown,
 *   neonatalMaternalRut?: unknown,
 *   admissionDate?: unknown,
 *   admissionTime?: unknown,
 *   movementDate?: unknown,
 *   time?: unknown,
 * }} DocumentaryIdentityRecord
 */

/**
 * @param {unknown} value
 * @returns {value is JsonRecord}
 */
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * @param {unknown} value
 * @returns {string}
 */
const documentKey = value =>
  String(value || '')
    .replace(/[.\s-]/g, '')
    .toUpperCase();
/**
 * @param {unknown} value
 * @returns {string}
 */
const nameKey = value =>
  String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .split(/[^A-Z0-9Ñ]+/)
    .filter(Boolean)
    .sort()
    .join(' ');
/**
 * @param {string} day
 * @returns {string}
 */
const nextCalendarDay = day => {
  const [year = 0, month = 1, date = 1] = day.split('-').map(Number);
  const next = new Date(Date.UTC(year, month - 1, date + 1));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}`;
};
/**
 * @param {DailyRecordDoc | JsonRecord} record
 * @returns {DocumentaryIdentityRecord[]}
 */
const identities = record => {
  const beds = isRecord(record.beds)
    ? /** @type {Record<string, DailyRecordPatientDoc | undefined>} */ (record.beds)
    : {};
  const movements = [
    ...(Array.isArray(record.discharges) ? record.discharges : []),
    ...(Array.isArray(record.transfers) ? record.transfers : []),
    ...(Array.isArray(record.cma) ? record.cma : []),
  ];
  return [
    ...Object.values(beds).flatMap(p => (p?.clinicalCrib ? [p, p.clinicalCrib] : p ? [p] : [])),
    ...movements.flatMap(rawMovement => {
      const m = isRecord(rawMovement) ? rawMovement : {};
      if (m.deletedAt) return [];
      const originalData = isRecord(m.originalData) ? m.originalData : null;
      const originalCrib = isRecord(originalData?.clinicalCrib) ? originalData.clinicalCrib : null;
      return [
        {
          rut: m.rut,
          patientName: m.patientName,
          clinicalEpisodeId: m.clinicalEpisodeId || originalData?.clinicalEpisodeId,
          documentType: m.documentType,
          neonatalMaternalRut: m.neonatalMaternalRut,
          admissionDate: m.admissionDate,
          movementDate: m.movementDate,
          time: m.time,
        },
        ...(originalData
          ? [originalData, ...(originalCrib ? [originalCrib] : [])].map(p => ({
              ...p,
              movementDate: m.movementDate,
              time: m.time,
            }))
          : []),
      ];
    }),
  ];
};
/**
 * @param {unknown} value
 * @returns {string}
 */
const isoDay = value => {
  const day = String(value || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : '';
};
/**
 * @param {unknown} date
 * @param {unknown} time
 * @returns {string}
 */
const isoStamp = (date, time) => {
  const day = isoDay(date);
  return day && /^([01]\d|2[0-3]):[0-5]\d$/.test(String(time || '')) ? `${day}T${time}` : '';
};
/**
 * @param {ParsedClinicalEnrichmentPayload} payload
 * @returns {ClinicalEnrichmentTarget[]}
 */
const documentaryTargets = payload =>
  payload.patches.filter(target => {
    const scores = isRecord(target.fields?.evaluationScores)
      ? target.fields.evaluationScores
      : null;
    const cudyr = isRecord(scores?.cudyr) ? scores.cudyr : null;
    return cudyr?.source === SOURCE || Boolean(cudyr?.documentaryEvidence);
  });

/**
 * The source calendar day and owning night are one atomic identity context, including creation.
 *
 * @param {{
 *   payload: ParsedClinicalEnrichmentPayload,
 *   record: DailyRecordDoc | JsonRecord,
 *   hospitalRef: FirestoreDocumentRefLike,
 *   read: (ref: FirestoreDocumentRefLike) => Promise<FirestoreDocumentSnapshotLike>,
 *   authorityRecord?: DailyRecordDoc | JsonRecord | null,
 *   valuesEqual: (left: unknown, right: unknown) => boolean,
 * }} params
 * @returns {Promise<void>}
 */
const assertDocumentaryCudyrAuthority = async ({
  payload,
  record,
  hospitalRef,
  read,
  authorityRecord,
  valuesEqual,
}) => {
  const beds = isRecord(record.beds)
    ? /** @type {Record<string, DailyRecordPatientDoc | undefined>} */ (record.beds)
    : {};
  for (const target of payload.patches) {
    if (!Object.prototype.hasOwnProperty.call(target.fields, 'evaluationScores')) continue;
    const patient = target.clinicalCrib ? beds[target.bedId]?.clinicalCrib : beds[target.bedId];
    const patientScores = isRecord(patient?.evaluationScores) ? patient.evaluationScores : null;
    const patientCudyr = isRecord(patientScores?.cudyr) ? patientScores.cudyr : null;
    if (patientCudyr?.source !== SOURCE) continue;
    const requested = isRecord(target.fields.evaluationScores)
      ? target.fields.evaluationScores
      : null;
    if (!(requested?.cudyr && valuesEqual(patientCudyr, requested.cudyr)))
      throw new HttpsError(
        'failed-precondition',
        'An accepted documentary CUDYR cannot be replaced or removed by synchronization.'
      );
  }
  const targets = documentaryTargets(payload).filter(target => {
    const patient = target.clinicalCrib ? beds[target.bedId]?.clinicalCrib : beds[target.bedId];
    const patientScores = isRecord(patient?.evaluationScores) ? patient.evaluationScores : null;
    const current = patientScores?.cudyr;
    const requestedScores = isRecord(target.fields.evaluationScores)
      ? target.fields.evaluationScores
      : null;
    const proposed = requestedScores?.cudyr;
    // Existing accepted documentary scores may be echoed while an adjacent scale changes.
    return !current || !valuesEqual(current, proposed);
  });
  if (!targets.length) return;
  /** @returns {never} */
  const reject = () => {
    throw new HttpsError(
      'failed-precondition',
      'Documentary CUDYR requires an unambiguous, missing result across the owning night and source day.'
    );
  };
  if (payload.fieldContractVersion !== DOCUMENTARY_FIELD_CONTRACT_VERSION) reject();
  const sourceDate = nextCalendarDay(payload.date);
  const sourceRecord =
    sourceDate === payload.authorityDate
      ? authorityRecord
      : (await read(hospitalRef.collection('dailyRecords').doc(sourceDate))).data();
  const context = [record, ...(sourceRecord ? [sourceRecord] : [])];
  const signatureByScope = isRecord(record.medicalSignatureByScope)
    ? record.medicalSignatureByScope
    : {};
  if (
    record.cudyrLocked ||
    record.cudyrCompletedAt ||
    record.medicalSignature ||
    Object.values(signatureByScope).some(Boolean)
  )
    reject();
  for (const target of targets) {
    const patient = target.clinicalCrib ? beds[target.bedId]?.clinicalCrib : beds[target.bedId];
    const patientScores = isRecord(patient?.evaluationScores) ? patient.evaluationScores : null;
    const requestedScores = isRecord(target.fields.evaluationScores)
      ? target.fields.evaluationScores
      : null;
    const cudyr = isRecord(requestedScores?.cudyr) ? requestedScores.cudyr : null;
    const proof = isRecord(cudyr?.documentaryEvidence) ? cudyr.documentaryEvidence : null;
    if (
      !patient ||
      patient.documentType !== 'RUT' ||
      patient.neonatalMaternalRut ||
      patient.identityStatus === 'provisional' ||
      patient.clinicalEpisodeId !== target.clinicalEpisodeId ||
      patient.cudyr ||
      patientScores?.cudyr ||
      !cudyr ||
      cudyr.source !== SOURCE ||
      !proof ||
      !proof.reportId ||
      typeof proof.sourceRow !== 'number' ||
      !Number.isInteger(proof.sourceRow) ||
      proof.documentType !== 'RUT' ||
      proof.sourceDate !== sourceDate ||
      cudyr.recordedDate !== payload.date ||
      typeof proof.document !== 'string' ||
      typeof proof.patientName !== 'string' ||
      !nameKey(patient.patientName) ||
      documentKey(proof.document) !== documentKey(patient.rut) ||
      nameKey(proof.patientName) !== nameKey(patient.patientName) ||
      proof.clinicalEpisodeId !== target.clinicalEpisodeId ||
      typeof cudyr.category !== 'string' ||
      !/^[A-D][1-3]$/.test(cudyr.category) ||
      cudyr.recordedAt ||
      cudyr.author ||
      cudyr.authorRole ||
      cudyr.items ||
      cudyr.history
    )
      reject();
    // A readmission outside the evaluated night is not an ambiguity: it began after that census
    // day, or ended before this episode began. Missing dates stay ambiguous.
    /** @param {DocumentaryIdentityRecord} p */
    const outsideNight = p => {
      if (p.clinicalEpisodeId === target.clinicalEpisodeId) return false;
      const admitted = isoDay(p.admissionDate);
      if (admitted && admitted > payload.date) return true;
      const ended = isoStamp(p.movementDate, p.time);
      const began = isoStamp(patient.admissionDate, patient.admissionTime);
      return Boolean(ended && began && ended < began);
    };
    const sameDocument = context
      .flatMap(identities)
      .filter(p => documentKey(p.rut) === documentKey(patient.rut) && !outsideNight(p));
    if (
      !documentKey(patient.rut) ||
      sameDocument.some(
        p =>
          p.documentType === 'Pasaporte' ||
          p.neonatalMaternalRut ||
          p.clinicalEpisodeId !== target.clinicalEpisodeId ||
          nameKey(p.patientName) !== nameKey(patient.patientName)
      )
    )
      reject();
    const bedMatches = Object.values(beds)
      .flatMap(p => [p, p?.clinicalCrib])
      .filter(p => p?.clinicalEpisodeId === target.clinicalEpisodeId);
    if (bedMatches.length !== 1) reject();
  }
};
module.exports = { DOCUMENTARY_FIELD_CONTRACT_VERSION, assertDocumentaryCudyrAuthority };
