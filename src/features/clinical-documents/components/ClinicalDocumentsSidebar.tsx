import React, { useRef, useState } from 'react';
import {
  ChevronDown,
  Copy,
  Download,
  FileText,
  History,
  Plus,
  UserRound,
  FlaskConical,
  Image,
  ListPlus,
  ArrowDownToLine,
  MoreHorizontal,
  PenLine,
  Wind,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import clsx from 'clsx';

import { getClinicalDocumentTypeLabel } from '@/features/clinical-documents/controllers/clinicalDocumentTemplateController';
import { formatClinicalDocumentAuthorName } from '@/features/clinical-documents/controllers/clinicalDocumentWorkspaceController';
import { formatClinicalDocumentDateTime } from '@/features/clinical-documents/domain/clinicalDocumentPresentation';
import { withCurrentClinicalDocumentVersionSnapshotFallback } from '@/domain/clinical-documents/versionHistory';
import type {
  ClinicalDocumentVersionMeta,
  ClinicalDocumentVersionSectionSnapshot,
} from '@/domain/clinical-documents/entities';
import type { ClinicalDocumentsSidebarProps } from '@/features/clinical-documents/contracts/clinicalDocumentsSidebarContracts';
import { ClinicalDocumentVersionHistory } from '@/features/clinical-documents/components/ClinicalDocumentVersionHistory';
import { useIsClinicalDocumentsMinimized } from '@/features/clinical-documents/components/ClinicalDocumentsMinimizedContext';

interface ClinicalDocumentVersionBadgeProps {
  currentVersion: number;
  versionHistory: ClinicalDocumentVersionMeta[];
  canRestoreSection?: boolean;
  onRestoreSection?: (
    section: Pick<ClinicalDocumentVersionSectionSnapshot, 'sectionId' | 'title' | 'content'>
  ) => void;
}

const ClinicalDocumentVersionBadge: React.FC<ClinicalDocumentVersionBadgeProps> = ({
  currentVersion,
  versionHistory,
  canRestoreSection = false,
  onRestoreSection,
}) => {
  const [showHistory, setShowHistory] = useState(false);
  const isMinimized = useIsClinicalDocumentsMinimized();

  return (
    <>
      <button
        type="button"
        onClick={e => {
          e.stopPropagation();
          setShowHistory(true);
        }}
        className="flex min-h-5 shrink-0 items-center gap-1 rounded px-1 text-[10px] tabular-nums text-slate-500 hover:bg-white hover:text-teal-700"
        title="Ver historial de versiones"
      >
        <History size={11} aria-hidden="true" />v{currentVersion}
      </button>
      {!isMinimized && showHistory && (
        <ClinicalDocumentVersionHistory
          versions={versionHistory}
          currentVersion={currentVersion}
          canRestoreSection={canRestoreSection}
          onRestoreSection={onRestoreSection}
          onClose={() => setShowHistory(false)}
        />
      )}
    </>
  );
};

const actionClass =
  'flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-100 hover:text-teal-800 disabled:cursor-not-allowed disabled:text-slate-400 [&>svg]:shrink-0 [&>svg]:text-slate-500';

const iconClass =
  'inline-flex size-6 shrink-0 items-center justify-center rounded text-slate-500 hover:bg-white hover:text-teal-800 disabled:opacity-45';

export const ClinicalDocumentsSidebar: React.FC<ClinicalDocumentsSidebarProps> = ({
  canEdit,
  canDelete,
  readOnlyMessage,
  patientName,
  templates,
  selectedTemplateId,
  onSelectTemplate,
  onCreateDocument,
  isCreatingDocument = false,
  documents,
  readStatus = 'ready',
  retryDocuments,
  selectedDocumentId,
  onSelectDocument,
  onDuplicateDocument,
  duplicatingDocumentId = null,
  onDeleteDocument,
  canDeleteDocument,
  onExportJson,
  onImportJson,
  onImportWithAi,
  isImportingWithAi = false,
  onAddClinicalUpdate,
  onToggleAnnex,
  hasAnnex,
  onRestoreVersionSection,
  patientRut,
  onOpenCnaf,
  onOpenLabDialog,
  onOpenMMRADDialog,
}) => {
  const importInputRef = useRef<HTMLInputElement>(null);
  const aiImportInputRef = useRef<HTMLInputElement>(null);
  const [showAdvancedTools, setShowAdvancedTools] = useState(false);
  const [showInsertTray, setShowInsertTray] = useState(false);
  const selectedDocument = documents.find(document => document.id === selectedDocumentId) || null;
  const editable = canEdit && !selectedDocument?.isLocked;
  const hasAdvancedTools = Boolean(
    (selectedDocument && onExportJson) || onImportJson || onImportWithAi
  );
  const hasInsertActions = editable && Boolean(onOpenLabDialog || onOpenMMRADDialog);
  const hasDocumentActions =
    editable && selectedDocumentId && (onAddClinicalUpdate || onToggleAnnex);

  return (
    <aside
      aria-label="Documentos del paciente"
      className="min-h-full divide-y divide-slate-100 bg-white px-3 text-xs text-slate-600 [&_button:focus-visible]:outline-2 [&_button:focus-visible]:outline-teal-600"
    >
      {patientName && (
        <div className="flex items-start gap-2 py-3">
          <UserRound size={15} className="mt-0.5 shrink-0 text-teal-700" aria-hidden="true" />
          <div className="min-w-0">
            <p className="font-semibold leading-snug text-slate-800 [overflow-wrap:anywhere]">
              {patientName}
            </p>
            {patientRut && (
              <p className="mt-0.5 text-[11px] tabular-nums text-slate-500">{patientRut}</p>
            )}
          </div>
        </div>
      )}

      <div className="space-y-1.5 py-2.5">
        {readOnlyMessage && (
          <p className="rounded-md bg-amber-50 p-2 text-[11px] text-amber-900">{readOnlyMessage}</p>
        )}
        <label className="block text-[11px] font-semibold text-slate-600">
          Tipo de documento
          <span className="relative mt-1 block">
            <select
              value={selectedTemplateId}
              onChange={event => onSelectTemplate(event.target.value)}
              className="h-8 w-full appearance-none rounded-md border border-slate-200 bg-white pl-2 pr-7 text-xs font-normal text-slate-800 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-100"
            >
              {templates.map(template => (
                <option key={template.id} value={template.id}>
                  {template.name}
                </option>
              ))}
            </select>
            <ChevronDown
              size={14}
              aria-hidden="true"
              className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-slate-500"
            />
          </span>
        </label>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onCreateDocument}
            disabled={!canEdit || !patientName || isCreatingDocument}
            className="flex h-8 flex-1 items-center justify-center gap-1.5 rounded-md bg-teal-700 font-semibold text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500"
          >
            <Plus size={15} aria-hidden="true" />
            {isCreatingDocument ? 'Creando…' : 'Crear documento'}
          </button>
          {hasAdvancedTools && (
            <button
              type="button"
              aria-label="Herramientas avanzadas"
              title="Más opciones"
              aria-expanded={showAdvancedTools}
              onClick={() => setShowAdvancedTools(current => !current)}
              className="inline-flex size-8 shrink-0 items-center justify-center rounded-md border border-slate-200 text-slate-600 hover:bg-slate-50 hover:text-teal-800 aria-expanded:border-teal-200 aria-expanded:bg-teal-50 aria-expanded:text-teal-800"
            >
              <MoreHorizontal size={17} aria-hidden="true" />
            </button>
          )}
        </div>
        {onOpenCnaf && (
          <button
            type="button"
            onClick={onOpenCnaf}
            className={actionClass}
            title="Cánula nasal de alto flujo"
          >
            <Wind size={15} aria-hidden="true" /> Planilla CNAF
          </button>
        )}
        {hasAdvancedTools && showAdvancedTools && (
          <div className="rounded-md bg-slate-50 p-0.5">
            {selectedDocument && onExportJson && (
              <button
                type="button"
                onClick={() => onExportJson(selectedDocument)}
                className={actionClass}
                title="Exportar JSON"
              >
                <Download size={14} className="shrink-0" aria-hidden="true" />
                Exportar JSON
              </button>
            )}
            {onImportJson && (
              <>
                <input
                  ref={importInputRef}
                  type="file"
                  accept=".json,application/json"
                  aria-label="Archivo JSON de documento clínico"
                  className="hidden"
                  onChange={event => {
                    const file = event.target.files?.[0];
                    if (file) {
                      onImportJson(file);
                    }
                    event.target.value = '';
                  }}
                />
                <button
                  type="button"
                  onClick={() => importInputRef.current?.click()}
                  disabled={!canEdit}
                  className={actionClass}
                  title="Importar JSON"
                >
                  <Upload size={14} className="shrink-0" aria-hidden="true" />
                  Importar JSON
                </button>
              </>
            )}
            {onImportWithAi && (
              <>
                <input
                  ref={aiImportInputRef}
                  type="file"
                  accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                  aria-label="Archivo PDF o DOCX para importar con IA"
                  className="hidden"
                  onChange={event => {
                    const file = event.target.files?.[0];
                    if (file && !isImportingWithAi) {
                      onImportWithAi(file);
                    }
                    event.target.value = '';
                  }}
                />
                <button
                  type="button"
                  onClick={() => aiImportInputRef.current?.click()}
                  disabled={!canEdit || isImportingWithAi}
                  className={actionClass}
                  title="Importar informe de traslado con IA"
                >
                  <Sparkles size={14} aria-hidden="true" />
                  {isImportingWithAi ? 'Importando con IA' : 'Importar con IA'}
                </button>
              </>
            )}
          </div>
        )}
      </div>

      <div className="space-y-1.5 py-2.5">
        <h3 className="text-[11px] font-semibold text-slate-600">Episodio actual</h3>
        {readStatus === 'loading' && (
          <p role="status" className="text-[11px] text-slate-500">
            Cargando documentos del episodio…
          </p>
        )}
        {readStatus === 'error' && (
          <div role="status" className="text-amber-800">
            No se pudieron actualizar los documentos del episodio.{' '}
            <button type="button" onClick={retryDocuments} className="underline">
              Reintentar
            </button>
          </div>
        )}
        {documents.length === 0 && readStatus === 'ready' && (
          <p className="text-[11px] text-slate-500">
            No hay documentos clínicos para este episodio.
          </p>
        )}
        {documents.map(document => {
          const selected = selectedDocumentId === document.id;
          const typeLabel = getClinicalDocumentTypeLabel(document.documentType);
          return (
            <div
              key={document.id}
              className={clsx(
                'rounded-md border-l-2 py-1.5 pl-2 pr-1',
                selected ? 'border-teal-600 bg-teal-50' : 'border-transparent hover:bg-slate-50'
              )}
            >
              <div className="flex items-start gap-1">
                <button
                  type="button"
                  onClick={() => onSelectDocument(document.id)}
                  aria-pressed={selected}
                  className={clsx(
                    'min-h-6 min-w-0 flex-1 rounded text-left font-semibold leading-snug [overflow-wrap:anywhere]',
                    selected ? 'text-teal-900' : 'text-slate-800'
                  )}
                >
                  {document.title}
                  {!document.title.toLowerCase().includes(typeLabel.toLowerCase()) && (
                    <span className="block text-[11px] font-normal text-slate-500">
                      {typeLabel}
                    </span>
                  )}
                </button>
                {canEdit && (
                  <button
                    type="button"
                    className={iconClass}
                    onClick={() => onDuplicateDocument(document)}
                    disabled={duplicatingDocumentId !== null}
                    aria-label="Duplicar documento"
                    title={
                      duplicatingDocumentId === document.id
                        ? 'Duplicando documento…'
                        : 'Duplicar documento'
                    }
                  >
                    <Copy size={13} aria-hidden="true" />
                  </button>
                )}
                {(canDelete || canDeleteDocument?.(document)) && (
                  <button
                    type="button"
                    className={clsx(iconClass, 'hover:text-red-700')}
                    onClick={() => onDeleteDocument(document)}
                    aria-label="Eliminar documento"
                    title="Eliminar documento"
                  >
                    <Trash2 size={13} aria-hidden="true" />
                  </button>
                )}
              </div>
              <div className="mt-0.5 flex items-center justify-between gap-1 text-[10px] leading-snug text-slate-600">
                <p className="min-w-0 [overflow-wrap:anywhere]">
                  {formatClinicalDocumentAuthorName(document.audit.updatedBy.displayName)} ·{' '}
                  <span className="whitespace-nowrap tabular-nums">
                    {formatClinicalDocumentDateTime(document.audit.updatedAt)}
                  </span>
                </p>
                {!!document.versionHistory?.length && (
                  <ClinicalDocumentVersionBadge
                    currentVersion={document.currentVersion}
                    versionHistory={withCurrentClinicalDocumentVersionSnapshotFallback(document)}
                    canRestoreSection={editable && selected}
                    onRestoreSection={onRestoreVersionSection}
                  />
                )}
              </div>
            </div>
          );
        })}
      </div>

      {(hasInsertActions || hasDocumentActions) && (
        <div className="py-1.5">
          {hasInsertActions && (
            <>
              <button
                type="button"
                onClick={() => setShowInsertTray(current => !current)}
                aria-expanded={showInsertTray}
                className={actionClass}
              >
                <ListPlus size={15} aria-hidden="true" />
                Insertar contenido
                <ChevronDown
                  size={13}
                  aria-hidden="true"
                  className={clsx('ml-auto', showInsertTray && 'rotate-180')}
                />
              </button>
              {showInsertTray && (
                <div className="ml-3.5 border-l border-slate-200 pl-1.5">
                  {onOpenLabDialog && (
                    <button
                      type="button"
                      onClick={() => {
                        setShowInsertTray(false);
                        onOpenLabDialog();
                      }}
                      className={actionClass}
                    >
                      <FlaskConical size={14} aria-hidden="true" />
                      Laboratorio
                    </button>
                  )}
                  {onOpenMMRADDialog && (
                    <button
                      type="button"
                      onClick={() => {
                        setShowInsertTray(false);
                        onOpenMMRADDialog();
                      }}
                      className={actionClass}
                    >
                      <Image size={14} aria-hidden="true" />
                      Imagenología MMRAD
                    </button>
                  )}
                </div>
              )}
            </>
          )}
          {hasDocumentActions && onAddClinicalUpdate && (
            <button type="button" onClick={onAddClinicalUpdate} className={actionClass}>
              <PenLine size={14} aria-hidden="true" />
              Agregar actualización
            </button>
          )}
          {hasDocumentActions && onToggleAnnex && (
            <button type="button" onClick={onToggleAnnex} className={actionClass}>
              <FileText size={14} aria-hidden="true" />
              {hasAnnex ? 'Ver anexo' : 'Agregar anexo'}
              {hasAnnex && <ArrowDownToLine size={13} className="ml-auto" aria-hidden="true" />}
            </button>
          )}
        </div>
      )}
    </aside>
  );
};
