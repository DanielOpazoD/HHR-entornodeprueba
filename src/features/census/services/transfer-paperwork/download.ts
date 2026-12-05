import PizZip from 'pizzip';
import { downloadBlob } from '@/utils/downloadBlob';
import { transferPaperworkYesNo, type TransferPaperworkDocument } from './catalog';
import { TransferPaperworkDownloadError } from './downloadError';

const mainPart = {
  docx: 'word/document.xml',
  xlsx: 'xl/worksheets/sheet1.xml',
} as const;

const mediaType = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
} as const;

const templateFilename = ({ id, version, format }: TransferPaperworkDocument): string =>
  `${id}.v${version}.${format}`;

const escapeXml = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

const normalizeFieldText = (value: string): string =>
  Array.from(value.replace(/\r\n?/g, '\n'))
    .filter(character => {
      const point = character.codePointAt(0) ?? 0;
      return (
        point === 9 ||
        point === 10 ||
        (point >= 32 && (point < 0xd800 || point > 0xdfff) && point !== 0xfffe && point !== 0xffff)
      );
    })
    .join('')
    .trim();

const formatTemplateValue = (
  format: TransferPaperworkDocument['format'],
  value: string
): string => {
  if (format === 'xlsx') {
    // Excel decodes literal _xNNNN_ sequences in inline text.
    return escapeXml(value.replace(/_x[0-9a-f]{4}_/gi, match => '_x005F_' + match.slice(1)));
  }

  return escapeXml(value).replaceAll('\n', '</w:t><w:br/><w:t xml:space="preserve">');
};

const resolveTemplateValues = (
  document: TransferPaperworkDocument,
  values: Readonly<Record<string, string>>
): Map<string, string> => {
  const templateValues = new Map<string, string>();
  const diagnosisSummary = document.fields.find(field => field.key === 'ambulanceDiagnosisSummary');
  const summary = normalizeFieldText(values.ambulanceDiagnosisSummary ?? '');
  for (const field of document.fields) {
    if (field === diagnosisSummary) continue;
    const formDiagnosis = field.key === 'diagnosis' && diagnosisSummary;
    const normalized = (formDiagnosis && summary) || normalizeFieldText(values[field.key] ?? '');
    const value = field.multiline ? normalized : normalized.replaceAll(/\s+/g, ' ');
    if (field.required && !value) {
      throw new TransferPaperworkDownloadError('Completa el campo «' + field.label + '».');
    }
    const maxLength = formDiagnosis ? formDiagnosis.maxLength : field.maxLength;
    if (maxLength && Array.from(value).length > maxLength) {
      if (formDiagnosis) {
        throw new TransferPaperworkDownloadError(
          'Escribe un resumen de hasta ' +
            maxLength +
            ' caracteres en «' +
            formDiagnosis.label +
            '».'
        );
      }
      throw new TransferPaperworkDownloadError(
        'El campo «' + field.label + '» supera el máximo de caracteres.'
      );
    }
    if (value && field.options && !field.options.includes(value)) {
      throw new TransferPaperworkDownloadError(
        'Selecciona una opción válida para «' + field.label + '».'
      );
    }
    if (field.options === transferPaperworkYesNo) {
      templateValues.set(field.key + 'Yes', value === transferPaperworkYesNo[0] ? 'X' : '');
      templateValues.set(field.key + 'No', value === transferPaperworkYesNo[1] ? 'X' : '');
    } else {
      templateValues.set(field.key, formatTemplateValue(document.format, value));
    }
  }
  return templateValues;
};

export const buildTransferPaperworkDocument = (
  document: TransferPaperworkDocument,
  bytes: Uint8Array,
  values: Readonly<Record<string, string>>
): Uint8Array => {
  const templateValues = resolveTemplateValues(document, values);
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
  values: Readonly<Record<string, string>>
): Promise<void> => {
  const filename = templateFilename(document);
  const response = await fetch(import.meta.env.BASE_URL + 'docs/transfer-paperwork/' + filename);
  if (!response.ok) {
    throw new TransferPaperworkDownloadError('No se pudo cargar la plantilla del formulario.');
  }

  const template = new Uint8Array(await response.arrayBuffer());
  const generated = buildTransferPaperworkDocument(document, template, values);
  downloadBlob(
    new Blob([new Uint8Array(generated).buffer], { type: mediaType[document.format] }),
    document.id + '.' + document.format
  );
};
