import { readFileSync } from 'node:fs';
import path from 'node:path';

import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { IMAGING_TEMPLATES } from '@/features/census/components/imaging-request/imagingRequestPdfCoordinates';
import { printImagingDocument } from '@/features/census/components/imaging-request/imagingRequestPdfService';
import { DataFactory } from '@/tests/factories/DataFactory';

import { injectPrintScriptAndOpen } from '@/features/census/components/imaging-request/pdfBrowserUtils';

vi.mock(import('@/features/census/components/imaging-request/pdfBrowserUtils'), async original => ({
  ...(await original()),
  injectPrintScriptAndOpen: vi.fn(),
}));

const standardFontDataUrl = path.resolve('node_modules/pdfjs-dist/standard_fonts') + path.sep;

const syntheticPatients = [
  {
    patient: DataFactory.createMockPatient('R1', {
      pathology: 'Neumonía\nControl radiológico',
      patientName: 'Ana María de los Ángeles Valentina Rosa Elena de la Fuente Pakarati',
      firstName: 'Ana María de los Ángeles Valentina Rosa Elena',
      lastName: 'de la Fuente',
      secondLastName: 'Pakarati',
    }),
    printed: 'ANA MARÍA DE LOS ÁNGELES DE LA FUENTE PAKARATI',
  },
  {
    // Too long for any template at 10 pt: the line shrinks instead of running on.
    patient: DataFactory.createMockPatient('R2', {
      pathology:
        'DIAGNÓSTICO SINTÉTICO DE PRUEBA CON DESCRIPCIÓN EXTENSA PARA VERIFICAR EL AJUSTE COMPLETO DE LA LÍNEA',
      patientName: 'Maximiliano Bartolomé Constantino Fernando Rapahango Tepano Hereveri Teao',
      firstName: 'Maximiliano Bartolomé Constantino Fernando',
      lastName: 'Rapahango Tepano',
      secondLastName: 'Hereveri Teao',
    }),
    printed: 'MAXIMILIANO BARTOLOMÉ CONSTANTINO RAPAHANGO TEPANO HEREVERI TEAO',
  },
  {
    // Eloísa sent the whole name as given names: without a surname nothing is shortened.
    patient: DataFactory.createMockPatient('R4', {
      pathology: 'Control',
      patientName: 'Ana María Josefa Soto Rojas',
      firstName: 'Ana María Josefa Soto Rojas',
      lastName: '',
      secondLastName: '',
    }),
    printed: 'ANA MARÍA JOSEFA SOTO ROJAS',
  },
];

const readTextItems = async (bytes: Uint8Array) => {
  const pdf = await getDocument({
    data: bytes,
    standardFontDataUrl,
    useWorkerFetch: false,
  }).promise;
  try {
    const content = await (await pdf.getPage(1)).getTextContent();
    return content.items.flatMap(item =>
      'str' in item ? [{ text: item.str, x: item.transform[4], width: item.width }] : []
    );
  } finally {
    await pdf.destroy();
  }
};

describe('imaging request PDFs · patient fields', () => {
  beforeEach(() => {
    vi.mocked(injectPrintScriptAndOpen).mockClear();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (templatePath: string) => {
        const bytes = readFileSync(path.resolve('public', templatePath.replace(/^\//, '')));
        return new Response(new Uint8Array(bytes));
      })
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe.each(['solicitud', 'encuesta', 'consentimiento'] as const)('%s', doc => {
    it.each(syntheticPatients)(
      'imprime los campos de $patient.bedId sin identificadores en el nombre del archivo',
      async ({ patient, printed }) => {
        const physician = 'DRA. NOMBRE SINTÉTICO PRIMER APELLIDO SEGUNDO APELLIDO';
        await printImagingDocument(doc, { ...patient, birthDate: '1985-08-27' }, physician);
        expect(injectPrintScriptAndOpen).toHaveBeenCalledOnce();
        const [{ fileName, filledBytes }] = vi.mocked(injectPrintScriptAndOpen).mock.calls[0];
        expect(fileName).toBe(`IMPRIMIR_${doc[0].toUpperCase()}${doc.slice(1)}.pdf`);
        const items = await readTextItems(filledBytes);
        const { fields } = IMAGING_TEMPLATES[doc];
        for (const [text, field] of [
          [printed, fields.nombreCompleto],
          [patient.rut, fields.rut],
          [patient.pathology.replace('\n', ' ').toUpperCase(), fields.diagnostico],
          [physician, fields.medicoTratante],
        ] as const) {
          expect(field.x).toBeGreaterThan(0);
          const matches = items.filter(item => item.text === text);
          expect(matches, text).toHaveLength(1);
          expect(matches[0].x).toBeCloseTo(field.x, 1);
          // pdf.js mide los espacios ligeramente más anchos que Helvetica.
          expect(matches[0].width).toBeLessThanOrEqual(field.maxWidth * 1.02);
        }
        if (doc === 'encuesta') {
          for (const [text, left, right] of [
            ['27', 163, 179],
            ['08', 184, 200],
            ['1985', 205, 227],
          ] as const) {
            const item = items.find(entry => entry.text === text);
            expect(item?.x).toBeGreaterThanOrEqual(left);
            expect(item!.x + item!.width).toBeLessThanOrEqual(right);
          }
        }
      }
    );
  });
});
