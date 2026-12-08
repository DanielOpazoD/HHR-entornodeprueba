import React, { useContext, useMemo } from 'react';
import { AuthContext } from '@/context/AuthContext';
import { BOOTSTRAP_PLACEHOLDER_UID } from '@/constants/security';
import { useDailyRecordBeds, useDailyRecordMeta } from '@/context/DailyRecordContext';
import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import { getClinicalForm } from '../../domain/forms/clinicalFormCatalog';
import { buildClinicalFormPatientOptions } from '../../domain/forms/clinicalFormPatient';
import { SIC_FORM_ID } from '../../domain/forms/sicFormData';
import type {
  ClinicalFormId,
  ClinicalFormPatientOption,
} from '../../domain/forms/clinicalFormTypes';
import { generateClinicalFormPdf } from '../../services/clinicalFormPdf';
import { ClinicalFormEditor } from './forms/ClinicalFormEditor';
import { ClinicalFormSignatureField, useSicSignature } from './forms/SicSignatureField';
import type { ToolComponentProps } from './ToolFrame';

export { LibraryExitConfirmation } from '../LibraryExitConfirmation';

type Props = Pick<ToolComponentProps, 'onBack' | 'onClose' | 'onDirtyChange'> & {
  formId: ClinicalFormId;
  onFormChange: (id: ClinicalFormId) => void;
};

const NO_PATIENTS: ReadonlyArray<ClinicalFormPatientOption> = [];

export const ClinicalFormTool: React.FC<Props> = props => {
  const user = useContext(AuthContext)?.currentUser;
  const epoch = useSessionEpoch();
  const uid = user?.uid && user.uid !== BOOTSTRAP_PLACEHOLDER_UID ? user.uid : null;
  const sessionKey = `${uid}:${epoch}`;
  return getClinicalForm(props.formId).internalOnly ? (
    <InternalForm key={`${props.formId}:${sessionKey}`} {...props} uid={uid} />
  ) : (
    <PatientForm key={sessionKey} {...props} uid={uid} />
  );
};

const InternalForm: React.FC<Props & { uid: string | null }> = ({
  uid,
  formId,
  onFormChange,
  onBack,
  onClose,
  onDirtyChange,
}) => {
  const definition = getClinicalForm(formId);
  const supportsSignature = Boolean(definition.signatureArea);
  const signature = useSicSignature(supportsSignature ? uid : null);

  return (
    <ClinicalFormEditor
      formId={formId}
      onFormChange={onFormChange}
      patients={NO_PATIENTS}
      onBack={onBack}
      onClose={onClose}
      onDirtyChange={onDirtyChange}
      exportContext={supportsSignature ? signature.contextKey : ''}
      exportDirty={supportsSignature && signature.hasLocalOverride}
      exportBlocked={supportsSignature && (signature.busy || signature.failed)}
      exportFields={
        supportsSignature ? <ClinicalFormSignatureField signature={signature} /> : undefined
      }
      onGeneratePdf={async (form, values, hidden) => {
        const assets = supportsSignature ? await signature.resolvePdfAssets() : undefined;
        return generateClinicalFormPdf(form, values, hidden, assets);
      }}
    />
  );
};

const PatientForm: React.FC<Props & { uid: string | null }> = ({
  uid,
  formId,
  onFormChange,
  onBack,
  onClose,
  onDirtyChange,
}) => {
  const beds = useDailyRecordBeds();
  const { date, activeExtraBeds } = useDailyRecordMeta();
  const patients = useMemo(
    () => (date && beds ? buildClinicalFormPatientOptions({ date, beds, activeExtraBeds }) : []),
    [activeExtraBeds, beds, date]
  );
  const definition = getClinicalForm(formId);
  const supportsSignature = Boolean(definition.signatureArea);
  const signature = useSicSignature(supportsSignature ? uid : null);

  return (
    <ClinicalFormEditor
      formId={formId}
      onFormChange={onFormChange}
      patients={patients}
      onBack={onBack}
      onClose={onClose}
      onDirtyChange={onDirtyChange}
      exportContext={supportsSignature ? signature.contextKey : ''}
      exportDirty={supportsSignature && signature.hasLocalOverride}
      exportBlocked={supportsSignature && (signature.busy || signature.failed)}
      exportFields={
        supportsSignature ? <ClinicalFormSignatureField signature={signature} /> : undefined
      }
      onGeneratePdf={async (form, values, hidden) => {
        const assets = form.signatureArea ? await signature.resolvePdfAssets() : undefined;
        if (form.id === SIC_FORM_ID) {
          const { generateSicFormPdf } = await import('../../services/sicFormPdf');
          return generateSicFormPdf(form, values, hidden, assets);
        }
        return generateClinicalFormPdf(form, values, hidden, assets);
      }}
      onGenerateDocx={async (form, values, hidden, annexes) => {
        if (form.id === SIC_FORM_ID) {
          const { generateSicFormDocx } = await import('../../services/sicFormDocx');
          return generateSicFormDocx(form, values, hidden, await signature.resolvePdfAssets());
        }
        const { generateClinicalFormDocx } = await import('../../services/clinicalFormDocx');
        return generateClinicalFormDocx(form, values, hidden, annexes);
      }}
    />
  );
};
