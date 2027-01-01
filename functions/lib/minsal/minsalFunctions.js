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
      loadMinsalRecords,
      parseMinsalRangeRequest,
    } = require('./minsalRequestPolicy');
    const { buildServerOwnedCalculationOptions } = require('./minsalReclassifications');
    const {
      calculateMinsalStats,
      MOVEMENT_DATE_CORRECTION_WINDOW_DAYS,
      shiftIsoCalendarDate,
    } = require('../generated/sharedDailyRecordContracts.cjs');

    await assertAuthenticatedClinicalRequest(context, hasCallableClinicalAccess);
    const { hospitalId, startDate, endDate } = parseMinsalRangeRequest(data);

    try {
      const paddedStart = shiftIsoCalendarDate(startDate, -MOVEMENT_DATE_CORRECTION_WINDOW_DAYS);
      const paddedEnd = shiftIsoCalendarDate(endDate, MOVEMENT_DATE_CORRECTION_WINDOW_DAYS);
      const filteredRecords = await loadMinsalRecords(
        firestore,
        hospitalId,
        paddedStart,
        paddedEnd
      );
      const options = await buildServerOwnedCalculationOptions({
        firestore,
        hospitalId,
        startDate: paddedStart,
        endDate: paddedEnd,
        clientOptions: data && typeof data.options === 'object' ? data.options : {},
      });
      return calculateMinsalStats(filteredRecords, startDate, endDate, {
        ...options,
        hospitalCapacity,
      });
    } catch (error) {
      if (error instanceof HttpsError) {
        throw error;
      }
      console.error('Error calculating statistics:', error);
      throw new HttpsError('internal', 'Error calculating MINSAL statistics.');
    }
  };

  const setMinsalSpecialtyReclassificationHandler = async (data, context) => {
    const { assertAuthenticatedClinicalRequest } = require('./minsalRequestPolicy');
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
      throw new HttpsError('internal', 'Error saving statistical specialty reclassification.');
    }
  };

  return {
    calculateMinsalStatsSantiago: createSantiagoCallable(calculateMinsalStatsHandler, {
      concurrency: 10,
    }),
    setMinsalSpecialtyReclassificationSantiago: createSantiagoCallable(
      setMinsalSpecialtyReclassificationHandler,
      { concurrency: 10 }
    ),
  };
};

module.exports = {
  createMinsalFunctions,
};
