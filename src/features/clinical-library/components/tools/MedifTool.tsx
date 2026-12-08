import React, { useContext, useMemo, useState } from 'react';
import { AuthContext } from '@/context/AuthContext';
import { BOOTSTRAP_PLACEHOLDER_UID } from '@/constants/security';
import { useDailyRecordBeds, useDailyRecordMeta } from '@/context/DailyRecordContext';
import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import type { PdfSignaturePositionTarget } from '@/components/shared/PdfSignaturePositionerModal';
import {
  normalizedBoxToPdfBottomLeftRect,
  type NormalizedSignaturePlacement,
} from '@/utils/signaturePlacementUtils';
import { buildClinicalFormPatientOptions } from '../../domain/forms/clinicalFormPatient';
import { medifValuesFromClinicalPatient } from '../../domain/forms/clinicalFormMedif';
import { downloadMedifPdf, printMedifPdf } from '../../services/medifDownload';
import {
  MEDIF_SIGNATURE_RECT,
  MEDIF_STAMP_RECT,
  MEDIF_TEMPLATE_URL,
} from '../../services/medifPdf';
import { ClinicalFormSignatureField, useSicSignature } from './forms/SicSignatureField';
import type { ToolComponentProps } from './ToolFrame';
import { MedifEditor } from './medif/MedifEditor';

export { LibraryExitConfirmation } from '../LibraryExitConfirmation';

const MEDIF_POSITION_TARGET: PdfSignaturePositionTarget = {
  templateUrl: MEDIF_TEMPLATE_URL,
  pageIndex: 2,
  pageWidth: 612,
  pageHeight: 792,
  defaultRect: MEDIF_SIGNATURE_RECT,
  defaultStampRect: MEDIF_STAMP_RECT,
  documentTitle: 'MEDIF LATAM · Página 3',
};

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
  const [placement, setPlacement] = useState<NormalizedSignaturePlacement | null>(null);

  const resolvePdfAssets = () => {
    const rectOverrides = placement
      ? {
          signatureRect: placement.signature
            ? normalizedBoxToPdfBottomLeftRect(placement.signature, 612, 792)
            : undefined,
          stampRect: placement.stamp
            ? normalizedBoxToPdfBottomLeftRect(placement.stamp, 612, 792)
            : undefined,
        }
      : undefined;
    return signature.resolvePdfAssets(rectOverrides);
  };

  return (
    <MedifEditor
      patients={patients}
      onBack={onBack}
      onClose={onClose}
      onDirtyChange={onDirtyChange}
      exportContext={JSON.stringify([signature.contextKey, placement])}
      exportDirty={signature.hasLocalOverride}
      exportBlocked={signature.busy || signature.failed}
      exportFields={
        <ClinicalFormSignatureField
          signature={signature}
          positionTarget={MEDIF_POSITION_TARGET}
          placement={placement}
          onPlacementChange={setPlacement}
        />
      }
      onGeneratePdf={async (values, preferences, mode, signal) => {
        const assets = await resolvePdfAssets();
        return downloadMedifPdf(values, preferences, mode, signal, assets);
      }}
      onPrintPdf={async (values, preferences, signal) => {
        const assets = await resolvePdfAssets();
        return printMedifPdf(values, preferences, signal, assets);
      }}
    />
  );
};
