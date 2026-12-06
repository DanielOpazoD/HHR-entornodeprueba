import {
  isTransferPaperworkYesNo,
  transferPaperworkYesNo,
  type TransferPaperworkDocument,
} from './catalog';
import {
  getTransferPaperworkConfiguredFieldValue,
  type TransferPaperworkDocumentConfiguration,
} from './configuration';

export class TransferPaperworkDownloadError extends Error {
  override name = 'TransferPaperworkDownloadError';
}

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
  if (format === 'pdf') return value;
  if (format === 'xlsx') {
    // Excel decodes literal _xNNNN_ sequences in inline text.
    return escapeXml(value.replace(/_x[0-9a-f]{4}_/gi, match => '_x005F_' + match.slice(1)));
  }

  return escapeXml(value).replaceAll('\n', '</w:t><w:br/><w:t xml:space="preserve">');
};

export const resolveTransferPaperworkTemplateValues = (
  document: TransferPaperworkDocument,
  values: Readonly<Record<string, string>>,
  configuration?: TransferPaperworkDocumentConfiguration
): Map<string, string> => {
  const templateValues = new Map<string, string>();
  const diagnosisSummary = document.fields.find(
    field => field.key === 'ambulanceDiagnosisSummary' || field.summaryFor === 'diagnosis'
  );
  const summary = diagnosisSummary
    ? normalizeFieldText(
        getTransferPaperworkConfiguredFieldValue(diagnosisSummary, values, configuration)
      )
    : '';
  for (const field of document.fields) {
    if (field === diagnosisSummary) continue;
    const formDiagnosis = field.key === 'diagnosis' && diagnosisSummary;
    const normalized =
      (formDiagnosis && summary) ||
      normalizeFieldText(getTransferPaperworkConfiguredFieldValue(field, values, configuration));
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
    if (
      value &&
      field.options &&
      !isTransferPaperworkYesNo(field) &&
      !field.options.includes(value)
    ) {
      throw new TransferPaperworkDownloadError(
        'Selecciona una opción válida para «' + field.label + '».'
      );
    }
    if (isTransferPaperworkYesNo(field)) {
      templateValues.set(field.key + 'Yes', value === transferPaperworkYesNo[0] ? 'X' : '');
      templateValues.set(field.key + 'No', value === transferPaperworkYesNo[1] ? 'X' : '');
    } else {
      templateValues.set(field.key, formatTemplateValue(document.format, value));
      field.options?.forEach((option, index) => {
        templateValues.set(field.key + 'Option' + index, value === option ? 'X' : '');
      });
    }
  }
  return templateValues;
};
