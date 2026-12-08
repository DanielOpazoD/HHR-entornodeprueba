import { resolveUpcBadgeColor } from '@/features/census/components/patient-row/upcClassificationTone';
import { transferPaperworkPacks } from '@/features/census/services/transfer-paperwork/catalog';
import { buildTransferPaperworkPdf } from '@/features/census/services/transfer-paperwork/pdf';
import { transferPaperworkPdfLayouts } from '@/features/census/services/transfer-paperwork/pdfLayouts';
import { readFileSync } from 'node:fs';
import { decodePDFRawStream, PDFArray, PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { describe, expect, it } from 'vitest';

describe('transferPaperworkPdf', () => {
  const documents = transferPaperworkPacks
    .flatMap(pack => pack.documents)
    .filter(doc => doc.format === 'pdf');
  const loadTemplate = (id: string) => readFileSync(`public/docs/transfer-paperwork/${id}.v1.pdf`);
  const contents = (pdf: PDFDocument, page: number): string[] => {
    const entry = pdf.getPage(page).node.Contents();
    const refs = entry instanceof PDFArray ? entry.asArray() : entry ? [entry] : [];
    return refs.map(ref => {
      const stream = pdf.context.lookup(ref);
      if (!(stream instanceof PDFRawStream))
        throw new Error('Falta el contenido gráfico original.');
      return Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1');
    });
  };

  describe('Descarga sobre el PDF original', () => {
    it.each(documents)(
      'conserva todas las páginas y el contenido gráfico original de $id',
      async document => {
        const bytes = loadTemplate(document.id);
        const source = await PDFDocument.load(bytes);
        const result = await PDFDocument.load(
          await buildTransferPaperworkPdf(document, bytes, {
            patientName: 'Paciente de Prueba ÑÁÉÍÓÚ',
            rut: '11.111.111-1',
            iaasInfectionControlEmail: 'hospitalizados@hospitalhangaroa.cl',
          })
        );
        expect(result.getPageCount()).toBe(source.getPageCount());
        for (let page = 0; page < source.getPageCount(); page++) {
          expect(result.getPage(page).getSize()).toEqual(source.getPage(page).getSize());
          const original = contents(source, page);
          const filled = contents(result, page);
          for (const stream of original) expect(filled).toContain(stream);
          if (page > 0) expect(filled).toEqual(original);
        }
        expect(result.catalog.has(PDFName.of('AcroForm'))).toBe(false);
        expect(result.getPage(0).node.has(PDFName.of('Annots'))).toBe(false);
        expect(contents(result, 0).join('')).toContain('d1c1c9cdd3da');
      }
    );

    it.each(documents)('asigna una casilla original a cada campo de $id', document => {
      const keys = transferPaperworkPdfLayouts[document.id].flatMap(box => box.keys);
      for (const field of document.fields) {
        if (field.summaryFor) continue;
        expect(
          keys.some(
            key => key === field.key || key === field.key + 'Yes' || key === field.key + 'No'
          ),
          field.key
        ).toBe(true);
      }
    });

    it('rechaza desbordes y caracteres sin glifo sin truncar ni reducir la letra', async () => {
      const document = documents.find(doc => doc.id === 'huap-iaas')!;
      const bytes = loadTemplate(document.id);
      await expect(
        buildTransferPaperworkPdf(document, bytes, { patientName: 'W'.repeat(100) })
      ).rejects.toThrow('no cabe en su casilla original');
      await expect(
        buildTransferPaperworkPdf(document, bytes, { patientName: 'Prueba 🧪' })
      ).rejects.toThrow('no admite la fuente');
      await expect(
        buildTransferPaperworkPdf(document, bytes, {
          patientName: 'Paciente de prueba',
          rut: '11.111.111-1',
          diagnosis: 'Diagnóstico extenso '.repeat(50),
          huapDiagnosisSummary: 'Resumen verificado',
        })
      ).resolves.toBeInstanceOf(Uint8Array);
    });
  });
});

describe('upcClassificationTone', () => {
  describe('resolveUpcBadgeColor', () => {
    it('returns red colors for UCI', () => {
      const colors = resolveUpcBadgeColor('UPC_UCI');
      expect(colors.text).toContain('red');
      expect(colors.bg).toContain('red');
    });

    it('returns amber colors for UTI', () => {
      const colors = resolveUpcBadgeColor('UPC_UTI');
      expect(colors.text).toContain('amber');
      expect(colors.bg).toContain('amber');
    });

    it('returns transparent for null', () => {
      const colors = resolveUpcBadgeColor(null);
      expect(colors.bg).toContain('transparent');
    });
  });
});
