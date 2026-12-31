import { createRequire } from 'node:module';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listPatientOptionsWithPrescriptionPin } from '@/features/document-scanner/services/qrDocumentAccessService';
import { submitScannedDocument } from '@/features/document-scanner/services/documentScannerQueueService';
import {
  buildAdminHarness,
  createListUploadPatientOptionsHandler,
  resolveUploadPatientOptionForExactDate,
  seedPin,
} from './prescriptionAccessFunctions.testSupport';
import { buildHarness, validJpegBase64 } from './documentScannerFunctions.testSupport';

const transport = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock('firebase/functions', () => ({
  httpsCallable: (_functions: unknown, name: string) => (payload: unknown) =>
    transport.call(name, payload),
}));
vi.mock('@/services/firebase-runtime/functionsRuntime', () => ({
  defaultFunctionsRuntime: { getFunctions: async () => ({}) },
}));
const require = createRequire(import.meta.url);
const {
  createSubmitScannedDocumentHandler,
} = require('../../../functions/lib/document-scanner/documentScannerFunctions.js');
const {
  validatePinAgainstConfig,
} = require('../../../functions/lib/prescriptions/prescriptionAccessFunctions.js');

beforeEach(() => {
  vi.setSystemTime(new Date('2026-10-25T03:30:00.000Z'));
});

describe('real mobile dates against server handlers at 22:30 hospital time', () => {
  it('uploads the scanner document using the real QR client date and exact-date resolver', async () => {
    const dailyRecord = {
      beds: { H1C2: { patientName: 'Paciente Sintético', rut: '11.111.111-1' } },
    };
    const { admin, accessConfig } = buildAdminHarness({
      dailyRecords: { '2026-10-24': dailyRecord, '2026-10-25': dailyRecord },
    });
    await seedPin(accessConfig, '735192');
    const queue = buildHarness();
    const hospital = admin.firestore().collection('hospitals').doc('synthetic-hospital');
    if (!('collection' in hospital)) throw new Error('Synthetic hospital fixture is missing.');
    const firestore = {
      collection: () => ({
        doc: () => ({
          collection: (name: string) =>
            ['config', 'dailyRecords', 'prescriptionPinLockouts', 'functionsTelemetry'].includes(
              name
            )
              ? hospital.collection(name)
              : queue.firestore.collection().doc().collection(),
        }),
      }),
      runTransaction: queue.firestore.runTransaction,
    };
    const list = createListUploadPatientOptionsHandler({ firestore });
    const upload = createSubmitScannedDocumentHandler({
      firestore,
      storage: queue.storage,
      validatePin: validatePinAgainstConfig,
      resolvePatientOption: resolveUploadPatientOptionForExactDate,
    });
    transport.call.mockImplementation(async (name: string, payload: unknown) => ({
      data: await (name === 'listPrescriptionUploadPatientOptionsSantiago'
        ? list(payload)
        : upload(payload)),
    }));
    const options = await listPatientOptionsWithPrescriptionPin('735192');
    const patient = options.patientOptions[0];
    expect(patient.patientRut).toBe('');
    expect(patient.patientIdentityToken).toMatch(/^[a-f0-9]{24}$/);
    const result = await submitScannedDocument({
      pin: '735192',
      submissionKey: 'hospital-clock-scan-0001',
      requestDate: options.date,
      sourceDate: options.sourceDate ?? options.date,
      patientOptionKey: patient.key,
      expectedPatientToken: patient.patientIdentityToken,
      pageCount: 1,
      pageImagesBase64: [validJpegBase64],
    });
    expect(options.date).toBe('2026-10-24');
    expect(queue.records[result.id]).toMatchObject({
      requestDate: '2026-10-24',
      sourceDate: '2026-10-24',
      state: 'pending_eloisa',
      patientName: 'Paciente Sintético',
      patientRut: '11.111.111-1',
    });
    expect(Object.values(queue.blobs)[0].subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });
});
