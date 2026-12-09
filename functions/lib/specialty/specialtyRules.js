const { hospitalCalendarDay } = require('../hospitalCalendarDay');
const crypto = require('node:crypto');
const { SPECIALTIES, getPatient } = require('./specialtyDecisionContract');
const { validRubrics } = require('./specialtyJevAdapter');

/**
 * @typedef {{
 *   id: string,
 *   cie10Code: string,
 *   scope: 'all',
 *   revision: number,
 *   kind: 'review' | 'assign',
 *   specialty?: string,
 * }} SpecialtyPolicyRule
 */
/**
 * @typedef {{
 *   id: string,
 *   revision: number,
 *   specialty: string,
 *   cie10Code?: string,
 *   scope?: 'all',
 *   kind?: 'assign',
 * }} SpecialtyAssignRule
 */
/**
 * @typedef {{
 *   schemaVersion: 1,
 *   revision: number,
 *   autoEnabled: boolean,
 *   memoryEnabled: boolean,
 *   diagnosisLabels?: Record<string, string>,
 *   rules: SpecialtyPolicyRule[],
 *   memory: SpecialtyPolicyRule[],
 * } & (
 *   | { aiMode: 'off', aiRubrics?: Record<string, string>, aiMonthlyLimit?: number }
 *   | { aiMode: 'consultative', aiRubrics: Record<string, string>, aiMonthlyLimit: number }
 * )} SpecialtyPolicyDoc
 */
/**
 * @typedef {{ kind: 'keep', reason?: undefined, rule?: undefined, catalogRevision?: undefined }
 *   | { kind: 'review', reason: string, rule?: undefined, catalogRevision?: undefined }
 *   | { kind: 'assign', reason?: undefined, rule: SpecialtyAssignRule, catalogRevision?: number }
 * } PendingSpecialtyResolution
 */
/**
 * @typedef {{
 *   bedId: string,
 *   target: 'bed' | 'clinicalCrib',
 *   episodeId: string | undefined,
 *   decisionId: string,
 *   recordDate: string | undefined,
 *   metadata: JsonRecord,
 *   previousValue: string,
 *   value: string,
 *   source: 'rule',
 *   actorUid: string,
 *   decidedAt: unknown,
 *   ruleId: string,
 *   catalogRevision: number,
 * }} SpecialtyRuleDecisionEntry
 */

/**
 * @param {unknown} value
 * @returns {string}
 */
const text = value => (typeof value === 'string' ? value.trim() : '');
/**
 * @param {unknown} value
 * @returns {string}
 */
const normalizeCode = value => text(value).toUpperCase().replace(/\s+/g, '');
/**
 * @param {string} value
 * @returns {boolean}
 */
const validCode = value => /^[A-Z][0-9]{2}(?:\.[0-9A-Z]{1,4})?$/.test(value);
/**
 * @param {unknown} value
 * @returns {value is string}
 */
const validRuleId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);
/**
 * @param {unknown} value
 * @returns {value is string}
 */
const allowedSpecialty = value =>
  typeof value === 'string' && SPECIALTIES.has(value) && value !== '' && value !== 'Otro';
/**
 * @param {unknown} date
 * @returns {boolean}
 */
const isCurrentRapaNuiDay = date => date === hospitalCalendarDay();

/**
 * @param {unknown} policy
 * @returns {policy is SpecialtyPolicyDoc}
 */
const validatePolicy = policy => {
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) return false;
  const candidate = /** @type {JsonRecord} */ (policy);
  if (
    candidate.schemaVersion !== 1 ||
    typeof candidate.revision !== 'number' ||
    !Number.isInteger(candidate.revision) ||
    candidate.revision < 1 ||
    typeof candidate.autoEnabled !== 'boolean' ||
    typeof candidate.memoryEnabled !== 'boolean' ||
    (candidate.aiMode !== 'off' && candidate.aiMode !== 'consultative') ||
    (candidate.aiMode === 'consultative' &&
      (!validRubrics(candidate.aiRubrics) ||
        typeof candidate.aiMonthlyLimit !== 'number' ||
        !Number.isInteger(candidate.aiMonthlyLimit) ||
        candidate.aiMonthlyLimit < 1 ||
        candidate.aiMonthlyLimit > 1000)) ||
    (candidate.diagnosisLabels !== undefined &&
      (typeof candidate.diagnosisLabels !== 'object' ||
        candidate.diagnosisLabels === null ||
        Array.isArray(candidate.diagnosisLabels) ||
        Object.keys(candidate.diagnosisLabels).length > 256 ||
        !Object.entries(candidate.diagnosisLabels).every(
          ([code, label]) =>
            validCode(code) &&
            typeof label === 'string' &&
            label.trim().length >= 4 &&
            label.length <= 160 &&
            !/[<>\r\n]/.test(label)
        ))) ||
    !Array.isArray(candidate.rules) ||
    !Array.isArray(candidate.memory) ||
    candidate.rules.length > 128 ||
    candidate.memory.length > 256
  )
    return false;
  const rules = [...candidate.rules, ...candidate.memory];
  if (
    new Set(
      rules.map(rule =>
        rule && typeof rule === 'object' ? /** @type {JsonRecord} */ (rule).id : undefined
      )
    ).size !== rules.length
  )
    return false;
  return rules.every(rawRule => {
    if (!rawRule || typeof rawRule !== 'object') return false;
    const rule = /** @type {JsonRecord} */ (rawRule);
    return (
      validRuleId(rule.id) &&
      validCode(normalizeCode(rule.cie10Code)) &&
      rule.scope === 'all' &&
      typeof rule.revision === 'number' &&
      Number.isInteger(rule.revision) &&
      rule.revision >= 1 &&
      ((rule.kind === 'review' && rule.specialty === undefined) ||
        (rule.kind === 'assign' && allowedSpecialty(rule.specialty)))
    );
  });
};

/**
 * @param {SpecialtyPolicyRule[]} entries
 * @param {string} code
 * @returns {SpecialtyPolicyRule[]}
 */
const exactMatches = (entries, code) =>
  entries.filter(rule => normalizeCode(rule.cie10Code) === code && rule.scope === 'all');
/**
 * @param {SpecialtyPolicyRule[]} matches
 * @returns {PendingSpecialtyResolution | null}
 */
const uniqueAssignment = matches => {
  if (matches.some(rule => rule.kind === 'review'))
    return { kind: 'review', reason: 'manual_required' };
  const values = new Set(matches.map(rule => rule.specialty));
  if (values.size > 1) return { kind: 'review', reason: 'rule_conflict' };
  const matched = matches[0];
  return values.size === 1 && matched && typeof matched.specialty === 'string'
    ? { kind: 'assign', rule: /** @type {SpecialtyAssignRule} */ (matched) }
    : null;
};

/**
 * @param {DailyRecordPatientDoc | JsonRecord | null | undefined} patient
 * @param {unknown} policy
 * @param {{ target?: string, catalogEnabled?: boolean }} [options]
 * @returns {PendingSpecialtyResolution}
 */
const resolvePendingSpecialty = (patient, policy, { target, catalogEnabled = true } = {}) => {
  const isCrib = target === 'clinicalCrib' || patient?.bedMode === 'Cuna';
  const validatedPolicy = !isCrib && catalogEnabled && validatePolicy(policy) ? policy : null;
  if (!isCrib && !validatedPolicy?.autoEnabled) return { kind: 'keep' };
  if (patient?.isBlocked) return { kind: 'keep' };
  if (!text(patient?.clinicalEpisodeId)) return { kind: 'review', reason: 'episode_missing' };
  if (text(patient?.specialty) || patient?.specialtyAssignment != null) return { kind: 'keep' };
  // RN cribs have a built-in default, independent of diagnosis catalog activation.
  // Any existing value or decision (including a manual blank) above remains authoritative.
  if (isCrib) {
    return {
      kind: 'assign',
      rule: { id: 'default_newborn_pediatrics', revision: 1, specialty: 'Pediatría' },
      catalogRevision: 0,
    };
  }
  if (!validatedPolicy) return { kind: 'keep' };
  const code = normalizeCode(patient?.cie10Code);
  if (!validCode(code)) return { kind: 'review', reason: 'diagnosis_missing_or_invalid' };
  const base = exactMatches(validatedPolicy.rules, code);
  const hardReview = base.find(rule => rule.kind === 'review');
  if (hardReview) return { kind: 'review', reason: 'manual_required' };
  if (validatedPolicy.memoryEnabled) {
    const remembered = uniqueAssignment(exactMatches(validatedPolicy.memory, code));
    if (remembered) return remembered;
  }
  return uniqueAssignment(base) || { kind: 'review', reason: 'no_rule' };
};

/**
 * @param {unknown} mutationId
 * @param {string} bedId
 * @param {string} target
 * @returns {string}
 */
const makeDecisionId = (mutationId, bedId, target) =>
  crypto.createHash('sha256').update(`${mutationId}|${bedId}|${target}`).digest('hex').slice(0, 40);

/**
 * @param {{
 *   remoteRecord: DailyRecordDoc | JsonRecord | null | undefined,
 *   candidate: DailyRecordDoc,
 *   policy: unknown,
 *   actorUid: unknown,
 *   mutationId: unknown,
 *   now: unknown,
 *   eligibleBedIds?: string[],
 *   catalogEnabled?: boolean,
 * }} params
 * @returns {SpecialtyRuleDecisionEntry[]}
 */
const applyPendingSpecialtyRules = ({
  remoteRecord,
  candidate,
  policy,
  actorUid,
  mutationId,
  now,
  eligibleBedIds,
  catalogEnabled = true,
}) => {
  if (!text(mutationId)) return [];
  /** @type {SpecialtyRuleDecisionEntry[]} */
  const decisions = [];
  for (const bedId of Object.keys(candidate?.beds || {})) {
    if (eligibleBedIds && !eligibleBedIds.includes(bedId)) continue;
    for (const target of /** @type {readonly ('bed' | 'clinicalCrib')[]} */ ([
      'bed',
      'clinicalCrib',
    ])) {
      const patient = getPatient(candidate, bedId, target);
      if (!patient || typeof patient !== 'object') continue;
      const remote = getPatient(remoteRecord, bedId, target);
      // Only truly pending episodes. A legacy value, even without metadata, is protected.
      if (
        remote &&
        text(remote.clinicalEpisodeId) === text(patient.clinicalEpisodeId) &&
        (text(remote.specialty) || remote.specialtyAssignment != null)
      )
        continue;
      const outcome = resolvePendingSpecialty(patient, policy, { target, catalogEnabled });
      if (outcome.kind !== 'assign') continue;
      const rule = outcome.rule;
      const catalogRevision =
        outcome.catalogRevision ?? /** @type {SpecialtyPolicyDoc} */ (policy).revision;
      const decisionId = makeDecisionId(mutationId, bedId, target);
      const metadata = {
        schemaVersion: 3,
        episodeId: patient.clinicalEpisodeId,
        decisionId,
        recordDate: candidate.date,
        source: 'rule',
        actorUid: text(actorUid) || 'system',
        decidedAt: now,
        rule: { id: rule.id, revision: rule.revision || 1, catalogRevision },
      };
      patient.specialty = rule.specialty;
      patient.specialtyAssignment = metadata;
      decisions.push({
        bedId,
        target,
        episodeId: patient.clinicalEpisodeId,
        decisionId,
        recordDate: candidate.date,
        metadata,
        previousValue: '',
        value: rule.specialty,
        source: 'rule',
        actorUid: text(actorUid) || 'system',
        decidedAt: now,
        ruleId: rule.id,
        catalogRevision,
      });
    }
  }
  return decisions;
};

module.exports = {
  normalizeCode,
  validCode,
  validatePolicy,
  resolvePendingSpecialty,
  applyPendingSpecialtyRules,
  makeDecisionId,
  isCurrentRapaNuiDay,
};
