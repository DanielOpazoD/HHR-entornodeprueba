import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

// The native reader is already in the artifact. Change only its static dependency in the
// disposable worker. Never enable it via a message, a storage flag or a second live read.
export const useNativeReader = async extensionPath => {
  const file = path.join(extensionPath, 'background.js');
  const worker = await readFile(file, 'utf8');
  const disabled = 'const clinicalSource = null;';
  assert.equal(worker.split(disabled).length, 2, 'Expected one disabled native reader');
  await writeFile(file, worker.replace(disabled, 'const clinicalSource = self.HhrClinicalSource;'));
};

// Measure the worker, not the Node runner or the page. Read a single aggregate at the
// end of each pass. GC is not synchronized, so this is diagnostic, never a leak test.
export const workerHeap = async (page, worker) => {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { targetInfos } = await cdp.send('Target.getTargets');
    const target = targetInfos.find(t => t.type === 'service_worker' && t.url === worker.url());
    assert.ok(target);
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: target.targetId });
    return await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('No worker heap measurement')), 5000);
      cdp.on('Target.receivedMessageFromTarget', event => {
        if (event.sessionId !== sessionId) return;
        const response = JSON.parse(event.message);
        if (response.id !== 1) return;
        clearTimeout(timeout);
        if (!response.result) reject(new Error('Worker heap unavailable'));
        else resolve(response.result.usedSize);
      });
      cdp
        .send('Target.sendMessageToTarget', {
          sessionId,
          message: JSON.stringify({ id: 1, method: 'Runtime.getHeapUsage' }),
        })
        .catch(reject);
    });
  } finally {
    await cdp.detach();
  }
};

export const measureTraffic = () => {
  const fetch = globalThis.fetch;
  let active = 0;
  const sources = [
    'alertEntry',
    'encounterFormEntry',
    'invasiveDeviceEntry',
    'getPatientEncounterHistoryReportServer',
    'inputOutputHydricBalanceEntry',
    'Resumen_diario_paciente.pdf',
  ];
  const counts = Object.fromEntries(sources.map(key => [key, 0]));
  const metrics = { requests: 0, peak: 0, counts };
  globalThis.__traffic = metrics;
  globalThis.fetch = async (...args) => {
    const pathname = new URL(String(args[0]), location.href).pathname;
    const source = sources.find(key => pathname.split('/').includes(key));
    if (!source) return fetch(...args);
    counts[source]++;
    metrics.requests++;
    metrics.peak = Math.max(metrics.peak, ++active);
    try {
      return await fetch(...args);
    } finally {
      active--;
    }
  };
};

// Extra probes run outside the timed matrix because they have no legacy equivalent.
export const verifyNativeBoundaries = async (worker, read) => {
  const path = '/invasiveDeviceEntry/';
  const initial = await worker.evaluate(() => globalThis.__pdfReads);
  for (const [status, data, code] of [
    [401, [], 'session_required'],
    [403, [], 'permission_denied'],
    [200, [{ name: 'VVP', encounterId: 'other' }], 'invalid_request'],
  ]) {
    await worker.evaluate(
      fault => {
        globalThis.__readFault = fault;
      },
      { path, status, data }
    );
    const bundle = await read();
    assert.equal(bundle.devices.errorCode, code);
    assert.equal(bundle.devices.base64, undefined);
    assert.equal(bundle.history.error, undefined);
    assert.equal(bundle.forms.error, undefined);
    assert.equal(await worker.evaluate(() => globalThis.__pdfReads), initial);
  }
  await worker.evaluate(() => {
    globalThis.__readFault = null;
  });
  assert.equal((await read()).devices.source, 'json');
  console.log('Native device checks: no PDF on denial or mismatch, JSON recovered');
};

// Run through the real extension channel, with only the two-day endpoint stubbed.
export const verifyTwoDayHistory = async (worker, hhr, day) => {
  await worker.evaluate(() => {
    globalThis.__readFault = {
      path: '/getPatientEncounterHistoryReportServer/false/0/0/-2',
      status: 200,
      data: ['Braden', 'Downton'].map((FORM_NAME, index) => {
        const publishDatetime = index ? '2026-01-16T10:00:00' : '2026-01-15T10:00:00';
        const common = { PUBLISH_DATE: publishDatetime, HCP_NAME: 'Demo', HCPR_ROLE: 'Test' };
        return {
          publishDatetime,
          evaluationInstrumentsResume: [{ FORM_NAME, LABEL: 'Puntaje', VALUE: index ? '0' : '17' }],
          vitalSignObsResume: [
            { ...common, LABEL: 'FC', VALUE: '72' },
            { ...common, LABEL: '', VALUE: 'Texto auxiliar', DATA_NRO: 3, ORDER: 1 },
            { ...common, LABEL: 'EVA', VALUE: 0 },
          ],
        };
      }),
    };
  });
  const { result, scales } = await hhr.evaluate(async fecha => {
    const result = await ClinicalReads.requestHistoryScales(
      '141121',
      fecha,
      { lookbackDays: 2 },
      12000
    );
    return { result, scales: ClinicalReads.parseHistoryScales(result.events) };
  }, day);
  assert.equal(result.error, undefined);
  assert.equal(result.effectiveLookbackDays, 2);
  assert.equal(result.coverageWindowStartIsoDay, undefined);
  assert.equal(result.coverageWindowEndIsoDay, undefined);
  assert.deepEqual(scales.map(scale => [scale.code, scale.total, scale.recordedDate]).sort(), [
    ['BRADEN', 17, '2026-01-15'],
    ['DOWNTON', 0, '2026-01-16'],
  ]);
  assert.equal(result.vitalEvents.length, 2);
  for (const event of result.vitalEvents) {
    assert.deepEqual(
      event.vitalSignObsResume.map(item => item.VALUE),
      ['72', '0']
    );
  }
  assert.equal(result.nursingActivity.length, 4);
  assert.ok(!JSON.stringify(result).includes('Texto auxiliar'));
  console.log(
    'Two-day history: both scales and named measurements retained without absence coverage'
  );
};
