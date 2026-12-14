import assert from 'node:assert/strict';
import { access, appendFile, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { build } from 'esbuild';
import { PDFDocument } from 'pdf-lib';
import { installSyntheticFixtureRoutes } from './lib/rayenExtensionSmoke/clinicalOperationsScenario.mjs';
import {
  FIXTURE_URL,
  HHR_FIXTURE_URL,
  authorizeSyntheticEpisode,
  installSyntheticClinicalBackend,
  requestClinicalBundle,
  unpackExtensionArtifact,
} from './lib/rayenExtensionSmoke/runtimeHelpers.mjs';

import {
  measureTraffic,
  useNativeReader,
  workerHeap,
  verifyNativeBoundaries,
  verifyTwoDayHistory,
} from './lib/rayenExtensionSmoke/readerComparison.mjs';

const note = {
  guid: 'demo',
  observation: 'Nota sintética',
  startDateTime: '2026-07-03T09:30:00-06:00',
  isSigned: true,
  archived: false,
  deleted: false,
};
const cases = [
  ['active', 200, [note]],
  ['empty', 200, []],
  ['no content', 204, null],
  ['null row', 200, [null]],
  ['truncated', 200, [note, 'invalid']],
  ['partial', 206, []],
  ['unavailable', 503, null],
];

const addPrototype = async (extensionPath, manifest) => {
  const { outputFiles } = await build({
    entryPoints: ['scripts/lib/rayenExtensionSmoke/readerPrototypeWorker.mjs'],
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    globalName: 'HhrLocalReader',
  });
  // Instrument only the unpacked test copy. Stop if the dependency changes its private reader.
  const clientPath = path.join(extensionPath, 'fichamedico/fichamedico-clinical-client.js');
  const source = await readFile(clientPath, 'utf8');
  const readJson = "options => request({ ...options, responseType: 'json' })";
  const projection = 'const projection = root.HhrFichaMedicoHistoryReadModel.project(result.data);';
  for (const anchor of [readJson, projection]) {
    assert.equal(
      source.split(anchor).length,
      2,
      'Review the clinical reader before comparing versions'
    );
  }
  await writeFile(
    clientPath,
    source
      .replace(readJson, 'HhrLocalReader.checkLists(' + readJson + ')')
      .replace(
        projection,
        'const projection = HhrLocalReader.projectHistory(result.data, root.HhrFichaMedicoHistoryReadModel.project); if (projection.error) return projection;'
      )
  );
  await appendFile(
    path.join(extensionPath, 'censo/patient-clinical-bundle-runtime.js'),
    '\n;' + outputFiles[0].text
  );
  await writeFile(
    path.join(extensionPath, 'manifest.json'),
    JSON.stringify({
      ...manifest,
      name: 'HHR · Prueba local',
      version_name: manifest.version + '-local',
    })
  );
};

const browserReaders = await build({
  stdin: {
    contents: `
        import { SESSION_OWNER_KEY } from './src/services/session/sessionOwnerKey';
        import { setSessionGeneration } from './src/services/session/sessionStorageTransition';
        export { createEloisaReaderPrototype } from './src/tests/support/clinicalSyncSimulator/eloisaReaderPrototype';
        export { parseHistoryScales } from './src/features/rayen-import/mapping/parseHistoryScales';
        export { requestDeviceReport, requestHistoryScales, requestScalesReport } from './src/features/rayen-import/bridge/rayenImportBridge';
        localStorage.setItem(SESSION_OWNER_KEY, 'demo');
        setSessionGeneration('simulation', 'demo');
      `,
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: 'iife',
  globalName: 'ClinicalReads',
});

const device = {
  name: 'VVP',
  location: 'demo',
  installationDatetime: '2024-03-01T01:20:00.000-03:00',
  expirationDatetime: '2024-03-03T01:20:00.000-03:00',
  removedDatetime: null,
};
const sources = [
  [
    'history',
    '/getPatientEncounterHistoryReportServer/',
    [
      {
        vitalSignObsResume: [{ LABEL: 'FC', VALUE: '72' }],
        evaluationInstrumentsResume: [{ FORM_NAME: 'Braden', VALUE: '17' }],
      },
    ],
  ],
  ['forms', '/encounterFormEntry/', [{ guid: 'demo-form', formCodigo: 'INSTRUMENTO' }]],
  ['devices', '/invasiveDeviceEntry/', [device]],
];

const verifyClinicalSources = async ({ worker, hhr, day, candidate }) => {
  await worker.evaluate(() => {
    globalThis.__alertsFixture = { status: 200, data: [] };
    globalThis.__pdfReads = 0;
  });
  const accepted = {};
  let rejected = 0;
  let malformed = 0;
  for (const [source, path, valid] of sources) {
    const samples = [
      ['valid', 200, valid],
      ['partial', 206, []],
      ['null row', 200, [null]],
    ];
    if (source === 'history')
      samples.push(
        ['invalid vitals', 200, [{ ...valid[0], vitalSignObsResume: [null] }]],
        ['invalid scales', 200, [{ ...valid[0], evaluationInstrumentsResume: [null] }]]
      );
    for (const [name, status, data] of samples) {
      await worker.evaluate(
        value => {
          globalThis.__readFault = value;
        },
        { path, status, data }
      );
      const bundle = await requestClinicalBundle(hhr, day);
      const individual = await hhr.evaluate(
        ({ source, day }) => {
          if (source === 'history')
            return ClinicalReads.requestHistoryScales('141121', day, { lookbackDays: 7 }, 12000);
          if (source === 'forms') return ClinicalReads.requestScalesReport('141121', 12000);
          return ClinicalReads.requestDeviceReport('141121', day, 12000);
        },
        { source, day }
      );
      const pair = [bundle[source], individual];
      for (const result of pair) {
        assert.ok(result, source);
        const failed = Boolean(result.error || result.errorCode);
        if (name === 'valid') {
          assert.ok(!failed, source);
          if (source === 'history') {
            assert.equal(result.vitalEvents[0].vitalSignObsResume[0].VALUE, '72');
            assert.equal(result.events[0].evaluationInstrumentsResume[0].VALUE, '17');
          } else if (source === 'devices') {
            assert.equal(result.entries[0].name, device.name);
            assert.equal(result.entries[0].installationDatetime, device.installationDatetime);
            assert.ok(!result.entries[0].removedDatetime);
          } else assert.equal(result.forms[0].guid, 'demo-form');
        } else {
          malformed++;
          if (candidate) assert.ok(failed, source + ' accepted ' + name);
          if (name === 'invalid vitals') {
            assert.equal(result.events[0].evaluationInstrumentsResume[0].VALUE, '17');
            assert.deepEqual(result.vitalEvents, []);
          }
          if (name === 'invalid scales') {
            assert.equal(result.vitalEvents[0].vitalSignObsResume[0].VALUE, '72');
            assert.deepEqual(result.events, []);
          }
          if (candidate && source === 'history') {
            assert.equal(result.coverageWindowStartIsoDay, undefined);
            assert.equal(result.coverageWindowEndIsoDay, undefined);
          }
          if (failed) rejected++;
        }
      }
      if (name === 'valid') accepted[source] = pair;
      assert.deepEqual(bundle.alerts.alerts, []);
      for (const key of ['history', 'forms', 'devices'].filter(key => key !== source)) {
        assert.ok(bundle[key] && !bundle[key].error && !bundle[key].errorCode, key);
      }
    }
  }
  const pdfReads = await worker.evaluate(() => globalThis.__pdfReads);
  if (candidate)
    assert.equal(
      pdfReads,
      4,
      'Only the two invalid device responses may require a PDF on each channel'
    );
  console.log(
    'Rejected on combined and individual channels:',
    rejected,
    '/',
    malformed,
    'Device PDF attempts:',
    pdfReads
  );

  // Exercise transport of a valid backup and recovery on the next JSON read.
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText('Synthetic report');
  const bytes = await pdf.save();
  await worker.evaluate(data => {
    globalThis.__devicePdf = data;
    globalThis.__readFault = { path: '/invasiveDeviceEntry/', status: 200, data: [null] };
  }, Array.from(bytes));
  const backup = await requestClinicalBundle(hhr, day);
  assert.equal(backup.devices.source, 'pdf');
  assert.equal(backup.devices.base64, Buffer.from(bytes).toString('base64'));
  await worker.evaluate(() => {
    globalThis.__readFault = null;
  });
  const recovered = await requestClinicalBundle(hhr, day);
  assert.equal(recovered.devices.source, 'json');
  assert.deepEqual(recovered.devices.entries, []);
  assert.equal(await worker.evaluate(() => globalThis.__pdfReads), pdfReads + 1);
  const cancelled = await hhr.evaluate(async fecha => {
    const patient = { clinicalEpisodeId: '141121', patientName: 'Sintético', rut: 'demo' };
    const census = { date: fecha, beds: { R1: patient } };
    const { fetchPatientClinicalBundle: read } = ClinicalReads.createEloisaReaderPrototype(
      () => census,
      new AbortController().signal
    );
    const result = await read('141121', fecha, { censusDate: fecha });
    if (result.alerts?.error || !result.alerts?.alerts)
      throw new Error('No verified alert response');
    const pending = read('141121', fecha, { censusDate: fecha });
    patient.clinicalEpisodeId = 'replacement';
    try {
      await pending;
      return false;
    } catch (error) {
      return error.name === 'AbortError';
    }
  }, day);
  assert.ok(cancelled, 'A late bundle must not reach a different episode');
  return { accepted, pdfReads };
};

const run = async (extensionPath, candidate) => {
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--disable-extensions-except=' + extensionPath,
      '--load-extension=' + extensionPath,
    ],
  });
  try {
    await context.route('**/*', route => route.abort());
    await installSyntheticFixtureRoutes({ context, getSessionExpired: () => false });
    const worker =
      context.serviceWorkers()[0] ||
      (await context.waitForEvent('serviceworker', { timeout: 15000 }));
    await installSyntheticClinicalBackend(worker);
    const day = await worker.evaluate(() => {
      const backend = globalThis.fetch;
      globalThis.fetch = async (input, init) => {
        const url = new URL(String(input));
        const fault = globalThis.__readFault;
        if (fault && url.pathname.includes(fault.path)) {
          return Response.json(fault.data, { status: fault.status });
        }
        if (url.pathname.endsWith('.pdf')) {
          globalThis.__pdfReads++;
          if (globalThis.__devicePdf)
            return new Response(new Uint8Array(globalThis.__devicePdf), {
              headers: { 'Content-Type': 'application/pdf' },
            });
          return new Response(null, { status: 404 });
        }
        if (url.pathname.includes('/alertEntry/')) {
          const { status, data } = globalThis.__alertsFixture;
          globalThis.__alertReads++;
          return new Response(status === 204 ? null : JSON.stringify(data), {
            status,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.pathname.includes('/inputOutputHydricBalanceEntry/')) return Response.json([]);
        return backend(input, init);
      };
      globalThis.__alertReads = 0;
      globalThis.__pdfReads = 0;
      return HhrClinicalDayRuntime.clinicalDayAt(new Date());
    });
    const ficha = await context.newPage();
    const hhr = await context.newPage();
    // Keep a session without opening the chart. Its own background form and
    // history reads can otherwise race the worker traffic measurement.
    const worklist = new URL('.', FIXTURE_URL).href;
    await Promise.all([ficha.goto(worklist), hhr.goto(HHR_FIXTURE_URL)]);
    await ficha.waitForFunction(() => document.documentElement.dataset.rayenRelay === '1');
    await hhr.addScriptTag({ content: browserReaders.outputFiles[0].text });
    await worker.evaluate(measureTraffic);
    const start = performance.now();
    const denied = await requestClinicalBundle(hhr, day);
    assert.equal(denied.alerts?.errorCode, 'episode_not_authorized');
    assert.equal(await worker.evaluate(() => globalThis.__alertReads), 0);
    await authorizeSyntheticEpisode(worker);
    const results = [];
    let reads = 0;
    for (const [name, status, data] of cases) {
      await worker.evaluate(
        value => {
          globalThis.__alertsFixture = value;
        },
        { status, data }
      );
      const result = await requestClinicalBundle(hhr, day);
      for (const key of ['devices', 'history', 'forms']) {
        assert.ok(
          result[key] && !result[key].error && !result[key].errorCode,
          name + ' failed in ' + key
        );
      }
      reads += status === 503 ? 2 : 1; // One retry belongs to the shared clinical client.
      assert.equal(await worker.evaluate(() => globalThis.__alertReads), reads, name);
      const alerts = result.alerts;
      assert.ok(alerts, name);
      results.push(alerts);
      console.log(
        candidate ? 'candidate' : 'reference',
        name,
        alerts.errorCode || alerts.alerts?.length
      );
    }
    const skipped = await requestClinicalBundle(hhr, '2020-01-01');
    assert.equal(skipped.alerts?.skipped, true);
    assert.equal(await worker.evaluate(() => globalThis.__alertReads), reads);
    const { accepted, pdfReads } = await verifyClinicalSources({ worker, hhr, day, candidate });
    const elapsedMs = Math.round(performance.now() - start);
    const { requests, peak, counts } = await worker.evaluate(() => globalThis.__traffic);
    const heapBytes = await workerHeap(hhr, worker);
    console.log({ requests, peak, counts, elapsedMs, heapBytes, retries503: reads - cases.length });
    counts['Resumen_diario_paciente.pdf'] -= pdfReads;
    assert.ok(peak > 0 && peak <= 6);
    if (candidate && nativeRoot) {
      await verifyNativeBoundaries(worker, () => requestClinicalBundle(hhr, day));
      await verifyTwoDayHistory(worker, hhr, day);
    }
    return { alerts: results, accepted, otherReads: counts };
  } finally {
    await context.close();
  }
};

const [, , referenceRoot, nativeRoot] = process.argv;
for (const root of [referenceRoot, nativeRoot]) {
  if (root) await access(path.join(root, 'extension/manifest.json'));
}
const { extensionPath, packageDirectory, manifest } = await unpackExtensionArtifact(
  referenceRoot ?? process.cwd()
);
let native;
try {
  console.log('Eloísa', manifest.version);
  const { alerts: reference, accepted, otherReads } = await run(extensionPath, false);
  if (nativeRoot) {
    native = await unpackExtensionArtifact(nativeRoot);
    console.log('Native candidate', native.manifest.version);
    await useNativeReader(native.extensionPath);
  } else {
    await addPrototype(extensionPath, manifest);
  }
  const {
    alerts: candidate,
    accepted: compared,
    otherReads: comparedReads,
  } = await run(native?.extensionPath ?? extensionPath, true);
  // The original worker also fetched a fifth section that never reached HHR.
  // Allow only its complete removal across revisions. Never normalize an increase.
  const expectedReads =
    nativeRoot && comparedReads.inputOutputHydricBalanceEntry === 0
      ? { ...otherReads, inputOutputHydricBalanceEntry: 0 }
      : otherReads;
  assert.deepEqual(comparedReads, expectedReads, 'Unexpected change in clinical requests');
  assert.deepEqual(compared, accepted);
  assert.deepEqual(candidate.slice(0, 3), reference.slice(0, 3));
  assert.deepEqual(candidate[0].alerts, [note]);
  for (const index of [1, 2]) assert.deepEqual(candidate[index].alerts, []);
  for (const index of [3, 4, 5]) assert.equal(candidate[index].errorCode, 'invalid_response');
  assert.ok(candidate[6].errorCode);
} finally {
  if (native) await rm(native.packageDirectory, { recursive: true, force: true });
  await rm(packageDirectory, { recursive: true, force: true });
}
