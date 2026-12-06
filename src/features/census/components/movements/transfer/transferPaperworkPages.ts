import {
  transferPaperworkSharedFields,
  type TransferPaperworkDocument,
  type TransferPaperworkField,
} from '../../../services/transfer-paperwork/catalog';
import {
  isTransferPaperworkFieldApplicable,
  type TransferPaperworkDocumentConfiguration,
} from '../../../services/transfer-paperwork/configuration';

export interface PaperworkPage {
  id: string;
  label: string;
  fields: TransferPaperworkField[];
}

const fieldsPerPage = 4;

export function groupPaperworkFields(fields: readonly TransferPaperworkField[]): PaperworkPage[] {
  const groups = new Map<string, TransferPaperworkField[]>();
  for (const field of fields) {
    const section = field.section ?? 'Datos del formulario';
    const group = groups.get(section);
    if (group) group.push(field);
    else groups.set(section, [field]);
  }
  const pages: PaperworkPage[] = [];
  for (const [section, items] of groups) {
    for (let offset = 0; offset < items.length; offset += fieldsPerPage) {
      const count = Math.ceil(items.length / fieldsPerPage);
      pages.push({
        id: section + '/' + offset,
        label: count === 1 ? section : `${section} (${offset / fieldsPerPage + 1}/${count})`,
        fields: items.slice(offset, offset + fieldsPerPage),
      });
    }
  }
  return pages;
}

export const episodeNote: TransferPaperworkField = {
  key: 'assessmentNote',
  label: 'Observación de enfermería al traslado',
  multiline: true,
  maxLength: 1500,
};
export const episodePage: PaperworkPage = {
  id: 'episode',
  label: 'Evaluaciones y observación',
  fields: [episodeNote],
};

export function getDocumentPages(
  document: TransferPaperworkDocument,
  source: Readonly<Record<string, string>>,
  values: Readonly<Record<string, string>>,
  configuration?: TransferPaperworkDocumentConfiguration
): PaperworkPage[] {
  const fields = document.fields.filter(field => !configuration?.[field.key]);
  const editable = fields.filter(field => !Object.hasOwn(source, field.key));
  for (const common of transferPaperworkSharedFields) {
    if (
      fields.some(field => field.sharedKey === common.key) &&
      !fields.some(field => field.key === common.key)
    ) {
      editable.push({ ...common, section: 'Datos comunes' });
    }
  }
  const imported = fields
    .filter(field => Object.hasOwn(source, field.key))
    .map(field => ({ ...field, section: 'Datos del Censo' }));
  // Keep the page boundaries stable while conditional questions appear or disappear.
  const pages = groupPaperworkFields([...editable, ...imported]).map(page => ({
    ...page,
    fields: page.fields.filter(field =>
      isTransferPaperworkFieldApplicable(field, values, configuration)
    ),
  }));
  return [...pages.filter(page => page.fields.length), episodePage];
}
