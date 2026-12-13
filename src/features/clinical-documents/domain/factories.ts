import { renderClinicalDocument } from '@/domain/clinical-documents/rendering';
import type {
  ClinicalDocumentAuditActor,
  ClinicalDocumentPatientField,
  ClinicalDocumentRecord,
  ClinicalDocumentSection,
  ClinicalDocumentTemplate,
} from '@/domain/clinical-documents/entities';
import type { ClinicalDocumentEpisodeContext } from '@/features/clinical-documents/domain/clinicalDocumentEpisodeTypes';
import { stripClinicalDocumentHtml } from '@/features/clinical-documents/controllers/clinicalDocumentRichTextController';
import {
  CLINICAL_DOCUMENT_TEMPLATES,
  DEFAULT_CLINICAL_DOCUMENT_TEMPLATE_ID,
} from '@/features/clinical-documents/domain/rules';
import { CURRENT_CLINICAL_DOCUMENT_SCHEMA_VERSION } from '@/domain/clinical-documents/schema';
import { buildClinicalDocumentVersionSectionSnapshots } from '@/domain/clinical-documents/versionHistory';

const clonePatientFields = (
  template: ClinicalDocumentTemplate,
  values: Record<string, string>
): ClinicalDocumentPatientField[] =>
  template.patientFields.map(field => ({
    ...field,
    value: values[field.id] || '',
    visible: field.visible ?? true,
  }));

const cloneSections = (
  template: ClinicalDocumentTemplate,
  content?: ReadonlyMap<string, string>
): ClinicalDocumentSection[] =>
  template.sections.map(section => ({
    id: section.id,
    title: section.title,
    content: content?.get(section.id) ?? '',
    order: section.order,
    kind: section.kind,
    required: section.required,
    visible: section.visible ?? true,
  }));

export const getClinicalDocumentTemplate = (templateId?: string): ClinicalDocumentTemplate =>
  CLINICAL_DOCUMENT_TEMPLATES[templateId || DEFAULT_CLINICAL_DOCUMENT_TEMPLATE_ID] ??
  CLINICAL_DOCUMENT_TEMPLATES[DEFAULT_CLINICAL_DOCUMENT_TEMPLATE_ID];

/**
 * Restores a draft document to match a template structure.
 *
 * When `preserveContent` is true (default for template type changes),
 * sections are matched by ID and their content is kept if the new
 * template has a section with the same ID.
 *
 * When `preserveContent` is false (used by "Restablecer" button),
 * all section content is cleared to empty strings.
 *
 * Patient field values are always preserved regardless of the flag.
 */
export const restoreClinicalDocumentDraftTemplate = (
  record: ClinicalDocumentRecord,
  templateId = record.templateId,
  preserveContent = false
): ClinicalDocumentRecord => {
  const template = getClinicalDocumentTemplate(templateId);
  const patientFieldValues = Object.fromEntries(
    record.patientFields.map(field => [field.id, field.value])
  );
  const existingSectionContent = preserveContent
    ? new Map(record.sections.map(s => [s.id, s.content]))
    : undefined;
  const restoredRecord: ClinicalDocumentRecord = {
    ...record,
    documentType: template.documentType,
    templateId: template.id,
    templateVersion: template.version,
    title: template.title,
    patientInfoTitle: template.defaultPatientInfoTitle,
    footerMedicoLabel: template.defaultFooterMedicoLabel,
    footerEspecialidadLabel: template.defaultFooterEspecialidadLabel,
    patientFields: clonePatientFields(template, patientFieldValues),
    sections: cloneSections(template, existingSectionContent),
    pdf: undefined,
  };
  return {
    ...restoredRecord,
    ...renderClinicalDocument(restoredRecord, stripClinicalDocumentHtml),
  };
};

interface CreateClinicalDocumentDraftParams {
  templateId?: string;
  aiImportSections?: ClinicalDocumentSection[];
  hospitalId: string;
  actor: ClinicalDocumentAuditActor;
  episode: ClinicalDocumentEpisodeContext;
  patientFieldValues: Record<string, string>;
  medico: string;
  especialidad: string;
}

const buildDuplicateClinicalDocumentTitle = (title: string): string =>
  /\(copia\)$/i.test(title.trim()) ? title.trim() : `${title.trim()} (copia)`;

const initializeDraft = (
  record: Omit<
    ClinicalDocumentRecord,
    | 'id'
    | 'status'
    | 'isLocked'
    | 'isActiveEpisodeDocument'
    | 'audit'
    | 'currentVersion'
    | 'versionHistory'
  >,
  actor: ClinicalDocumentAuditActor,
  reason: 'manual' | 'ai_import'
): ClinicalDocumentRecord => {
  const id =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `clinical-document-${Date.now()}`;
  const now = new Date().toISOString();

  const sectionSnapshots = buildClinicalDocumentVersionSectionSnapshots(record);
  return {
    ...record,
    id,
    status: 'draft',
    isLocked: false,
    isActiveEpisodeDocument: true,
    currentVersion: 1,
    audit: {
      createdAt: now,
      createdBy: actor,
      updatedAt: now,
      updatedBy: actor,
    },
    ...renderClinicalDocument(record, stripClinicalDocumentHtml),
    versionHistory: [
      {
        version: 1,
        savedAt: now,
        savedBy: actor,
        reason,
        changedSectionIds: sectionSnapshots.map(snapshot => snapshot.sectionId),
        sectionSnapshots,
      },
    ],
  };
};

export const createClinicalDocumentDraft = ({
  templateId,
  aiImportSections,
  hospitalId,
  actor,
  episode,
  patientFieldValues,
  medico,
  especialidad,
}: CreateClinicalDocumentDraftParams): ClinicalDocumentRecord => {
  const template = getClinicalDocumentTemplate(templateId);
  const patientFields = clonePatientFields(template, patientFieldValues);
  const sections = aiImportSections ?? cloneSections(template);

  return initializeDraft(
    {
      schemaVersion: CURRENT_CLINICAL_DOCUMENT_SCHEMA_VERSION,
      hospitalId,
      documentType: template.documentType,
      templateId: template.id,
      templateVersion: template.version,
      title: template.title,
      patientInfoTitle: template.defaultPatientInfoTitle,
      footerMedicoLabel: template.defaultFooterMedicoLabel,
      footerEspecialidadLabel: template.defaultFooterEspecialidadLabel,
      patientRut: episode.patientRut,
      patientName: episode.patientName,
      episodeKey: episode.episodeKey,
      admissionDate: episode.admissionDate,
      sourceDailyRecordDate: episode.sourceDailyRecordDate,
      sourceBedId: episode.sourceBedId,
      patientFields,
      sections,
      medico,
      especialidad,
      annexIncludedInPrint: true,
      includePatientSignature: true,
    },
    actor,
    aiImportSections ? 'ai_import' : 'manual'
  );
};

export const duplicateClinicalDocumentDraft = (
  record: ClinicalDocumentRecord,
  actor: ClinicalDocumentAuditActor
): ClinicalDocumentRecord => {
  return initializeDraft(
    {
      ...structuredClone(record),
      title: buildDuplicateClinicalDocumentTitle(record.title),
      pdf: undefined,
    },
    actor,
    'manual'
  );
};
