import React, { useState } from 'react';
import { FileText, Loader2 } from 'lucide-react';
import { useNotification } from '@/context/UIContext';
import { BaseModal, ModalFooter } from '@/components/shared/BaseModal';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import {
  requestPatientDocumentOpen,
  type RayenPatientDocument,
} from '@/features/rayen-import/clinical-panel';
import { formatTimestamp } from '@/utils/dateDisplayUtils';

interface PatientDocumentManagerDialogProps {
  patientName: string;
  clinicalEpisodeId: string;
  documents: RayenPatientDocument[] | null;
  error?: string;
  onClose: () => void;
}

const formatDate = (value: string): string =>
  value ? (formatTimestamp(value, { dateStyle: 'short' }) ?? value) : 'No informada';

export const PatientDocumentManagerDialog: React.FC<PatientDocumentManagerDialogProps> = ({
  patientName,
  clinicalEpisodeId,
  documents,
  error,
  onClose,
}) => {
  const [openingId, setOpeningId] = useState<string | null>(null);
  const { error: notifyError } = useNotification();

  const openDocument = async (document: RayenPatientDocument): Promise<void> => {
    if (openingId) return;
    setOpeningId(document.id);
    try {
      const result = await requestPatientDocumentOpen(clinicalEpisodeId, document.id);
      if (!result.ok || !result.opened) {
        notifyError(
          'No se pudo abrir el archivo',
          result.error || 'La extensión no confirmó la apertura.'
        );
      }
    } catch (openError) {
      notifyError(
        'No se pudo abrir el archivo',
        openError instanceof Error ? openError.message : String(openError)
      );
    } finally {
      setOpeningId(null);
    }
  };

  return (
    <BaseModal
      isOpen
      onClose={onClose}
      title={`Documentos de ${patientName}`}
      icon={<FileText size={18} />}
      headerIconColor="text-teal-700"
      size="5xl"
      backdropZIndex={1200}
      bodyClassName="flex max-h-[82vh] flex-col p-0"
    >
      <div className="border-b border-slate-100 bg-slate-50/70 px-5 py-2 text-xs text-slate-500">
        Consulta de solo lectura
      </div>

      <div className="min-h-40 flex-1 overflow-auto p-4 sm:p-5">
        {documents === null && !error && (
          <div className="flex min-h-36 items-center justify-center gap-2 text-sm text-slate-500">
            <Loader2 size={17} className="animate-spin" aria-hidden="true" />
            Cargando documentos desde Eloísa…
          </div>
        )}
        {error && (
          <div
            role="alert"
            className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900"
          >
            {error}
          </div>
        )}
        {documents && documents.length === 0 && (
          <div className="flex min-h-36 items-center justify-center text-sm text-slate-500">
            No hay documentos visibles para este paciente.
          </div>
        )}
        {documents && documents.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] border-separate border-spacing-0 text-left text-sm">
              <thead>
                <tr className="bg-slate-100 text-slate-700">
                  {[
                    'Clasificación',
                    'Archivo',
                    'Nombre',
                    'Adjuntado por',
                    'Establecimiento',
                    'Fecha',
                  ].map(label => (
                    <th
                      key={label}
                      scope="col"
                      className="px-3 py-2.5 text-xs font-semibold first:rounded-l-lg last:rounded-r-lg"
                    >
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {documents.map(document => (
                  <tr key={document.id} className="border-b border-slate-100 text-slate-700">
                    <td className="border-b border-slate-100 px-3 py-3">
                      {document.classification}
                    </td>
                    <td className="border-b border-slate-100 px-3 py-3">
                      <button
                        type="button"
                        onClick={() => void openDocument(document)}
                        disabled={openingId !== null}
                        className="inline-flex max-w-48 items-center gap-1.5 text-left font-medium text-blue-700 underline decoration-blue-300 underline-offset-2 hover:text-blue-900 disabled:cursor-progress disabled:opacity-60"
                      >
                        {openingId === document.id && (
                          <Loader2 size={14} className="shrink-0 animate-spin" aria-hidden="true" />
                        )}
                        <span className="break-words">{document.fileName}</span>
                      </button>
                    </td>
                    <td className="border-b border-slate-100 px-3 py-3">{document.name}</td>
                    <td className="border-b border-slate-100 px-3 py-3">{document.attachedBy}</td>
                    <td className="border-b border-slate-100 px-3 py-3">{document.facility}</td>
                    <td className="whitespace-nowrap border-b border-slate-100 px-3 py-3">
                      {formatDate(document.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ModalFooter className="px-5 py-3">
        <button type="button" onClick={onClose} className={buttonClassName('secondary')}>
          Cerrar
        </button>
      </ModalFooter>
    </BaseModal>
  );
};
