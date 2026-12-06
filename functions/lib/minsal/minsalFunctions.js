const { HttpsError } = require('firebase-functions/v2/https');
const { createSantiagoCallable } = require('../runtime/santiagoCallable');

const createMinsalFunctions = ({
  firestore,
  hospitalCapacity,
  hasCallableClinicalAccess,
  resolveRoleForEmail,
}) => {
  const calculateMinsalStatsHandler = async (data, context) => {
    const {
      assertAuthenticatedClinicalRequest,
      getErrorMessage,
      loadMinsalRecords,
      parseMinsalRangeRequest,
    } = require('./minsalRequestPolicy');
    const { buildServerOwnedCalculationOptions } = require('./minsalReclassifications');
    const { calculateMinsalStatistics } = require('./minsalStatsCalculator');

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
    const {
      assertAuthenticatedClinicalRequest,
      getErrorMessage,
    } = require('./minsalRequestPolicy');
    const { persistMinsalSpecialtyReclassification } = require('./minsalReclassifications');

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
    calculateMinsalStatsSantiago: createSantiagoCallable(calculateMinsalStatsHandler),
    setMinsalSpecialtyReclassificationSantiago: createSantiagoCallable(
      setMinsalSpecialtyReclassificationHandler
    ),
  };
};

module.exports = {
  createMinsalFunctions,
};
