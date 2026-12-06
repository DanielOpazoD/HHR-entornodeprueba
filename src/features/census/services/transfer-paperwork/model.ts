export interface TransferPaperworkField {
  key: string;
  label: string;
  required?: boolean;
  options?: readonly string[];
  multiline?: boolean;
  maxLength?: number;
  sharedKey?: 'preparedBy';
  configuration?: 'protected' | 'institutional';
  section?: string;
  subsection?: string;
  help?: string;
  showWhen?: { key: string; value: string };
  suggestedValue?: string;
  summaryFor?: 'diagnosis';
}

export interface TransferPaperworkDocument {
  id: string;
  label: string;
  format: 'docx' | 'xlsx' | 'pdf';
  version: string;
  fields: readonly TransferPaperworkField[];
  note?: string;
}

export interface TransferPaperworkPack {
  id: string;
  label: string;
  documents: readonly TransferPaperworkDocument[];
}

export const transferPaperworkYesNo = ['Sí', 'No'] as const;

export const transferPaperworkSharedFields = [
  { key: 'preparedBy', label: 'Responsable de los formularios', maxLength: 56 },
] as const satisfies readonly TransferPaperworkField[];

export const getTransferPaperworkFieldValue = (
  field: TransferPaperworkField,
  values: Readonly<Record<string, string>>
): string => {
  const value = values[field.key] ?? '';
  return !value.trim() && field.sharedKey ? (values[field.sharedKey] ?? '') : value;
};

export const isTransferPaperworkYesNo = (field: TransferPaperworkField): boolean =>
  field.options?.length === transferPaperworkYesNo.length &&
  field.options[0] === transferPaperworkYesNo[0] &&
  field.options[1] === transferPaperworkYesNo[1];
