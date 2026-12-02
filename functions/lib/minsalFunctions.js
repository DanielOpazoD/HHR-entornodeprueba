const functions = require('firebase-functions/v1');
const { HttpsError } = require('firebase-functions/v2/https');
const { createSantiagoCallable } = require('./runtime/santiagoCallable');
const { calculateMinsalStatistics } = require('./minsal/minsalStatsCalculator');
const {
  assertAuthenticatedClinicalRequest,
  getErrorMessage,
  loadMinsalRecords,
  parseMinsalRangeRequest,
} = require('./minsal/minsalRequestPolicy');
const {
  buildServerOwnedCalculationOptions,
  persistMinsalSpecialtyReclassification,
} = require('./minsal/minsalReclassifications');

const createMinsalFunctions = ({
  firestore,
  hospitalCapacity,
  hasCallableClinicalAccess,
  resolveRoleForEmail,
}) => {
  const calculateMinsalStatsHandler = async (data, context) => {
    await assertAuthenticatedClinicalRequest(context, hasCallableClinicalAccess);
    const { hospitalId, startDate, endDate } = parseMinsalRangeRequest(data);

    try {
      const filteredRecords = await loadMinsalRecords(firestore, hospitalId, startDate, endDate);
      const options = await buildServerOwnedCalculationOptions({
        firestore,
        hospitalId,
        startDate,
        endDate,
        clientOptions: data && typeof data.options === 'object' ? data.options : {},
      });
      return calculateMinsalStatistics({
        records: filteredRecords,
        hospitalCapacity,
        startDate,
        endDate,
        options,
      });
    } catch (error) {
      console.error('Error calculating statistics:', error);
      throw new HttpsError('internal', `Error calculating statistics: ${getErrorMessage(error)}`);
    }
  };

  const setMinsalSpecialtyReclassificationHandler = async (data, context) => {
    await assertAuthenticatedClinicalRequest(context, hasCallableClinicalAccess);
    try {
      return await persistMinsalSpecialtyReclassification({
        firestore,
        data,
        context,
        resolveRoleForEmail,
      });
    } catch (error) {
      if (error instanceof HttpsError) {
        throw error;
      }
      console.error('Error saving statistical specialty reclassification:', error);
      throw new HttpsError(
        'internal',
        `Error saving statistical specialty reclassification: ${getErrorMessage(error)}`
      );
    }
  };

  return {
    calculateMinsalStats: functions.https.onCall(calculateMinsalStatsHandler),
    calculateMinsalStatsSantiago: createSantiagoCallable(calculateMinsalStatsHandler),
    setMinsalSpecialtyReclassification: functions.https.onCall(
      setMinsalSpecialtyReclassificationHandler
    ),
    setMinsalSpecialtyReclassificationSantiago: createSantiagoCallable(
      setMinsalSpecialtyReclassificationHandler
    ),
  };
};

module.exports = {
  createMinsalFunctions,
};
