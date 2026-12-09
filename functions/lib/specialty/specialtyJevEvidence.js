const crypto = require('node:crypto');
const { normalizeCode, validCode } = require('./specialtyRules');
const { MODEL, PROMPT_VERSION, buildJevRequest } = require('./specialtyJevAdapter');

/**
 * Send the validated CIE-10 code alone; never patient text.
 * @param {string} code
 * @returns {string | null}
 */
const resolveCie10Label = code => (validCode(code) ? `CIE-10 ${code}` : null);

/**
 * @param {{
 *   date: string,
 *   bedId: string,
 *   target: string,
 *   patient: DailyRecordPatientDoc | JsonRecord | null | undefined,
 *   policy: JsonRecord | null | undefined,
 * }} params
 * @returns {{
 *   digest: string,
 *   episodeId: string,
 *   code: string,
 *   request: import('./specialtyJevAdapter').JevRequest,
 * } | null}
 */
const buildJevEvidence = ({ date, bedId, target, patient, policy }) => {
  const episodeId =
    typeof patient?.clinicalEpisodeId === 'string' ? patient.clinicalEpisodeId.trim() : '';
  const code = normalizeCode(patient?.cie10Code);
  const label = resolveCie10Label(code);
  if (!episodeId || !validCode(code) || typeof label !== 'string' || !label.trim()) {
    return null;
  }
  const request = buildJevRequest({ code, canonicalLabel: label, rubrics: policy?.aiRubrics });
  const scope = {
    date,
    bedId,
    target,
    episodeId,
    policyRevision: policy?.revision,
    model: MODEL,
    promptVersion: PROMPT_VERSION,
    request,
  };
  const digest = crypto.createHash('sha256').update(JSON.stringify(scope)).digest('hex');
  return { digest, episodeId, code, request };
};

module.exports = { buildJevEvidence };
