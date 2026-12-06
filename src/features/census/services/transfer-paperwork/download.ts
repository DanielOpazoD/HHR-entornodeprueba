import PizZip from 'pizzip';
import { downloadBlob } from '@/utils/downloadBlob';
import type { TransferPaperworkDocument } from './catalog';
import type { TransferPaperworkDocumentConfiguration } from './configuration';
import { TransferPaperworkDownloadError } from './templateValues';
import { resolveTransferPaperworkTemplateValues } from './templateValues';
import { buildTransferPaperworkPdf } from './pdf';

const mainPart = {
  docx: 'word/document.xml',
  xlsx: 'xl/worksheets/sheet1.xml',
} as const;

const mediaType = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
} as const;

const templateFilename = ({ id, version, format }: TransferPaperworkDocument): string =>
  `${id}.v${version}.${format}`;

export const buildTransferPaperworkDocument = (
  document: TransferPaperworkDocument,
  bytes: Uint8Array,
  values: Readonly<Record<string, string>>,
  configuration?: TransferPaperworkDocumentConfiguration
): Uint8Array => {
  if (document.format === 'pdf')
    throw new TransferPaperworkDownloadError('Usa la generación del PDF original.');
  const templateValues = resolveTransferPaperworkTemplateValues(document, values, configuration);
  const archive = new PizZip(bytes);
  const part = mainPart[document.format];
  const template = archive.file(part)?.asText();
  if (!template?.includes('{{patientName}}')) {
    throw new TransferPaperworkDownloadError(
      'La plantilla descargada no corresponde al formulario.'
    );
  }

  // Only the main document or worksheet changes. Its original formatting and other
  // package parts, including logos, styles and print settings, are preserved.
  const documentXml = template.replace(/\{\{([A-Za-z][A-Za-z0-9]*)\}\}/g, (_, key: string) => {
    const value = templateValues.get(key);
    if (value === undefined) {
      throw new TransferPaperworkDownloadError(
        'El formulario y sus campos corresponden a versiones distintas.'
      );
    }
    return value;
  });
  archive.file(part, documentXml);
  return archive.generate({ type: 'uint8array', compression: 'DEFLATE' });
};

export const downloadTransferPaperworkDocument = async (
  document: TransferPaperworkDocument,
  values: Readonly<Record<string, string>>,
  configuration?: TransferPaperworkDocumentConfiguration
): Promise<void> => {
  const filename = templateFilename(document);
  const response = await fetch(import.meta.env.BASE_URL + 'docs/transfer-paperwork/' + filename);
  if (!response.ok) {
    throw new TransferPaperworkDownloadError('No se pudo cargar la plantilla del formulario.');
  }

  const template = new Uint8Array(await response.arrayBuffer());
  const generated =
    document.format === 'pdf'
      ? await buildTransferPaperworkPdf(document, template, values, configuration)
      : buildTransferPaperworkDocument(document, template, values, configuration);
  downloadBlob(
    new Blob([new Uint8Array(generated).buffer], { type: mediaType[document.format] }),
    document.id + '.' + document.format
  );
};
