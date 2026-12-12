import React, { useState } from 'react';
import { FileText, Printer, Trash2 } from 'lucide-react';
import { ClinicalDocumentRichTextEditor } from '@/features/clinical-documents/components/ClinicalDocumentRichTextEditor';
import type { ClinicalDocumentRichTextEditorActivationApi } from '@/features/clinical-documents/hooks/clinicalDocumentRichTextEditorTypes';
import { formatDateForDisplay } from '@/utils/dateDisplayUtils';

interface ClinicalDocumentAnnexPageProps {
  content: string;
  canEdit: boolean;
  isLocked: boolean;
  patientName: string;
  currentDateLabel?: string;
  includedInGlobalPrint: boolean;
  isEditorActive?: boolean;
  onChange: (content: string) => void;
  onToggleIncludedInGlobalPrint: (included: boolean) => void;
  onPrintAnnex: () => void;
  onClear: () => void;
  onEditorActivate?: (
    sectionId: string,
    editor: ClinicalDocumentRichTextEditorActivationApi
  ) => void;
  onEditorDeactivate?: (sectionId: string) => void;
  onUploadPastedImage?: (file: File) => Promise<{
    attachmentId: string;
    imageUrl: string;
    storagePath: string;
  } | null>;
  onImagePasteRejected?: (message: string) => void;
}

export const ClinicalDocumentAnnexPage: React.FC<ClinicalDocumentAnnexPageProps> = ({
  content,
  canEdit,
  isLocked,
  patientName,
  currentDateLabel,
  includedInGlobalPrint,
  isEditorActive = false,
  onChange,
  onToggleIncludedInGlobalPrint,
  onPrintAnnex,
  onClear,
  onEditorActivate,
  onEditorDeactivate,
  onUploadPastedImage,
  onImagePasteRejected,
}) => {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const editable = canEdit && !isLocked;
  const resolvedCurrentDateLabel =
    currentDateLabel?.trim() ||
    formatDateForDisplay(new Date()).replace(/^\w/, char => char.toUpperCase());

  return (
    <div
      className={`clinical-document-annex-page${isEditorActive ? ' is-editor-active' : ''}`}
      data-clinical-section-id="annexes"
    >
      <div className="clinical-document-annex-header print:!block">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <FileText size={15} className="text-teal-700 print:hidden" aria-hidden="true" />
            <h2 className="clinical-document-annex-title">Anexo del documento</h2>
          </div>
          <div className="clinical-document-annex-meta">
            <span className="clinical-document-annex-meta-item">
              Paciente: <strong>{patientName || 'Paciente'}</strong>
            </span>
            <span className="clinical-document-annex-meta-item">
              Fecha: <strong>{resolvedCurrentDateLabel}</strong>
            </span>
          </div>
        </div>

        <div className="clinical-document-annex-actions flex flex-wrap items-center gap-2 text-[11px] print:hidden">
          {editable && confirmDelete ? (
            <div
              role="group"
              aria-label="Confirmar eliminación del anexo"
              className="flex flex-wrap items-center gap-2 rounded-md bg-red-50 px-2 py-1 text-red-800"
            >
              <span>¿Eliminar este anexo y su contenido?</span>
              <button
                type="button"
                className="rounded border border-slate-200 bg-white px-2 py-1 font-medium text-slate-700 hover:bg-slate-50"
                onClick={() => setConfirmDelete(false)}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="rounded bg-red-700 px-2 py-1 font-semibold text-white hover:bg-red-800"
                onClick={() => {
                  setConfirmDelete(false);
                  onClear();
                }}
              >
                Sí, eliminar
              </button>
            </div>
          ) : (
            <>
              <label className="inline-flex items-center gap-1.5 text-slate-600">
                <input
                  type="checkbox"
                  checked={includedInGlobalPrint}
                  onChange={event => onToggleIncludedInGlobalPrint(event.target.checked)}
                  className="size-3.5 accent-teal-700"
                  disabled={!editable}
                />
                Incluir al imprimir
              </label>
              <button
                type="button"
                onClick={onPrintAnnex}
                aria-label="Imprimir solo anexo"
                title="Imprimir solo anexo"
                className="inline-flex size-7 items-center justify-center rounded-md border border-slate-200 text-slate-600 hover:bg-slate-50"
              >
                <Printer size={14} aria-hidden="true" />
              </button>
              {editable && (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="inline-flex h-7 items-center gap-1 rounded-md px-1.5 font-medium text-red-700 hover:bg-red-50"
                >
                  <Trash2 size={13} aria-hidden="true" />
                  Eliminar anexo
                </button>
              )}
            </>
          )}
        </div>
      </div>

      <div className="clinical-document-annex-editor-shell">
        <ClinicalDocumentRichTextEditor
          sectionId="annexes"
          sectionTitle="Anexo del documento"
          value={content}
          disabled={!editable}
          onChange={onChange}
          onActivate={onEditorActivate}
          onDeactivate={onEditorDeactivate}
          onUploadPastedImage={onUploadPastedImage}
          onImagePasteRejected={onImagePasteRejected}
        />
      </div>
    </div>
  );
};
