const { HttpsError } = require('firebase-functions/v2/https');
const { assertSupportedHospitalId } = require('../runtime/hospitalPolicy');

const assertAuthenticatedClinicalRequest = async (context, hasCallableClinicalAccess) => {
  if (!context.auth) {
    throw new HttpsError('unauthenticated', 'The function must be called while authenticated.');
  }

  const hasAccess = await hasCallableClinicalAccess(context);
  if (!hasAccess) {
    throw new HttpsError('permission-denied', 'You do not have access to this operation.');
  }
};

const getErrorMessage = error => {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === 'object' && error !== null && 'message' in error) {
    return String(error.message);
  }
  return String(error);
};

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const MAX_MINSAL_RANGE_DAYS = 400;

const parseStrictIsoDateUtcMs = value => {
  if (typeof value !== 'string') return null;
  const match = value.match(ISO_DATE_PATTERN);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcMs = Date.UTC(year, month - 1, day);
  const date = new Date(utcMs);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() + 1 !== month ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return utcMs;
};

const parseMinsalRangeRequest = data => {
  const hospitalId = typeof data?.hospitalId === 'string' ? data.hospitalId : '';
  const startDate = typeof data?.startDate === 'string' ? data.startDate : '';
  const endDate = typeof data?.endDate === 'string' ? data.endDate : '';

  if (!hospitalId || !startDate || !endDate) {
    throw new HttpsError(
      'invalid-argument',
      'Missing required parameters: hospitalId, startDate, endDate.'
    );
  }

  const startMs = parseStrictIsoDateUtcMs(startDate);
  const endMs = parseStrictIsoDateUtcMs(endDate);
  if (startMs === null || endMs === null) {
    throw new HttpsError(
      'invalid-argument',
      'startDate and endDate must be valid YYYY-MM-DD dates.'
    );
  }

  if (startMs > endMs) {
    throw new HttpsError('invalid-argument', 'startDate must be on or before endDate.');
  }

  const inclusiveDays = Math.floor((endMs - startMs) / MS_PER_DAY) + 1;
  if (inclusiveDays > MAX_MINSAL_RANGE_DAYS) {
    throw new HttpsError(
      'invalid-argument',
      `Date range cannot exceed ${MAX_MINSAL_RANGE_DAYS} days.`
    );
  }

  try {
    assertSupportedHospitalId(hospitalId);
  } catch (error) {
    throw new HttpsError('permission-denied', getErrorMessage(error));
  }

  return { hospitalId, startDate, endDate };
};

const MINSAL_DAILY_RECORD_FIELDS = ['date', 'beds', 'discharges', 'transfers', 'cma'];

const loadMinsalRecords = async (firestore, hospitalId, startDate, endDate) => {
  const recordsRef = firestore.collection('hospitals').doc(hospitalId).collection('dailyRecords');
  const rangeQuery = recordsRef.where('date', '>=', startDate).where('date', '<=', endDate);
  const projectedQuery =
    typeof rangeQuery.select === 'function'
      ? rangeQuery.select(...MINSAL_DAILY_RECORD_FIELDS)
      : rangeQuery;
  const snapshot = await projectedQuery.get();

  const filteredRecords = [];
  snapshot.forEach(doc => {
    const data = doc.data() || {};
    filteredRecords.push(data.date || !doc.id ? data : { ...data, date: doc.id });
  });
  return filteredRecords;
};

module.exports = {
  MINSAL_DAILY_RECORD_FIELDS,
  assertAuthenticatedClinicalRequest,
  getErrorMessage,
  loadMinsalRecords,
  parseMinsalRangeRequest,
};
