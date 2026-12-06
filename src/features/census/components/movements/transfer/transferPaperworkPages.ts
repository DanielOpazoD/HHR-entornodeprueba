import {
  type TransferPaperworkDocument,
  type TransferPaperworkField,
} from '../../../services/transfer-paperwork/catalog';
import {
  isTransferPaperworkFieldApplicable,
  type TransferPaperworkDocumentConfiguration,
} from '../../../services/transfer-paperwork/configuration';
import { formatClinicalClock, formatClinicalDayMonthYear } from '@/utils/clinicalTimeFormat';
import type { TransferPaperworkDraft } from '@/types/domain/movements';

export interface PaperworkSection {
  id: string;
  label: string;
  fields: TransferPaperworkField[];
}

export interface PaperworkPage {
  id: string;
  label: string;
  fields: TransferPaperworkField[];
  sections: PaperworkSection[];
}

const MAX_BASE_FIELDS_PER_PAGE = 18;
const SMALL_TRAILING_SECTION_MAX = 3;

const isResponsibleField = (field: TransferPaperworkField): boolean =>
  field.key === 'preparedBy' || field.sharedKey === 'preparedBy';

const shortSectionLabel = (label: string): string => {
  const trimmed = label.trim();
  const compactMap: Record<string, string> = {
    'Atención y estudios': 'Atención',
    'Muestras microbiológicas': 'Muestras',
    'Estudio de portación': 'Portación',
    'Contactos institucionales': 'Contactos',
    'Contactos del centro que deriva': 'Contactos',
    'Responsable y emisión': 'Emisión',
    'Requerimientos actuales': 'Requerimientos',
    'Elementos invasivos': 'Invasivos',
    'Heridas o úlceras': 'Heridas',
    'Virosis respiratoria': 'Virosis',
    'Adjuntos y responsable': 'Responsable',
    'Estudios y precauciones': 'Precauciones',
    'Antecedentes epidemiológicos': 'Epidemiología',
    'Dispositivos invasivos': 'Dispositivos',
    'Agentes identificados': 'Agentes',
    'SARS-CoV-2 y síntomas': 'SARS-CoV-2',
  };
  return compactMap[trimmed] ?? trimmed;
};

const buildPageLabel = (sections: readonly PaperworkSection[]): string => {
  const firstSection = sections[0];
  const lastSection = sections[sections.length - 1];
  if (!firstSection || !lastSection) return 'Formulario';
  if (sections.length === 1) return firstSection.label;
  const first = shortSectionLabel(firstSection.label);
  const last = shortSectionLabel(lastSection.label);
  return first === last ? firstSection.label : `${first} · ${last}`;
};

export function groupPaperworkFields(fields: readonly TransferPaperworkField[]): PaperworkPage[] {
  const groups = new Map<string, TransferPaperworkField[]>();
  for (const field of fields) {
    const section = field.section ?? 'Datos del formulario';
    const group = groups.get(section);
    if (group) group.push(field);
    else groups.set(section, [field]);
  }
  return [...groups.entries()].map(([section, items]) => ({
    id: section,
    label: section,
    fields: items,
    sections: [{ id: section, label: section, fields: items }],
  }));
}

export const episodeNote: TransferPaperworkField = {
  key: 'assessmentNote',
  label: 'Observación de enfermería al traslado',
  multiline: true,
  maxLength: 1500,
};

export function getDocumentPages(
  document: TransferPaperworkDocument,
  source: Readonly<Record<string, string>>,
  values: Readonly<Record<string, string>>,
  configuration?: TransferPaperworkDocumentConfiguration
): PaperworkPage[] {
  // Omit fixed/hidden fields and fields already imported from the census/transfer record.
  // Also keep only the first responsible field per document to prevent duplicates.
  let seenResponsible = false;
  const editable: TransferPaperworkField[] = [];
  for (const field of document.fields) {
    if (configuration?.[field.key]) continue;
    if (Object.hasOwn(source, field.key)) continue;
    if (isResponsibleField(field)) {
      if (seenResponsible) continue;
      seenResponsible = true;
    }
    editable.push(field);
  }

  const rawSections = new Map<string, TransferPaperworkField[]>();
  for (const field of editable) {
    const section = field.section ?? 'Datos del formulario';
    const group = rawSections.get(section);
    if (group) group.push(field);
    else rawSections.set(section, [field]);
  }

  interface SectionBucket {
    id: string;
    label: string;
    baseCount: number;
    fields: TransferPaperworkField[];
  }

  const buckets: SectionBucket[] = [...rawSections.entries()].map(([label, items]) => ({
    id: label,
    label,
    baseCount: items.filter(item => !item.showWhen).length || items.length,
    fields: items,
  }));

  // Pack consecutive sections into 1–3 compact views using baseCount so conditional
  // details appearing/disappearing never jump sections between tabs.
  const packed: SectionBucket[][] = [];
  for (const bucket of buckets) {
    const current = packed[packed.length - 1];
    const currentCount = current ? current.reduce((sum, item) => sum + item.baseCount, 0) : 0;
    if (
      current &&
      (currentCount + bucket.baseCount <= MAX_BASE_FIELDS_PER_PAGE ||
        bucket.baseCount <= SMALL_TRAILING_SECTION_MAX)
    ) {
      current.push(bucket);
    } else {
      packed.push([bucket]);
    }
  }

  const pages: PaperworkPage[] = [];
  for (const group of packed) {
    const sections: PaperworkSection[] = [];
    for (const bucket of group) {
      const applicable = bucket.fields.filter(field =>
        isTransferPaperworkFieldApplicable(field, values, configuration)
      );
      if (applicable.length) {
        sections.push({ id: bucket.id, label: bucket.label, fields: applicable });
      }
    }
    if (!sections.length) continue;
    pages.push({
      id: sections.map(section => section.id).join('::'),
      label: buildPageLabel(sections),
      sections,
      fields: sections.flatMap(section => section.fields),
    });
  }

  return pages;
}

export const isContactSection = (section: PaperworkSection): boolean =>
  section.fields.length >= 3 &&
  section.fields.every(field => / · (Nombre|Teléfono|Correo)$/.test(field.label));

export const groupSubsections = (fields: readonly TransferPaperworkField[]) => {
  const groups: { label: string; fields: TransferPaperworkField[] }[] = [];
  for (const field of fields) {
    const label = field.subsection ?? '';
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.fields.push(field);
    else groups.push({ label, fields: [field] });
  }
  return groups;
};

export const buildInitialDialogValues = (
  initialValues: Readonly<Record<string, string>>,
  initialDraft: TransferPaperworkDraft | undefined,
  documents: readonly TransferPaperworkDocument[],
  signedInResponsible: string
): Record<string, string> => {
  const next: Record<string, string> = { ...initialValues };
  const hasReviewedDocument = Object.values(initialDraft?.documents ?? {}).some(record =>
    Boolean(record?.review)
  );
  if (hasReviewedDocument) return next;

  const hasResponsibleField = documents.some(document => document.fields.some(isResponsibleField));
  if (hasResponsibleField && signedInResponsible && !next.preparedBy?.trim()) {
    next.preparedBy = signedInResponsible;
  }

  const now = Date.now();
  if (
    documents.some(document => document.fields.some(field => field.key === 'iaasPreparedDate')) &&
    !next.iaasPreparedDate?.trim()
  ) {
    next.iaasPreparedDate = formatClinicalDayMonthYear(now);
  }
  if (
    documents.some(document => document.fields.some(field => field.key === 'formTime')) &&
    !next.formTime?.trim()
  ) {
    next.formTime = formatClinicalClock(now);
  }
  return next;
};

export const updatePaperworkFieldValue = (
  previous: Readonly<Record<string, string>>,
  field: TransferPaperworkField,
  nextValue: string
): Record<string, string> => {
  if (field.sharedKey) {
    const hasDistinctOverride =
      Object.hasOwn(previous, field.key) &&
      (previous[field.key] ?? '') !== (previous[field.sharedKey] ?? '');
    if (hasDistinctOverride) {
      return { ...previous, [field.key]: nextValue };
    }
    return Object.hasOwn(previous, field.key)
      ? { ...previous, [field.sharedKey]: nextValue, [field.key]: nextValue }
      : { ...previous, [field.sharedKey]: nextValue };
  }
  return { ...previous, [field.key]: nextValue };
};
