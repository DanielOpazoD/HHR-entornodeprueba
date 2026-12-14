// Bundled only into the disposable Chromium profile. Keep the installed worker's authorization,
// source readers and message router. Validate before projection can erase evidence of failure.
import {
  verifyClinicalListSource,
  verifyBundleBeforeRelay,
} from '../../../src/tests/support/clinicalSyncSimulator/eloisaReaderPrototype';

export { projectHistory } from '../../../src/tests/support/clinicalSyncSimulator/eloisaReaderPrototype';

// Limit the experiment to the four list reads under test. Other JSON and PDF reads pass through.
export const checkLists = read => async options => {
  const response = await read(options);
  const history = options.path.includes('/getPatientEncounterHistoryReportServer/');
  if (history || /\/(?:alertEntry|encounterFormEntry|invasiveDeviceEntry)\//.test(options.path)) {
    return verifyClinicalListSource(response);
  }
  return response;
};

const bundleRuntime = self.HhrPatientClinicalBundleRuntime;
self.HhrPatientClinicalBundleRuntime = {
  create(options) {
    const read = bundleRuntime.create(options);
    return async request => {
      const bundle = await read(request);
      return verifyBundleBeforeRelay(bundle, request.encId, request.fecha);
    };
  },
};
