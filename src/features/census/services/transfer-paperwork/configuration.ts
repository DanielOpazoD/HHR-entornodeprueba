import {
  getTransferPaperworkFieldValue,
  type TransferPaperworkDocument,
  type TransferPaperworkField,
} from './catalog';

export type TransferPaperworkFieldMode = 'visible' | 'hidden' | 'fixed';

export type TransferPaperworkFieldRule = { mode: 'hidden' } | { mode: 'fixed'; value: string };

export type TransferPaperworkDocumentConfiguration = Readonly<
  Record<string, TransferPaperworkFieldRule>
>;

export type TransferPaperworkConfiguration = Readonly<
  Record<string, Readonly<Record<string, TransferPaperworkDocumentConfiguration>>>
>;

export const getTransferPaperworkFieldModes = (
  field: TransferPaperworkField
): readonly TransferPaperworkFieldMode[] => {
  if (field.required || field.configuration === 'protected') return ['visible'];
  if (
    field.configuration === 'institutional' &&
    !field.options &&
    !field.sharedKey &&
    !field.multiline
  ) {
    return ['visible', 'hidden', 'fixed'];
  }
  return ['visible', 'hidden'];
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const fixedText = (field: TransferPaperworkField, value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().replace(/\s+/g, ' ');
  const oneLine = !value.includes('\n') && !value.includes('\r');
  const xmlText = [...normalized].every(character => {
    const point = character.codePointAt(0) ?? 0;
    return (
      point >= 32 && (point < 0xd800 || point > 0xdfff) && point !== 0xfffe && point !== 0xffff
    );
  });
  if (!normalized || !oneLine || !xmlText || [...normalized].length > (field.maxLength ?? 250)) {
    return undefined;
  }
  return normalized;
};

export const resolveTransferPaperworkFieldRule = (
  field: TransferPaperworkField,
  candidate: unknown
): TransferPaperworkFieldRule | undefined => {
  if (!isRecord(candidate)) return undefined;
  const modes = getTransferPaperworkFieldModes(field);
  if (candidate.mode === 'hidden' && modes.includes('hidden')) return { mode: 'hidden' };
  if (candidate.mode !== 'fixed' || !modes.includes('fixed')) return undefined;
  const value = fixedText(field, candidate.value);
  return value ? { mode: 'fixed', value } : undefined;
};

const effectiveRule = (
  field: TransferPaperworkField,
  candidate: unknown
): TransferPaperworkFieldRule | undefined => {
  const rule = resolveTransferPaperworkFieldRule(field, candidate);
  if (rule) return rule;
  // A malformed fixed rule must not restore a value from the patient's earlier draft.
  if (
    isRecord(candidate) &&
    candidate.mode === 'fixed' &&
    getTransferPaperworkFieldModes(field).includes('fixed')
  ) {
    return { mode: 'hidden' };
  }
  return undefined;
};

export const getTransferPaperworkDocumentConfiguration = (
  configuration: TransferPaperworkConfiguration | undefined,
  packId: string,
  document: TransferPaperworkDocument
): TransferPaperworkDocumentConfiguration => {
  const configuredFields = configuration?.[packId]?.[document.id];
  const rules: Record<string, TransferPaperworkFieldRule> = {};
  for (const field of document.fields) {
    const rule = effectiveRule(field, configuredFields?.[field.key]);
    if (rule) rules[field.key] = rule;
  }
  return rules;
};

export const getTransferPaperworkConfiguredFieldValue = (
  field: TransferPaperworkField,
  values: Readonly<Record<string, string>>,
  configuration?: TransferPaperworkDocumentConfiguration
): string => {
  if (!isTransferPaperworkFieldApplicable(field, values, configuration)) return '';
  const rule = effectiveRule(field, configuration?.[field.key]);
  if (rule?.mode === 'hidden') return '';
  if (rule?.mode === 'fixed') return rule.value;
  return getTransferPaperworkFieldValue(field, values);
};

export const isTransferPaperworkFieldApplicable = (
  field: TransferPaperworkField,
  values: Readonly<Record<string, string>>,
  configuration?: TransferPaperworkDocumentConfiguration
): boolean => {
  const condition = field.showWhen;
  if (!condition) return true;
  if (configuration?.[condition.key]?.mode === 'hidden') return false;
  return values[condition.key] === condition.value;
};
