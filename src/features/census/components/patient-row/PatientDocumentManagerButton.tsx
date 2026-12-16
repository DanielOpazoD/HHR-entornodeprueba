import React from 'react';
import { Folder } from 'lucide-react';
import { ClinicalActionButton } from './ClinicalActionButton';

interface PatientDocumentManagerButtonProps {
  patientName: string;
  count: number | null;
  loading?: boolean;
  onOpen: () => void;
}

export const PatientDocumentManagerButton: React.FC<PatientDocumentManagerButtonProps> = ({
  patientName,
  count,
  loading = false,
  onOpen,
}) => {
  const quantity =
    count === null
      ? 'cantidad no disponible'
      : count === 0
        ? 'sin archivos'
        : String(count) + (count === 1 ? ' archivo' : ' archivos');
  const title = loading
    ? 'Cargando documentos de ' + patientName
    : 'Abrir Gestor documental de ' + patientName + '; ' + quantity;

  return (
    <ClinicalActionButton
      tone="documents"
      label={title}
      title={title}
      hint="Documentos"
      loading={loading}
      muted={count === 0}
      badge={count ?? undefined}
      onClick={onOpen}
    >
      <Folder />
    </ClinicalActionButton>
  );
};
