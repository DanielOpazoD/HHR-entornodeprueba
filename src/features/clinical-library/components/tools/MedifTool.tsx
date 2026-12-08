import React, { useContext, useMemo } from 'react';
import { AuthContext } from '@/context/AuthContext';
import { BOOTSTRAP_PLACEHOLDER_UID } from '@/constants/security';
import { useDailyRecordBeds, useDailyRecordMeta } from '@/context/DailyRecordContext';
import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import { buildClinicalFormPatientOptions } from '../../domain/forms/clinicalFormPatient';
import { medifValuesFromClinicalPatient } from '../../domain/forms/clinicalFormMedif';
import { downloadMedifPdf } from '../../services/medifDownload';
import { ClinicalFormSignatureField, useSicSignature } from './forms/SicSignatureField';
import type { ToolComponentProps } from './ToolFrame';
import { MedifEditor } from './medif/MedifEditor';

export { LibraryExitConfirmation } from '../LibraryExitConfirmation';

/** Read-only snapshot of the authorized census. MEDIF never writes back to beds. */
export const MedifTool: React.FC<ToolComponentProps> = props => {
  const user = useContext(AuthContext)?.currentUser;
  const epoch = useSessionEpoch();
  const uid = user?.uid && user.uid !== BOOTSTRAP_PLACEHOLDER_UID ? user.uid : null;
  const sessionKey = `${uid}:${epoch}`;
  return <MedifSessionView key={sessionKey} {...props} uid={uid} />;
};

const MedifSessionView: React.FC<ToolComponentProps & { uid: string | null }> = ({
  uid,
  onBack,
  onClose,
  onDirtyChange,
}) => {
  const beds = useDailyRecordBeds();
  const { date, activeExtraBeds } = useDailyRecordMeta();
  const patients = useMemo(
    () =>
      date && beds
        ? buildClinicalFormPatientOptions({ date, beds, activeExtraBeds }).map(patient => ({
            key: patient.key,
            label: patient.label,
            values: medifValuesFromClinicalPatient(patient),
            sourceLabel: `${patient.values.cama_nombre}${patient.context.location === 'clinicalCrib' ? ' · Cuna clínica' : ''} · Censo ${patient.context.recordDate}`,
          }))
        : [],
    [activeExtraBeds, beds, date]
  );
  const signature = useSicSignature(uid);

  return (
    <MedifEditor
      patients={patients}
      onBack={onBack}
      onClose={onClose}
      onDirtyChange={onDirtyChange}
      exportContext={signature.contextKey}
      exportDirty={signature.hasLocalOverride}
      exportBlocked={signature.busy || signature.failed}
      exportFields={<ClinicalFormSignatureField signature={signature} />}
      onGeneratePdf={async (values, preferences, mode, signal) => {
        const assets = await signature.resolvePdfAssets();
        return downloadMedifPdf(values, preferences, mode, signal, assets);
      }}
    />
  );
};
