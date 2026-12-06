import { loadPdfLibGenerationRuntime } from '@/services/pdf/pdfLibRuntime';
import type { TransferPaperworkDocument } from './catalog';
import type { TransferPaperworkDocumentConfiguration } from './configuration';
import {
  TransferPaperworkDownloadError,
  resolveTransferPaperworkTemplateValues,
} from './templateValues';
import { transferPaperworkPdfLayouts } from './pdfLayouts';

const winAnsiExtras = '€\u0000‚ƒ„…†‡ˆ‰Š‹Œ\u0000Ž\u0000\u0000‘’“”•–—˜™š›œ\u0000žŸ';
const encodeOriginalFont = (value: string, label: string): number[] =>
  [...value].map(character => {
    const point = character.codePointAt(0)!;
    if ((point >= 32 && point <= 126) || (point >= 160 && point <= 255)) return point;
    const index = winAnsiExtras.indexOf(character);
    if (index >= 0 && character !== '\u0000') return 128 + index;
    throw new TransferPaperworkDownloadError(
      `«${label}» contiene un carácter que no admite la fuente del PDF original.`
    );
  });

/** Draw only the entered values, using the original page's embedded WinAnsi font.
 * Never replace page contents, move a printed label, resize a table or shrink its font.
 * Overflow is an actionable error instead of a clipped or silently truncated clinical value.
 */
export async function buildTransferPaperworkPdf(
  document: TransferPaperworkDocument,
  bytes: Uint8Array,
  values: Readonly<Record<string, string>>,
  configuration?: TransferPaperworkDocumentConfiguration
): Promise<Uint8Array> {
  const layout = transferPaperworkPdfLayouts[document.id];
  if (!layout || document.format !== 'pdf')
    throw new TransferPaperworkDownloadError('Falta el mapa del PDF original.');
  const {
    PDFDocument,
    PDFDict,
    PDFArray,
    PDFNumber,
    PDFName,
    PDFHexString,
    pushGraphicsState,
    popGraphicsState,
    beginText,
    endText,
    setFontAndSize,
    setTextMatrix,
    showText,
    setFillingRgbColor,
  } = await loadPdfLibGenerationRuntime();
  const resolved = resolveTransferPaperworkTemplateValues(document, values, configuration);
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const page = pdf.getPages()[0];
  if (!page || page.getWidth() !== 612 || page.getHeight() !== 792)
    throw new TransferPaperworkDownloadError('El PDF no corresponde al formato original.');
  // These original blank widgets duplicate the printed background (pixel-verified).
  // Remove their interactive layer so a viewer cannot cover the overlaid answers.
  page.node.delete(PDFName.of('Annots'));
  pdf.catalog.delete(PDFName.of('AcroForm'));
  const fonts = page.node.Resources()?.lookup(PDFName.of('Font'), PDFDict);
  if (!fonts) throw new TransferPaperworkDownloadError('El PDF original no contiene sus fuentes.');
  for (const box of layout) {
    const parts = box.keys.map(key => {
      const value = resolved.get(key);
      if (value === undefined)
        throw new TransferPaperworkDownloadError(
          'El PDF y sus campos corresponden a versiones distintas.'
        );
      return value;
    });
    let remaining = parts.filter(Boolean).join(' · ').replace(/\s+/g, ' ').trim();
    if (box.mode === 'mark') remaining = remaining ? 'X' : '';
    if (!remaining) continue;
    const label =
      document.fields.find(field =>
        box.keys.some(
          key => key === field.key || key === field.key + 'Yes' || key === field.key + 'No'
        )
      )?.label ?? 'Dato del formulario';
    const font = fonts.lookup(PDFName.of(box.font), PDFDict);
    if (font.get(PDFName.of('Encoding'))?.toString() !== '/WinAnsiEncoding')
      throw new TransferPaperworkDownloadError('La fuente del PDF original cambió.');
    const first = font.lookup(PDFName.of('FirstChar'), PDFNumber).asNumber();
    const widths = font.lookup(PDFName.of('Widths'), PDFArray);
    const width = (text: string) =>
      encodeOriginalFont(text, label).reduce((total, point) => {
        const index = point - first;
        const glyph =
          index >= 0 && index < widths.size() ? widths.lookupMaybe(index, PDFNumber) : undefined;
        if (!glyph || glyph.asNumber() <= 0)
          throw new TransferPaperworkDownloadError(
            `«${label}» contiene una letra no disponible en el PDF original.`
          );
        return total + (glyph.asNumber() * box.size) / 1000;
      }, 0);
    const lineHeight = box.size * 1.05;
    const lines = [
      ...Array.from({ length: Math.max(1, Math.floor(box.height / lineHeight)) }, (_, index) => ({
        x: box.x,
        y: box.y + box.height - box.size - index * lineHeight,
        width: box.width,
      })),
      ...(box.continuation ?? []),
    ];
    for (const line of lines) {
      if (!remaining) break;
      let count = 0;
      while (count < remaining.length && width(remaining.slice(0, count + 1)) <= line.width)
        count++;
      if (count < remaining.length) {
        const wordBoundary = remaining.lastIndexOf(' ', count);
        if (wordBoundary > 0) count = wordBoundary;
      }
      if (!count) break;
      const text = remaining.slice(0, count).trimEnd();
      const hex = encodeOriginalFont(text, label)
        .map(point => point.toString(16).padStart(2, '0'))
        .join('');
      page.pushOperators(
        pushGraphicsState(),
        beginText(),
        setFillingRgbColor(0, 0, 0),
        setFontAndSize(PDFName.of(box.font), box.size),
        setTextMatrix(1, 0, 0, 1, line.x, line.y),
        showText(PDFHexString.of(hex)),
        endText(),
        popGraphicsState()
      );
      remaining = remaining.slice(count).trimStart();
    }
    if (remaining)
      throw new TransferPaperworkDownloadError(
        `El texto de «${label}» no cabe en su casilla original. Abrevia ese campo para descargar sin cambiar el formato.`
      );
  }
  page.node.delete(PDFName.of('Annots'));
  return pdf.save({ updateFieldAppearances: false });
}
