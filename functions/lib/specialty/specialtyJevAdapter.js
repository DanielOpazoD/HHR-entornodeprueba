// TypeSafe System One Choice API, verified against docs.typesafe.ai/api and
// /primitives/choice on 2026-09-23. No model output can write a patient.
const MODEL = 'jev-1.13.0';
const ENDPOINT = 'https://api.typesafe.ai/v1/systemone';
const PROMPT_VERSION = 'hhr-specialty-choice-v2';
const CHOICE_TO_SPECIALTY = Object.freeze({
  internal_medicine: 'Med Interna',
  surgery: 'Cirugía',
  traumatology: 'Traumatología',
  obstetrics_gynecology: 'Ginecobstetricia',
  psychiatry: 'Psiquiatría',
  pediatrics: 'Pediatría',
  dentistry: 'Odontología',
  review_required: null,
});
/** @typedef {keyof typeof CHOICE_TO_SPECIALTY} JevChoiceKey */
/** @typedef {Record<JevChoiceKey, string>} JevRubrics */
/**
 * @typedef {{
 *   model: typeof MODEL,
 *   state: { diagnosis: { code: string, label: string } },
 *   questions: {
 *     specialty: {
 *       type: 'choice',
 *       instructions: string,
 *       criteria: Record<string, string>,
 *     },
 *   },
 * }} JevRequest
 */
/**
 * @typedef {{
 *   model: typeof MODEL,
 *   promptVersion: typeof PROMPT_VERSION,
 *   choice: JevChoiceKey,
 *   specialty: (typeof CHOICE_TO_SPECIALTY)[JevChoiceKey],
 *   probabilities: Record<string, number>,
 *   confidence: number,
 * }} JevValidatedResponse
 */

/** @type {JevChoiceKey[]} */
const OPTIONS = /** @type {JevChoiceKey[]} */ (Object.keys(CHOICE_TO_SPECIALTY));

class JevAdapterError extends Error {
  /**
   * @param {string} code
   */
  constructor(code) {
    super(code);
    this.name = 'JevAdapterError';
    this.code = code;
  }
}

/**
 * @param {unknown} rubrics
 * @returns {rubrics is JevRubrics}
 */
const validRubrics = rubrics =>
  Boolean(
    rubrics &&
    typeof rubrics === 'object' &&
    !Array.isArray(rubrics) &&
    Object.keys(rubrics).sort().join('|') === OPTIONS.slice().sort().join('|') &&
    OPTIONS.every(key => {
      const value = /** @type {JsonRecord} */ (rubrics)[key];
      return typeof value === 'string' && value.trim().length >= 12 && value.length <= 500;
    })
  );

/**
 * @param {{ code: string, canonicalLabel: unknown, rubrics: unknown }} params
 * @returns {JevRequest}
 */
const buildJevRequest = ({ code, canonicalLabel, rubrics }) => {
  if (
    !/^[A-Z][0-9]{2}(?:\.[0-9A-Z]{1,4})?$/.test(code) ||
    typeof canonicalLabel !== 'string' ||
    !canonicalLabel.trim() ||
    canonicalLabel.length > 160 ||
    !validRubrics(rubrics)
  ) {
    throw new JevAdapterError('JEV_NOT_CONFIGURED');
  }
  return {
    model: MODEL,
    state: { diagnosis: { code, label: canonicalLabel } },
    questions: {
      specialty: {
        type: 'choice',
        instructions:
          'Suggest one operational specialty from this closed list using only the CIE-10 code and its catalog label when supplied. If the label only repeats the code, do not invent a diagnosis: choose review_required unless the code alone is unambiguous. Do not infer missing patient facts.',
        criteria: Object.fromEntries(OPTIONS.map(key => [key, rubrics[key]])),
      },
    },
  };
};

/**
 * @param {unknown} payload
 * @returns {JevValidatedResponse}
 */
const validateResponse = payload => {
  const record =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? /** @type {JsonRecord} */ (payload)
      : null;
  const answers =
    record?.answers && typeof record.answers === 'object' && !Array.isArray(record.answers)
      ? /** @type {JsonRecord} */ (record.answers)
      : null;
  if (
    !record ||
    record.model !== MODEL ||
    !answers ||
    Object.keys(answers).join('|') !== 'specialty'
  ) {
    throw new JevAdapterError('JEV_INVALID_RESPONSE');
  }
  const rawAnswer = answers.specialty;
  const answer =
    rawAnswer && typeof rawAnswer === 'object' && !Array.isArray(rawAnswer)
      ? /** @type {JsonRecord} */ (rawAnswer)
      : null;
  const rawProbabilities = answer?.probabilities;
  const probabilities =
    rawProbabilities && typeof rawProbabilities === 'object' && !Array.isArray(rawProbabilities)
      ? /** @type {Record<string, unknown>} */ (rawProbabilities)
      : null;
  const choice =
    typeof answer?.choice === 'string' &&
    OPTIONS.includes(/** @type {JevChoiceKey} */ (answer.choice))
      ? /** @type {JevChoiceKey} */ (answer.choice)
      : null;
  const confidence = answer?.confidence;
  if (
    answer?.type !== 'choice' ||
    !choice ||
    !probabilities ||
    Object.keys(probabilities).sort().join('|') !== OPTIONS.slice().sort().join('|') ||
    !OPTIONS.every(key => {
      const probability = probabilities[key];
      return (
        typeof probability === 'number' &&
        Number.isFinite(probability) &&
        probability >= 0 &&
        probability <= 1
      );
    })
  ) {
    throw new JevAdapterError('JEV_INVALID_RESPONSE');
  }
  const numericProbabilities = /** @type {Record<JevChoiceKey, number>} */ (probabilities);
  if (
    Math.abs(OPTIONS.reduce((sum, key) => sum + numericProbabilities[key], 0) - 1) > 1e-6 ||
    typeof confidence !== 'number' ||
    !Number.isFinite(confidence) ||
    confidence < 0 ||
    confidence > 1 ||
    OPTIONS.some(key => numericProbabilities[key] > numericProbabilities[choice] + 1e-9)
  ) {
    throw new JevAdapterError('JEV_INVALID_RESPONSE');
  }
  return {
    model: MODEL,
    promptVersion: PROMPT_VERSION,
    choice,
    specialty: CHOICE_TO_SPECIALTY[choice],
    probabilities: Object.fromEntries(OPTIONS.map(key => [key, numericProbabilities[key]])),
    confidence,
  };
};

/**
 * @param {Response} response
 * @returns {Promise<unknown>}
 */
const readBoundedResponse = async response => {
  if (!response.body?.getReader) {
    const text = await response.text();
    if (Buffer.byteLength(text) > 64 * 1024) throw new JevAdapterError('JEV_RESPONSE_TOO_LARGE');
    return JSON.parse(text);
  }
  const reader = response.body.getReader();
  /** @type {Buffer[]} */
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > 64 * 1024) throw new JevAdapterError('JEV_RESPONSE_TOO_LARGE');
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
};

/**
 * @param {unknown} request
 * @param {{ apiKey?: string, fetchImpl?: typeof fetch }} [options]
 * @returns {Promise<JevValidatedResponse>}
 */
const evaluateWithJev = async (request, { apiKey, fetchImpl = fetch } = {}) => {
  if (!apiKey) throw new JevAdapterError('JEV_NOT_CONFIGURED');
  const req =
    /** @type {{ model?: unknown, questions?: { specialty?: { criteria?: unknown } } } | null | undefined} */ (
      request
    );
  if (req?.model !== MODEL || !validRubrics(req?.questions?.specialty?.criteria)) {
    throw new JevAdapterError('JEV_INVALID_REQUEST');
  }
  let response;
  try {
    response = await fetchImpl(ENDPOINT, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new JevAdapterError('JEV_UNAVAILABLE');
  }
  if (!response.ok) {
    throw new JevAdapterError(
      response.status === 429 || response.status === 529 ? 'JEV_RATE_LIMITED' : 'JEV_PROVIDER_ERROR'
    );
  }
  try {
    return validateResponse(await readBoundedResponse(response));
  } catch (error) {
    if (error instanceof JevAdapterError) throw error;
    throw new JevAdapterError('JEV_INVALID_RESPONSE');
  }
};

module.exports = {
  MODEL,
  PROMPT_VERSION,
  OPTIONS,
  CHOICE_TO_SPECIALTY,
  JevAdapterError,
  validRubrics,
  buildJevRequest,
  validateResponse,
  evaluateWithJev,
};
