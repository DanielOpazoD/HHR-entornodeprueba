const {
  calculateRutVerifier: calculateRutVerifierShared,
  isSameRutWithOtherVerifier: isSameRutWithOtherVerifierShared,
  isValidRut: isValidRutShared,
  normalizeRut: normalizeRutShared,
  otherRutVerifierVariants: otherRutVerifierVariantsShared,
  removeAccents: removeAccentsShared,
} = require('../generated/sharedDailyRecordContracts.cjs');

const normalizeDicomPatientId = value =>
  String(value ?? '')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '');

const normalizeRut = rut => normalizeRutShared(String(rut ?? ''));
const calculateRutVerifier = rutBody => calculateRutVerifierShared(String(rutBody ?? ''));
const isValidRut = rut => isValidRutShared(String(rut ?? ''));
const isSameRutWithOtherVerifier = (rut, other) =>
  isSameRutWithOtherVerifierShared(String(rut ?? ''), String(other ?? ''));
const otherRutVerifierVariants = rut => otherRutVerifierVariantsShared(String(rut ?? ''));

const NAME_PARTICLES = new Set([
  'DA',
  'DAS',
  'DE',
  'DEL',
  'DO',
  'DOS',
  'LA',
  'LAS',
  'LOS',
  'VAN',
  'VON',
  'Y',
]);

const nameTokens = value =>
  new Set(
    removeAccentsShared(String(value ?? ''))
      .toUpperCase()
      .split(/[^A-Z]+/)
      .filter(token => token.length >= 2 && !NAME_PARTICLES.has(token))
  );

const samePersonName = (a, b) => {
  const left = nameTokens(a);
  const right = nameTokens(b);
  const [shorter, longer] = left.size <= right.size ? [left, right] : [right, left];
  return shorter.size >= 2 && [...shorter].every(token => longer.has(token));
};

/**
 * Searches each mistyped check digit variant sequentially (the RIS returns empty results
 * at random under concurrent queries in a single session) and retains rows whose name matches.
 */
const searchMistypedCheckDigitExams = async ({
  rut,
  patientName,
  search,
  key,
  concurrency = 1,
}) => {
  const variants = String(patientName || '').trim() ? otherRutVerifierVariants(rut) : [];
  const found = [];
  let complete = true;
  let next = 0;
  const worker = async () => {
    while (next < variants.length) {
      const index = next;
      next += 1;
      const variant = variants[index];
      if (variant === undefined) continue;
      try {
        found[index] = await search(variant);
      } catch {
        complete = false;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, variants.length) }, worker));
  const seen = new Set();
  const exams = found
    .flat()
    .filter(
      row =>
        row &&
        isSameRutWithOtherVerifier(rut, row.patientId) &&
        samePersonName(patientName, row.patientName)
    )
    .flatMap(row => {
      const id = key(row.exam);
      if (seen.has(id)) return [];
      seen.add(id);
      return [
        {
          ...row.exam,
          registered_patient_id: String(row.patientId || '').trim(),
          registered_patient_name: String(row.patientName || '').trim(),
        },
      ];
    });
  return { exams, complete };
};

module.exports = {
  calculateRutVerifier,
  isSameRutWithOtherVerifier,
  isValidRut,
  normalizeDicomPatientId,
  normalizeRut,
  otherRutVerifierVariants,
  samePersonName,
  searchMistypedCheckDigitExams,
};
