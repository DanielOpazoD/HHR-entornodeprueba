// @vitest-environment jsdom
import '~/eloisa-extension/documentos/epicrisis-pdf.js';
import '~/eloisa-extension/contratos/eloisa-map.js';
import '~/eloisa-extension/contratos/clinical-formatters.js';
import '~/eloisa-extension/clinico/clinical-scales-derivation.js';
import '~/eloisa-extension/centro/official-pdf-reading.js';
import '~/eloisa-extension/centro/prescription-print.js';
import { resolveExtensionPath } from './extensionSourcePath';
import {
  RAYEN_OPEN_ENCOUNTER_REQUEST_TYPE,
  RAYEN_OPEN_ENCOUNTER_RESULT_TYPE,
  requestRayenEncounterNavigation,
} from '@/features/rayen-import/bridge/encounterNavigationBridge';
import {
  RAYEN_PATIENT_CLINICAL_BUNDLE_REQUEST_TYPE,
  RAYEN_PATIENT_CLINICAL_BUNDLE_RESULT_TYPE,
  requestPatientClinicalBundle,
} from '@/features/rayen-import/bridge/patientClinicalBundleChannel';
import {
  RAYEN_DEVICE_REPORT_REQUEST_TYPE,
  RAYEN_DEVICE_REPORT_RESULT_TYPE,
  requestDeviceReport,
} from '@/features/rayen-import/bridge/rayenImportBridge';
import { readFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('deviceEvidenceNegotiation', () => {
  describe('device evidence capability negotiation', () => {
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it('negotiates JSON in the bundled channel too, preserving the normalized section', async () => {
      const postMessage = vi.spyOn(window, 'postMessage').mockImplementation(message => {
        queueMicrotask(() =>
          window.dispatchEvent(
            new MessageEvent('message', {
              source: window,
              origin: window.location.origin,
              data: {
                type: RAYEN_PATIENT_CLINICAL_BUNDLE_RESULT_TYPE,
                reqId: message.reqId,
                devices: { entries: [], source: 'json' },
                history: { events: [] },
                forms: { forms: [] },
              },
            })
          )
        );
      });
      await expect(
        requestPatientClinicalBundle('synthetic-episode', '2026-09-05', {}, 100)
      ).resolves.toMatchObject({ devices: { entries: [], source: 'json' } });
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: RAYEN_PATIENT_CLINICAL_BUNDLE_REQUEST_TYPE,
          acceptEntries: true,
        }),
        window.location.origin
      );
    });

    it('keeps successful sections when the worker responds just after its 45 s backend deadline', async () => {
      vi.useFakeTimers();
      vi.spyOn(window, 'postMessage').mockImplementation(message => {
        const request = message as { reqId: string };
        setTimeout(() => {
          window.dispatchEvent(
            new MessageEvent('message', {
              source: window,
              origin: window.location.origin,
              data: {
                type: RAYEN_PATIENT_CLINICAL_BUNDLE_RESULT_TYPE,
                reqId: request.reqId,
                devices: { entries: [], source: 'json' },
                history: { events: [] },
                forms: { error: 'Tiempo de espera agotado consultando Eloísa.' },
              },
            })
          );
        }, 46_000);
      });

      const pending = requestPatientClinicalBundle('synthetic-episode', '2026-09-05');
      await vi.advanceTimersByTimeAsync(46_000);
      await expect(pending).resolves.toMatchObject({
        devices: { entries: [], source: 'json' },
        history: { events: [] },
        forms: { error: 'Tiempo de espera agotado consultando Eloísa.' },
      });
      expect(vi.getTimerCount()).toBe(0);
    });

    it('has the new page explicitly request structured entries', async () => {
      const postMessage = vi.spyOn(window, 'postMessage').mockImplementation(message => {
        const request = message as { reqId: string; acceptEntries?: boolean };
        queueMicrotask(() => {
          window.dispatchEvent(
            new MessageEvent('message', {
              source: window,
              origin: window.location.origin,
              data: {
                type: RAYEN_DEVICE_REPORT_RESULT_TYPE,
                reqId: request.reqId,
                entries: [],
                base64: '',
                source: 'json',
              },
            })
          );
        });
      });

      await expect(requestDeviceReport('episode-1', '2026-07-29', 100)).resolves.toMatchObject({
        source: 'json',
        entries: [],
      });
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: RAYEN_DEVICE_REPORT_REQUEST_TYPE,
          acceptEntries: true,
        }),
        window.location.origin
      );
    });

    it('has the extension preserve PDF compatibility unless the page opts in', () => {
      const source = readFileSync(resolveExtensionPath('contenido/content-hhr.js'), 'utf8');

      expect(source).toContain('acceptEntries: data.acceptEntries === true');
      expect(source).not.toContain('fecha: data.fecha, acceptEntries: true');
    });
  });
});

describe('encounterNavigationBridge', () => {
  describe('encounterNavigationBridge', () => {
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it('correlates the extension result with the generated request id', async () => {
      const postMessageSpy = vi.spyOn(window, 'postMessage');
      const request = requestRayenEncounterNavigation('141336', 1000);
      const payload = postMessageSpy.mock.calls[0]?.[0] as {
        reqId: string;
        type: string;
        encId: string;
      };

      expect(payload).toMatchObject({
        type: RAYEN_OPEN_ENCOUNTER_REQUEST_TYPE,
        encId: '141336',
      });

      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: window,
          data: {
            type: RAYEN_OPEN_ENCOUNTER_RESULT_TYPE,
            reqId: payload.reqId,
            ok: true,
            reused: true,
          },
        })
      );

      await expect(request).resolves.toEqual({ ok: true, reused: true, error: undefined });
    });

    it('forwards the manual-import route hint without changing the encounter id', async () => {
      const postMessageSpy = vi.spyOn(window, 'postMessage');
      const request = requestRayenEncounterNavigation('141336', 1000, 'nurse');
      const payload = postMessageSpy.mock.calls[0]?.[0] as {
        reqId: string;
        routeHint?: string;
      };

      expect(payload).toMatchObject({ routeHint: 'nurse' });
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: window,
          data: {
            type: RAYEN_OPEN_ENCOUNTER_RESULT_TYPE,
            reqId: payload.reqId,
            ok: true,
            reused: true,
          },
        })
      );
      await expect(request).resolves.toMatchObject({ ok: true });
    });

    it('returns an actionable timeout when the extension does not answer', async () => {
      vi.useFakeTimers();
      const request = requestRayenEncounterNavigation('141336', 50);

      await vi.advanceTimersByTimeAsync(51);

      await expect(request).resolves.toEqual({
        ok: false,
        reused: false,
        error: 'La extensión Eloísa no respondió. Recárgala y vuelve a intentarlo.',
      });
    });
  });
});

describe('epicrisisPdfExtension', () => {
  describe('epicrisis PDF extension', () => {
    it('places next control before one compact prescription page', async () => {
      const source = await PDFDocument.create();
      source.addPage([612, 792]);
      source.addPage([612, 792]);
      source.addPage([612, 792]);
      const helper = {
        extractOfficialEpicrisisLayout: async () => ({
          recipePageIndex: 1,
          recipeTitleY: 160,
          headerBottomY: 520,
          headerItems: [
            { x: 35, y: 700, text: 'DATOS DEL PACIENTE' },
            { x: 35, y: 670, text: 'RUN: 10.000.104-7 ' },
          ],
          recipeParts: [
            {
              items: [
                { x: 35, y: 160, text: 'RECETA DE ALTA' },
                { x: 35, y: 130, text: 'Medicamento' },
                { x: 35, y: 100, text: 'Tratamiento de prueba' },
              ],
              lines: [{ x0: 35, x1: 575, y: 120 }],
            },
            {
              items: [{ x: 35, y: 160, text: 'Continuación del tratamiento' }],
              lines: [],
            },
          ],
          control: {
            pageIndex: 2,
            headerItems: [
              { x: 35, y: 700, text: 'DATOS DEL PACIENTE' },
              { x: 35, y: 670, text: 'RUN: 10.000.104-7' },
            ],
            items: [
              { x: 35, y: 360, text: 'PRÓXIMO CONTROL' },
              { x: 35, y: 320, text: 'Profesional: Dr. Rodriguez' },
            ],
            lines: [],
          },
          titleItems: [
            { x: 260, y: 744 },
            { x: 260, y: 744 },
            { x: 260, y: 744 },
          ],
        }),
      };
      const api = (
        globalThis as typeof globalThis & {
          HhrEpicrisisPdf: {
            correctEpicrisisPrescriptionPages: (
              buffer: Uint8Array,
              inputHelper: typeof helper,
              pdfLibrary: typeof import('pdf-lib'),
              options: { expectedPatientRun: string }
            ) => Promise<Uint8Array>;
          };
        }
      ).HhrEpicrisisPdf;
      const corrected = await api.correctEpicrisisPrescriptionPages(
        await source.save(),
        helper,
        await import('pdf-lib'),
        { expectedPatientRun: '10.000.104-7' }
      );
      const result = await PDFDocument.load(corrected);
      expect(result.getPageCount()).toBe(4);
    });

    it('adds prescription pages instead of drawing continuation rows below the page', async () => {
      const source = await PDFDocument.create();
      source.addPage([612, 792]);
      source.addPage([612, 792]);
      source.addPage([612, 792]);
      const helper = {
        extractOfficialEpicrisisLayout: async () => ({
          recipePageIndex: 1,
          recipeEndPageIndex: 2,
          recipeTitleY: 160,
          headerBottomY: 520,
          headerItems: [
            { x: 35, y: 700, text: 'DATOS DEL PACIENTE' },
            { x: 35, y: 670, text: 'RUN: 10.000.104-7' },
          ],
          recipeParts: [
            {
              items: [
                { x: 35, y: 160, text: 'RECETA DE ALTA' },
                { x: 35, y: 100, text: 'Primer medicamento' },
              ],
              lines: [],
            },
            {
              items: Array.from({ length: 25 }, (_, index) => ({
                x: 35,
                y: 500 - index * 20,
                text: `Continuación ${index + 1}`,
              })),
              lines: [],
            },
          ],
          control: null,
          titleItems: [
            { x: 260, y: 744 },
            { x: 260, y: 744 },
            { x: 260, y: 744 },
          ],
        }),
      };
      const api = (
        globalThis as typeof globalThis & {
          HhrEpicrisisPdf: {
            correctEpicrisisPrescriptionPages: (
              buffer: Uint8Array,
              inputHelper: typeof helper,
              pdfLibrary: typeof import('pdf-lib'),
              options: { expectedPatientRun: string }
            ) => Promise<Uint8Array>;
          };
        }
      ).HhrEpicrisisPdf;
      const corrected = await api.correctEpicrisisPrescriptionPages(
        await source.save(),
        helper,
        await import('pdf-lib'),
        { expectedPatientRun: '10.000.104-7' }
      );
      const result = await PDFDocument.load(corrected);
      expect(result.getPageCount()).toBeGreaterThanOrEqual(4);
    });

    it('rejects a captured alta PDF from a different patient', async () => {
      const source = await PDFDocument.create();
      source.addPage([612, 792]);
      const helper = {
        extractOfficialEpicrisisLayout: async () => ({
          recipePageIndex: 0,
          recipeEndPageIndex: 0,
          recipeTitleY: 160,
          headerBottomY: 520,
          headerItems: [{ x: 35, y: 670, text: 'RUN: 11.111.111-1' }],
          recipeParts: [{ items: [{ x: 35, y: 100, text: 'Medicamento' }], lines: [] }],
          control: null,
          titleItems: [{ x: 260, y: 744 }],
        }),
      };
      const api = (
        globalThis as typeof globalThis & {
          HhrEpicrisisPdf: {
            correctEpicrisisPrescriptionPages: (
              buffer: Uint8Array,
              inputHelper: typeof helper,
              pdfLibrary: typeof import('pdf-lib'),
              options: { expectedPatientRun: string }
            ) => Promise<Uint8Array>;
          };
        }
      ).HhrEpicrisisPdf;
      await expect(
        api.correctEpicrisisPrescriptionPages(
          await source.save(),
          helper,
          await import('pdf-lib'),
          {
            expectedPatientRun: '10.000.104-7',
          }
        )
      ).rejects.toThrow('no corresponde al paciente seleccionado');
    });

    it('does not accept a partial RUN match from a longer patient identifier', async () => {
      const source = await PDFDocument.create();
      source.addPage([612, 792]);
      const helper = {
        extractOfficialEpicrisisLayout: async () => ({
          recipePageIndex: 0,
          recipeEndPageIndex: 0,
          recipeTitleY: 160,
          headerBottomY: 520,
          headerItems: [
            { x: 35, y: 670, text: 'RUN:' },
            { x: 130, y: 670, text: '10.000.104-7' },
          ],
          recipeParts: [{ items: [{ x: 35, y: 100, text: 'Medicamento' }], lines: [] }],
          control: null,
          titleItems: [{ x: 260, y: 744 }],
        }),
      };
      const api = (
        globalThis as typeof globalThis & {
          HhrEpicrisisPdf: {
            correctEpicrisisPrescriptionPages: (
              buffer: Uint8Array,
              inputHelper: typeof helper,
              pdfLibrary: typeof import('pdf-lib'),
              options: { expectedPatientRun: string }
            ) => Promise<Uint8Array>;
          };
        }
      ).HhrEpicrisisPdf;
      await expect(
        api.correctEpicrisisPrescriptionPages(
          await source.save(),
          helper,
          await import('pdf-lib'),
          {
            expectedPatientRun: '5.066.726-7',
          }
        )
      ).rejects.toThrow('no corresponde al paciente seleccionado');
    });

    it('uses a finite header boundary and accepts continuation pages without Próximo Control', () => {
      const source = readFileSync(resolveExtensionPath('centro/official-pdf-reading.js'), 'utf8');
      const epicrisisStart = source.indexOf('var extractOfficialEpicrisisLayout');
      const extractor = source.slice(epicrisisStart);
      expect(extractor).toContain('continuationDate ? continuationDate.y - 22 : headerBottomY');
      expect(extractor).toContain('headerContentBottomY = Math.max(0, headerDate.y - 4)');
      expect(extractor).toContain('item.y >= headerContentBottomY');
      expect(extractor).not.toContain('Number.POSITIVE_INFINITY');
      expect(extractor).not.toContain('recipeParts.length > 1 && !control');
      expect(extractor).toContain('recipeEndPageIndex: recipeEndPageIndex');
      expect(extractor).toContain('!pageRun || pageRun === recipePatientRun');
      expect(extractor).toContain('hasNoConflictingPatientRun(safeItems)');
      expect(extractor).toContain('controlTitle && hasNoConflictingPatientRun(continuationItems)');
      expect(extractor).toContain('hasMedication && hasPrescriptionLines');
      expect(extractor).toContain('if (!confirmedContinuation) break;');
      expect(extractor).not.toContain('hasMedicationDate');
    });
  });
});
