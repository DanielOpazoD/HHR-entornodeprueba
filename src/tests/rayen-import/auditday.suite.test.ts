import '~/eloisa-extension/documentos/audit-day-annex.js';
import { resolveExtensionPath } from './extensionSourcePath';
import { BOTH, globals, makeRuntime, PATIENT_A } from './support/auditDocumentsRuntimeHarness';
import type { AuditRuntime } from './support/auditDocumentsRuntimeHarness';
import { mergeRayenBedCollisionResolutionReceipts } from '@/features/rayen-import/domain/applyCensusImportDiff';
import type { RayenBedCollisionResolutionReceipt } from '@/types/domain/rayenSync';
import { strFromU8, unzipSync } from 'fflate';
import { jsPDF } from 'jspdf';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as PDFLib from 'pdf-lib';
import { describe, expect, it } from 'vitest';

describe('auditDayAnnexExtension', () => {
  interface Entry {
    time: string;
    author: string;
    role: string;
    heading: string;
    lines: string[];
    flags: string[];
  }
  interface Model {
    day: string;
    sections: Array<{ title: string; entries: Entry[] }>;
  }
  const annex = (
    globalThis as unknown as {
      HhrAuditDayAnnex: {
        buildModel: (input: { events: unknown[]; day: string }) => Model;
        render: (input: {
          JsPDF: typeof jsPDF;
          model: Model;
          patient: { name: string; run: string; encId: string };
          generatedAt: number;
        }) => ArrayBuffer;
      };
    }
  ).HhrAuditDayAnnex;

  // Synthetic Ficha Médico history. Each field keeps its own clock, as measured: most are mainland,
  // vital signs are already Rapa Nui and medication orders are UTC.
  const events = [
    {
      publishDatetime: '2026-09-06T10:15:00',
      evolutionResume: [
        {
          OBE_PUBLISH_DATETIME: '2026-09-06T10:15:00',
          OBE_NOTES: 'Evolución sintética\nsegunda línea',
          HCP_FGN: 'Ana',
          HCP_FFN: 'Prueba',
          HCPR_NAME: 'Médico',
          OBE_AMENDED: true,
          id: 11,
        },
      ],
      vitalSignObsResume: [
        {
          PUBLISH_DATE: '2026-09-06T08:00:00',
          HCP_NAME: 'Enfermera Uno',
          HCPR_ROLE: 'Enfermera',
          LABEL: 'PA',
          VALUE: '120/80',
          ORDER: 2,
        },
        {
          PUBLISH_DATE: '2026-09-06T08:00:00',
          HCP_NAME: 'Enfermera Uno',
          HCPR_ROLE: 'Enfermera',
          LABEL: 'FC',
          VALUE: '80',
          ORDER: 1,
        },
      ],
      patientPharmaIndicationResume: [
        {
          PUBLISH_DATETIME: '2026-09-06T15:00:00',
          VIRTUAL_MEDICAL_PRODUCT: 'Medicamento sintético 1 g',
          POSOLOGY: 'cada 12 horas',
          HCP_NAME: 'Médico Prueba',
          HCP_ROLE: 'Médico',
          MRE_ID: 21,
        },
      ],
      pharmaPerformedActivityResume: [
        {
          PUBLISH_DATETIME: '2026-09-06T14:00:00',
          HCP_NAME: 'Técnico Uno',
          HCP_ROLE: 'TENS',
          PERF_ACTIVITY_NAME: 'Medicamento sintético 500 mg',
          POSOLOGY: 'cada 8 horas',
          PACT_PERFORMED: false,
          PACT_COULD_NOT_BE_PERFORMED: true,
          NOT_PERFORMED_MOTIVE: 'Paciente en ayuno',
        },
      ],
    },
    {
      publishDatetime: '2026-09-06T16:00:00',
      evaluationInstrumentsResume: [
        {
          FORM_NAME: 'Escala sintética',
          LABEL: 'Puntaje',
          VALUE: '18',
          PUBLISH_DATE_HCP_NAME: '06-09-2026 - 16:00 - Enfermera Dos - Enfermera',
        },
      ],
      futureResume: [{ ID: 5, ENC_ID: 9, NUEVO_CAMPO: 'valor nuevo', ARCHIVED: false }],
      // The same evolution published again must not appear twice.
      evolutionResume: [
        {
          OBE_PUBLISH_DATETIME: '2026-09-06T10:15:00',
          OBE_NOTES: 'Evolución sintética\nsegunda línea',
          HCP_FGN: 'Ana',
          HCP_FFN: 'Prueba',
          HCPR_NAME: 'Médico',
          OBE_AMENDED: true,
          id: 11,
        },
      ],
    },
    {
      // 00:30 of Sept 7 on the mainland: already in the official segment from Sept 7.
      publishDatetime: '2026-09-07T00:30:00',
      evolutionResume: [{ OBE_PUBLISH_DATETIME: '2026-09-07T00:30:00', OBE_NOTES: 'Otro día' }],
    },
  ];

  describe('HHR annex of a day Eloísa cannot report', () => {
    const model = annex.buildModel({ events, day: '2026-09-06' });
    const section = (title: string) => model.sections.find(item => item.title === title);

    it('keeps only that mainland day and shows every time in Rapa Nui', () => {
      expect(model.sections.map(item => item.title)).toEqual([
        'Evoluciones',
        'Indicaciones de medicamentos',
        'Administración de medicamentos',
        'Signos vitales',
        'Escalas y evaluaciones',
        'Otros registros (futureResume)',
      ]);
      // Sept 6: mainland UTC-3, Rapa Nui UTC-5.
      expect(section('Evoluciones')?.entries).toEqual([
        {
          groupKey: null,
          instant: Date.parse('2026-09-06T13:15:00Z'),
          time: '06-09-2026 08:15',
          author: 'Ana Prueba',
          role: 'Médico',
          heading: '',
          lines: ['Evolución sintética\nsegunda línea'],
          flags: ['Enmendado'],
        },
      ]);
      // Medication orders are UTC: 15:00 UTC is 10:00 in Rapa Nui.
      expect(section('Indicaciones de medicamentos')?.entries[0]).toMatchObject({
        time: '06-09-2026 10:00',
        lines: ['Medicamento sintético 1 g', 'Posología: cada 12 horas'],
      });
    });

    it('copies values as Eloísa gives them, grouped like the official report', () => {
      // Vital signs already come in Rapa Nui time: shown unchanged.
      expect(section('Signos vitales')?.entries[0]).toMatchObject({
        time: '06-09-2026 08:00',
        author: 'Enfermera Uno',
        lines: ['FC: 80', 'PA: 120/80'],
      });
      expect(section('Administración de medicamentos')?.entries[0].lines).toEqual([
        'Medicamento sintético 500 mg',
        'Posología: cada 8 horas',
        'No administrado',
        'Motivo: Paciente en ayuno',
      ]);
      expect(section('Escalas y evaluaciones')?.entries[0]).toMatchObject({
        time: '06-09-2026 14:00',
        author: 'Enfermera Dos',
        role: 'Enfermera',
        heading: 'Escala sintética',
        lines: ['Puntaje: 18'],
      });
    });

    it('does not drop a kind of record it does not know, nor show its technical fields', () => {
      expect(section('Otros registros (futureResume)')?.entries[0].lines).toEqual([
        'NUEVO_CAMPO: valor nuevo',
      ]);
    });

    it('renders a readable PDF that says it is not official', async () => {
      const buffer = annex.render({
        JsPDF: jsPDF,
        model,
        patient: { name: 'Paciente Prueba Uno', run: '11111111-1', encId: '901' },
        generatedAt: Date.parse('2026-11-02T21:10:00Z'),
      });

      const pdf = await PDFLib.PDFDocument.load(buffer);
      expect(pdf.getPageCount()).toBeGreaterThanOrEqual(1);
      const require = createRequire(import.meta.url);
      const pdfjs = await import(require.resolve('pdfjs-dist/legacy/build/pdf.mjs'));
      const doc = await pdfjs.getDocument({ data: new Uint8Array(buffer), disableFontFace: true })
        .promise;
      let text = '';
      for (let page = 1; page <= doc.numPages; page += 1) {
        text += (await (await doc.getPage(page)).getTextContent()).items
          .map((item: { str?: string }) => item.str ?? '')
          .join(' ');
      }
      expect(text).toContain('documento no oficial');
      expect(text).toContain('Evoluciones');
      expect(text).toContain('06-09-2026 08:15');
      expect(text).toContain('Paciente en ayuno');
      expect(text).toContain(
        'los signos vitales y la hora real de administración ya vienen en hora de Rapa Nui'
      );
    });

    it('says so when Ficha Médico has no records for the day', () => {
      expect(annex.buildModel({ events: [], day: '2026-09-06' }).sections).toEqual([]);
    });
  });
});

describe('auditDocumentsDeliveryExtension', () => {
  describe('audit download requests, cancellation and delivery', () => {
    it.each([
      ['more than 20 RUTs', { patients: Array.from({ length: 21 }, () => ({ run: PATIENT_A })) }],
      ['a wrong verifier digit', { patients: [{ run: '11111111-2' }] }],
      ['a repeated RUT', { patients: [{ run: PATIENT_A }, { run: '11.111.111-1' }] }],
      [
        'an inverted range',
        { patients: [{ run: PATIENT_A, dateFrom: '2026-08-01', dateTo: '2026-07-01' }] },
      ],
      ['no document type', { patients: [{ run: PATIENT_A }], documentTypes: [] }],
    ])('rejects %s without asking Eloísa', async (_case, request) => {
      const { runtime, fetchWithTimeout } = makeRuntime();

      const result = await runtime.handleRequest({
        requestId: 'req-7',
        documentTypes: BOTH,
        ...request,
      });

      expect(result.error).toEqual(expect.any(String));
      expect(fetchWithTimeout).not.toHaveBeenCalled();
    });

    it('stops without saving when HHR cancels or the session changes mid-download', async () => {
      let runtime: AuditRuntime | null = null;
      const setup = makeRuntime({
        pdfStatus: () => {
          runtime?.cancelAll();
          return null;
        },
      });
      runtime = setup.runtime;

      const result = await runtime.handleRequest({
        requestId: 'req-8',
        patients: [{ run: PATIENT_A }],
        documentTypes: BOTH,
      });

      expect(result).toMatchObject({ cancelled: true });
      expect(setup.fetchOfficialPdf).toHaveBeenCalledTimes(1);
      expect(setup.zipChunks()).toEqual([]);
    });

    it('never reads a passport as a RUT when called directly', async () => {
      const { runtime, fetchWithTimeout } = makeRuntime();

      const result = await runtime.handleRequest({
        requestId: 'req-20',
        patients: [{ run: 'P11111111-1' }],
        documentTypes: BOTH,
      });

      expect(result.error).toBe('Uno de los RUT no es válido.');
      expect(fetchWithTimeout).not.toHaveBeenCalled();
    });

    it('does not save the ZIP when a cancel arrives while its parts travel', async () => {
      let runtime: AuditRuntime | null = null;
      const setup = makeRuntime({
        pdfBytes: 2_500_000,
        tabReply: chunk => {
          if (chunk.requestId === 'req-21' && chunk.index === 0) runtime?.cancelAll();
          return { ok: true };
        },
      });
      runtime = setup.runtime;

      const result = await runtime.handleRequest({
        requestId: 'req-21',
        patients: [{ run: PATIENT_A }],
        documentTypes: BOTH,
      });
      const busy = await runtime.handleRequest({
        requestId: 'req-22',
        patients: [{ run: PATIENT_A }],
        documentTypes: BOTH,
      });

      expect(result).toMatchObject({ cancelled: true });
      const sent = setup.sendTabMessage.mock.calls
        .map(call => call[1] as Record<string, unknown>)
        .filter(
          message =>
            message.type === 'RAYEN_AUDIT_DOCUMENTS_FILE_CHUNK' && message.requestId === 'req-21'
        );
      expect(sent.map(message => message.discard ?? message.index)).toEqual([0, true]);
      expect(busy.ok).toBe(true);
    });

    it('is stopped by an HHR session change in the worker', () => {
      const background = readFileSync(resolveExtensionPath('salud/worker-routes.js'), 'utf8');
      const route = background.slice(background.indexOf('[M.HHR_SESSION_CHANGED]'));
      expect(
        route.slice(0, route.indexOf('}, ')).includes('auditDocumentsRuntime.cancelAll();')
      ).toBe(true);
    });

    it('accepts a bulk export only from an HHR tab', async () => {
      const { runtime, fetchWithTimeout } = makeRuntime();

      const result = await runtime.handleRequest({
        requestId: 'req-13',
        patients: [{ run: PATIENT_A }],
        documentTypes: BOTH,
        sender: { tab: { id: 7, url: 'https://fichamedico.rayensalud.cl/dashboard' }, frameId: 0 },
      });

      expect(result.error).toBe('La descarga para auditoría solo se puede pedir desde HHR.');
      expect(fetchWithTimeout).not.toHaveBeenCalled();
    });

    it('hands a large ZIP to the HHR tab in parts that rebuild the same archive', async () => {
      const { runtime, archive, zipChunks } = makeRuntime({ pdfBytes: 2_500_000 });

      const result = await runtime.handleRequest({
        requestId: 'req-11',
        patients: [{ run: PATIENT_A }],
        documentTypes: BOTH,
      });

      expect(result.ok).toBe(true);
      expect(zipChunks().map(chunk => [chunk.index, chunk.total])).toEqual([
        [0, 3],
        [1, 3],
        [2, 3],
      ]);
      expect(Object.keys(archive())).toHaveLength(5);
    });

    it('does not report a ZIP as saved when the HHR tab does not confirm it', async () => {
      const { runtime } = makeRuntime({ tabReply: () => undefined });

      const result = await runtime.handleRequest({
        requestId: 'req-12',
        patients: [{ run: PATIENT_A }],
        documentTypes: BOTH,
      });

      expect(result.ok).not.toBe(true);
      expect(result.error).toContain('No se pudo guardar el ZIP en HHR');
    });

    it('sends progress with the type the HHR bridge listens for', () => {
      expect(globals.HhrAuditDocumentsRuntime.PROGRESS_MESSAGE_TYPE).toBe(
        globals.HhrRayenMessageContract.types.AUDIT_DOCUMENTS_PROGRESS
      );
    });

    it('runs one audit download at a time', async () => {
      const { runtime } = makeRuntime();

      const [first, second] = await Promise.all([
        runtime.handleRequest({
          requestId: 'req-9',
          patients: [{ run: PATIENT_A }],
          documentTypes: BOTH,
        }),
        runtime.handleRequest({
          requestId: 'req-10',
          patients: [{ run: PATIENT_A }],
          documentTypes: BOTH,
        }),
      ]);

      expect(first.ok).toBe(true);
      expect(second.error).toContain('en curso');
    });
  });

  describe('second attempts at reports the Eloísa server failed', () => {
    const isLongHistory = (url: URL) =>
      url.pathname.endsWith('GetHospitalizedEncounterHistory') &&
      url.searchParams.get('enc_id') === '502';

    it('recovers a history the busy report server failed the first time', async () => {
      const attempts = new Map<string, number>();
      const { runtime, archive, fetchOfficialPdf, sendTabMessage } = makeRuntime({
        pdfStatus: url => {
          if (!isLongHistory(url)) return null;
          const seen = (attempts.get(url.href) ?? 0) + 1;
          attempts.set(url.href, seen);
          return seen === 1 ? { status: 500, error: 'HTTP 500' } : null;
        },
      });

      const result = await runtime.handleRequest({
        requestId: 'req-30',
        patients: [{ run: PATIENT_A }],
        documentTypes: BOTH,
      });

      expect(result).toMatchObject({ ok: true, documentCount: 4, failedCount: 0 });
      expect(fetchOfficialPdf).toHaveBeenCalledTimes(5);
      expect(Object.keys(archive())).toHaveLength(5);
      expect(sendTabMessage).toHaveBeenCalledWith(42, {
        type: 'RAYEN_AUDIT_DOCUMENTS_PROGRESS',
        requestId: 'req-30',
        phase: 'retrying',
        done: 1,
        total: 1,
      });
    });

    it('gives up after three attempts and says so in the summary', async () => {
      const { runtime, archive, fetchOfficialPdf } = makeRuntime({
        pdfStatus: url => (isLongHistory(url) ? { status: 500, error: 'HTTP 500' } : null),
      });

      const result = await runtime.handleRequest({
        requestId: 'req-31',
        patients: [{ run: PATIENT_A }],
        documentTypes: BOTH,
      });

      expect(result).toMatchObject({ ok: true, documentCount: 3, failedCount: 1 });
      expect(fetchOfficialPdf).toHaveBeenCalledTimes(6);
      expect(strFromU8(archive()['00 Resumen.csv'])).toContain(
        'No descargado: HTTP 500 (3 intentos)'
      );
    });

    it('does not repeat a report Eloísa refused for a reason a retry cannot change', async () => {
      const { runtime, fetchOfficialPdf } = makeRuntime({
        pdfStatus: url => (isLongHistory(url) ? { status: 404, error: 'HTTP 404' } : null),
      });

      const result = await runtime.handleRequest({
        requestId: 'req-32',
        patients: [{ run: PATIENT_A }],
        documentTypes: BOTH,
      });

      expect(result).toMatchObject({ ok: true, failedCount: 1 });
      expect(fetchOfficialPdf).toHaveBeenCalledTimes(4);
    });

    it('saves nothing when the session is rejected during a second attempt', async () => {
      const attempts = new Map<string, number>();
      const { runtime, zipChunks } = makeRuntime({
        pdfStatus: url => {
          if (!isLongHistory(url)) return null;
          const seen = (attempts.get(url.href) ?? 0) + 1;
          attempts.set(url.href, seen);
          return seen === 1
            ? { status: 500, error: 'HTTP 500' }
            : { fatal: true, status: 401, error: 'Eloísa no autorizó el informe.' };
        },
      });

      const result = await runtime.handleRequest({
        requestId: 'req-33',
        patients: [{ run: PATIENT_A }],
        documentTypes: BOTH,
      });

      expect(result.error).toContain('Eloísa no autorizó el informe. No se descargó el ZIP.');
      expect(zipChunks()).toEqual([]);
    });
  });

  describe('stored ZIP writer', () => {
    it('computes the standard CRC-32', () => {
      expect(globals.HhrZipStoreWriter.crc32(new TextEncoder().encode('123456789'))).toBe(
        0xcbf43926
      );
    });

    it('writes an archive a standard reader opens with the same bytes', () => {
      const data = new Uint8Array([37, 80, 68, 70, 0, 255, 10]);
      const zip = globals.HhrZipStoreWriter.build(
        [
          { name: 'a.pdf', data },
          { name: 'b c.csv', data: new TextEncoder().encode('x;y') },
        ],
        { year: 2026, month: 11, day: 2, hour: 16, minute: 10, second: 0 }
      );

      const files = unzipSync(zip);
      expect(files['a.pdf']).toEqual(data);
      expect(strFromU8(files['b c.csv'])).toBe('x;y');
    });

    it('refuses names the Windows extractor would garble', () => {
      expect(() =>
        globals.HhrZipStoreWriter.build(
          [{ name: 'Historial hospitalización.pdf', data: new Uint8Array(1) }],
          {
            year: 2026,
            month: 1,
            day: 1,
            hour: 0,
            minute: 0,
            second: 0,
          }
        )
      ).toThrow();
    });
  });
});

describe('bedCollisionResolutionReceipts', () => {
  const receipt = (
    id: string,
    selectedEpisodeId = `selected-${id}`
  ): RayenBedCollisionResolutionReceipt => ({
    id,
    selectedEpisodeId,
    otherEpisodeId: `other-${id}`,
    otherDisposition: { kind: 'remove' },
  });

  describe('mergeRayenBedCollisionResolutionReceipts', () => {
    it('retains an updated old receipt when the bounded history also receives a new one', () => {
      const current = Array.from({ length: 50 }, (_, index) => receipt(`collision-${index}`));
      const updatedOldest = receipt('collision-0', 'selected-updated');

      const merged = mergeRayenBedCollisionResolutionReceipts(current, [
        updatedOldest,
        receipt('collision-new'),
      ]);

      expect(merged).toHaveLength(50);
      expect(merged.at(-2)).toEqual(updatedOldest);
      expect(merged.at(-1)?.id).toBe('collision-new');
      expect(merged.some(item => item.id === 'collision-1')).toBe(false);
    });
  });
});
