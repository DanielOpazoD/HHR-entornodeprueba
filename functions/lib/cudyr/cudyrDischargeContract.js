const { HttpsError } = require('firebase-functions/v2/https');
const { createHash } = require('node:crypto');
const { HOSPITAL_TIME_ZONE, isCalendarDay } = require('../hospitalCalendarDay');
const invalid = message => {
  throw new HttpsError('invalid-argument', message || 'Invalid CUDYR discharge correction.');
};
const dateOnly = value => {
  if (!isCalendarDay(value) || value < '1900-01-01') invalid();
  return value;
};
const text = (value, max = 120) => {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) invalid();
  return value.trim();
};
const timeOnly = value => {
  if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) invalid();
  return value;
};
const parseDischargeCorrection = data => {
  if (
    !data ||
    data.kind !== 'correct-discharge' ||
    data.schemaVersion !== 1 ||
    data.hospitalId !== undefined ||
    data.confirmed !== true ||
    !Number.isSafeInteger(data.expectedRevision) ||
    data.expectedRevision < 0 ||
    typeof data.operationId !== 'string' ||
    !/^[a-f0-9-]{36}$/.test(data.operationId)
  )
    invalid();
  let actualDischarge = null;
  if (data.actualDischarge !== null) {
    if (!data.actualDischarge || data.actualDischarge.timeZone !== HOSPITAL_TIME_ZONE) invalid();
    actualDischarge = {
      date: dateOnly(data.actualDischarge.date),
      timeZone: HOSPITAL_TIME_ZONE,
      ...(data.actualDischarge.time !== undefined
        ? { time: timeOnly(data.actualDischarge.time) }
        : {}),
    };
  }
  const clinicalEpisodeId = text(data.clinicalEpisodeId);
  if (clinicalEpisodeId.startsWith('legacy_ep_')) {
    invalid('Unaccredited legacy clinical episode id cannot be corrected.');
  }
  const expectedActorUid =
    data.expectedActorUid !== undefined ? text(data.expectedActorUid, 128) : undefined;
  return {
    schemaVersion: 1,
    operationId: data.operationId,
    authorityDate: dateOnly(data.authorityDate),
    clinicalEpisodeId,
    expectedRevision: data.expectedRevision,
    ...(expectedActorUid ? { expectedActorUid } : {}),
    actualDischarge,
    reason: text(data.reason, 500),
  };
};
const dischargeKey = episodeId => createHash('sha256').update(episodeId).digest('hex');
const dischargeAuditKey = (episodeId, operationId) =>
  createHash('sha256')
    .update(JSON.stringify([episodeId, operationId]))
    .digest('hex');
module.exports = {
  parseDischargeCorrection,
  dischargeKey,
  dischargeAuditKey,
  dateOnly,
  timeOnly,
  text,
  invalid,
};
