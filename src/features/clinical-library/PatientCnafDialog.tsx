import React from 'react';
import { Wind } from 'lucide-react';
import { BaseModal } from '@/components/shared/BaseModal';
import { useBaseModalLifecycle } from '@/hooks/useBaseModalLifecycle';
import type { PatientData } from '@/types/domain/patient';
import { isClinicalFormRut } from './domain/forms/clinicalFormIdentity';
import { formAgeAt } from './domain/forms/clinicalFormDates';
import { isLibraryEntryVisible } from './domain/libraryVisibility';
import { useLibraryDocuments } from './hooks/useLibraryDocuments';
import { useLibraryVisibility } from './hooks/useLibraryVisibility';
import { CnafExitConfirmation, CnafSheet } from './components/tools/CnafSheetTool';
import { CNAF_TITLE } from './controllers/cnafSheetPrint';

interface PatientCnafDialogProps {
  patient: Partial<
    Pick<
      PatientData,
      | 'patientName'
      | 'rut'
      | 'age'
      | 'birthDate'
      | 'identityStatus'
      | 'documentType'
      | 'pathology'
      | 'cie10Description'
    >
  >;
  date: string;
  onClose: () => void;
}

export const PatientCnafDialog: React.FC<PatientCnafDialogProps> = ({ patient, date, onClose }) => {
  const visibility = useLibraryVisibility({ enabled: true });
  const catalog = useLibraryDocuments(visibility, true);
  const notice = visibility.notice ?? catalog.error;
  const available =
    isLibraryEntryVisible('registro-cnaf', visibility.snapshot) &&
    !catalog.removedIds.includes('registro-cnaf');
  const [dirty, setDirty] = React.useState(false);
  const [pendingExit, setPendingExit] = React.useState(false);
  const cancelExit = () => setPendingExit(false);
  const { modalRef } = useBaseModalLifecycle<HTMLElement>({
    isOpen: pendingExit,
    onClose: cancelExit,
    closeOnEscape: false, // Escape is handled by the enclosing BaseModal.
  });
  const rut = patient.rut?.trim() ?? '';
  const verified =
    patient.identityStatus !== 'provisional' &&
    patient.documentType === 'RUT' &&
    isClinicalFormRut(rut);
  return (
    <BaseModal
      isOpen
      onClose={() => (dirty ? setPendingExit(!pendingExit) : onClose())}
      title={catalog.titles.get('registro-cnaf') ?? CNAF_TITLE + ' (CNAF)'}
      icon={<Wind size={16} />}
      size="5xl"
    >
      {notice && (
        <p role="status" className="text-xs text-amber-800">
          {notice}
        </p>
      )}
      {available || dirty ? (
        <>
          {!available && (
            <p role="alert">La planilla fue retirada. Puedes terminar la edición actual.</p>
          )}
          {pendingExit && (
            <CnafExitConfirmation dialogRef={modalRef} onCancel={cancelExit} onConfirm={onClose} />
          )}
          <div hidden={pendingExit} inert={pendingExit}>
            <CnafSheet
              onDirtyChange={setDirty}
              patient={{
                name: patient.patientName?.trim() ?? '',
                rut: verified ? rut : '',
                age: patient.age?.trim() || formAgeAt(patient.birthDate ?? '', date),
                diagnosis: patient.pathology?.trim() || patient.cie10Description?.trim() || '',
              }}
            />
          </div>
        </>
      ) : (
        <p role="alert">La planilla CNAF no está disponible por configuración del hospital.</p>
      )}
    </BaseModal>
  );
};
