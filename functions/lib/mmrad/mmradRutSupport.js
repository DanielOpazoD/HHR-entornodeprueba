const normalizeDicomPatientId = value =>
  String(value ?? '')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '');

const normalizeRut = rut =>
  String(rut ?? '')
    .replace(/[^0-9kK]/g, '')
    .toUpperCase();

const hasNonRutLetter = value =>
  /\p{L}/u.test(String(value ?? '').replace(/[kK](?=[^\p{L}\p{N}]*$)/u, ''));

const calculateRutVerifier = rutBody => {
  const cleaned = String(rutBody ?? '').replace(/\D/g, '');
  let sum = 0;
  let multiplier = 2;
  for (let i = cleaned.length - 1; i >= 0; i -= 1) {
    sum += Number.parseInt(cleaned.charAt(i), 10) * multiplier;
    multiplier = multiplier === 7 ? 2 : multiplier + 1;
  }
  const remainder = 11 - (sum % 11);
  if (remainder === 11) return '0';
  if (remainder === 10) return 'K';
  return String(remainder);
};

const isValidRut = rut => {
  if (!rut || hasNonRutLetter(rut)) return false;
  const cleaned = normalizeRut(rut);
  if (cleaned.length < 2 || cleaned.length > 9) return false;
  const body = cleaned.slice(0, -1);
  const verifier = cleaned.slice(-1);
  if (!/^\d+$/.test(body)) return false;
  return verifier === calculateRutVerifier(body);
};

const isSameRutWithOtherVerifier = (rut, other) => {
  if (!isValidRut(rut) || !/^\s*[\d.]+-?[\dkK]\s*$/.test(String(other ?? ''))) return false;
  const expected = normalizeRut(rut);
  const candidate = normalizeRut(other);
  return (
    candidate.length === expected.length &&
    candidate.slice(0, -1) === expected.slice(0, -1) &&
    candidate.slice(-1) !== expected.slice(-1)
  );
};

const otherRutVerifierVariants = rut => {
  if (!isValidRut(rut)) return [];
  const body = normalizeRut(rut).slice(0, -1);
  const valid = calculateRutVerifier(body);
  return ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'K']
    .filter(verifier => verifier !== valid)
    .map(verifier => `${body}-${verifier}`);
};

const removeAccents = value =>
  String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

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
    removeAccents(value)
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
