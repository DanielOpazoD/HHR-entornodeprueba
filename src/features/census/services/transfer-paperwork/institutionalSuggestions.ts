import type { TransferPaperworkDocument } from './catalog';
import {
  resolveTransferPaperworkFieldRule,
  type TransferPaperworkDocumentConfiguration,
  type TransferPaperworkFieldRule,
} from './configuration';

// Organizational channels repeated across the supplied HHR correspondence. Named staff,
// dates, routes and clinical answers are deliberately not inferred from prior cases.
const contacts: Readonly<Record<string, string>> = {
  iaasUgcName: 'Enfermería Hospitalizados',
  iaasUgcPhone: '328388',
  iaasUgcEmail: 'hospitalizados@hospitalhangaroa.cl',
  iaasInfectionControlPhone: '328366',
  iaasMicrobiologyPhone: '328364',
};

export const getInstitutionalSuggestions = (
  document: TransferPaperworkDocument,
  existing?: TransferPaperworkDocumentConfiguration
): TransferPaperworkDocumentConfiguration => {
  const result: Record<string, TransferPaperworkFieldRule> = {};
  for (const field of document.fields) {
    if (existing?.[field.key]) continue;
    const value = field.suggestedValue ?? contacts[field.key];
    const rule = value && resolveTransferPaperworkFieldRule(field, { mode: 'fixed', value });
    if (rule) result[field.key] = rule;
  }
  return result;
};
