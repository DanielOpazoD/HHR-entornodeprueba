import React, { useMemo, useState } from 'react';
import { useClinicalFormPatients, useClinicalFormSession } from './forms/useClinicalFormSession';
import type { PdfSignaturePositionTarget } from '@/features/clinical-library/components/tools/forms/PdfSignaturePositionerModal';
import {
  normalizedBoxToPdfBottomLeftRect,
  type NormalizedSignaturePlacement,
} from '@/utils/signaturePlacementUtils';
import { medifValuesFromClinicalPatient } from '../../domain/forms/clinicalFormMedif';
import { downloadMedifPdf, printMedifPdf } from '../../services/medifDownload';
import {
  MEDIF_SIGNATURE_RECT,
  MEDIF_STAMP_RECT,
  MEDIF_TEMPLATE_URL,
} from '../../services/medifPdf';
import { useDocumentSignatureSelection } from '@/hooks/useDocumentSignatureSelection';
import { ClinicalFormSignatureField } from './forms/SicSignatureField';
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
  const { signatureUid, sessionKey } = useClinicalFormSession();
  return <MedifSessionView key={sessionKey} {...props} uid={signatureUid} />;
};

const MedifSessionView: React.FC<ToolComponentProps & { uid: string | null }> = ({
  uid,
  documentTitle,
  onBack,
  onClose,
  onMinimize,
  onDirtyChange,
}) => {
  const options = useClinicalFormPatients();
  const patients = useMemo(
    () =>
      options.map(patient => ({
        key: patient.key,
        label: patient.label,
        values: medifValuesFromClinicalPatient(patient),
        sourceLabel: `${patient.values.cama_nombre}${patient.context.location === 'clinicalCrib' ? ' · Cuna clínica' : ''} · Censo ${patient.context.recordDate}`,
      })),
    [options]
  );
  const signature = useDocumentSignatureSelection(uid);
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
      documentTitle={documentTitle}
      patients={patients}
      onBack={onBack}
      onClose={onClose}
      onMinimize={onMinimize}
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
