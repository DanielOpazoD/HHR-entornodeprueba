import React, { useContext, useMemo, useState } from 'react';
import { AuthContext } from '@/context/AuthContext';
import { BOOTSTRAP_PLACEHOLDER_UID } from '@/constants/security';
import { useDailyRecordBeds, useDailyRecordMeta } from '@/context/DailyRecordContext';
import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import type { PdfSignaturePositionTarget } from '@/components/shared/PdfSignaturePositionerModal';
import { topLeftRectToBottomLeft } from '@/services/pdf/pdfSignatureOverlay';
import {
  normalizedBoxToPdfBottomLeftRect,
  type NormalizedSignaturePlacement,
} from '@/utils/signaturePlacementUtils';
import { getClinicalForm } from '../../domain/forms/clinicalFormCatalog';
import { buildClinicalFormPatientOptions } from '../../domain/forms/clinicalFormPatient';
import { SIC_FORM_ID } from '../../domain/forms/sicFormData';
import type {
  ClinicalFormDefinition,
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

const buildPositionTarget = (
  definition: ClinicalFormDefinition
): PdfSignaturePositionTarget | undefined => {
  const area = definition.signatureArea;
  if (!area) return undefined;
  const page = definition.pages[area.page];
  if (!page) return undefined;
  return {
    templateUrl: definition.templateUrl,
    pageIndex: area.page,
    pageWidth: page.width,
    pageHeight: page.height,
    defaultRect: topLeftRectToBottomLeft(page.height, area.rect),
    defaultStampRect: area.stampRect
      ? topLeftRectToBottomLeft(page.height, area.stampRect)
      : undefined,
    documentTitle: definition.title,
  };
};

const resolvePlacementRectOverrides = (
  target: PdfSignaturePositionTarget | undefined,
  placement: NormalizedSignaturePlacement | null | undefined
) => {
  if (!target || !placement) return undefined;
  const signatureRect = placement.signature
    ? normalizedBoxToPdfBottomLeftRect(placement.signature, target.pageWidth, target.pageHeight)
    : undefined;
  const stampRect = placement.stamp
    ? normalizedBoxToPdfBottomLeftRect(placement.stamp, target.pageWidth, target.pageHeight)
    : undefined;
  if (!signatureRect && !stampRect) return undefined;
  return { signatureRect, stampRect };
};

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
  const positionTarget = useMemo(() => buildPositionTarget(definition), [definition]);
  const supportsSignature = Boolean(positionTarget);
  const signature = useSicSignature(supportsSignature ? uid : null);
  const [placement, setPlacement] = useState<NormalizedSignaturePlacement | null>(null);

  return (
    <ClinicalFormEditor
      formId={formId}
      onFormChange={onFormChange}
      patients={NO_PATIENTS}
      onBack={onBack}
      onClose={onClose}
      onDirtyChange={onDirtyChange}
      exportContext={supportsSignature ? JSON.stringify([signature.contextKey, placement]) : ''}
      exportDirty={supportsSignature && signature.hasLocalOverride}
      exportBlocked={supportsSignature && (signature.busy || signature.failed)}
      exportFields={
        supportsSignature ? (
          <ClinicalFormSignatureField
            signature={signature}
            positionTarget={positionTarget}
            placement={placement}
            onPlacementChange={setPlacement}
          />
        ) : undefined
      }
      onGeneratePdf={async (form, values, hidden) => {
        const assets = supportsSignature
          ? await signature.resolvePdfAssets(
              resolvePlacementRectOverrides(positionTarget, placement)
            )
          : undefined;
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
  const positionTarget = useMemo(() => buildPositionTarget(definition), [definition]);
  const supportsSignature = Boolean(positionTarget);
  const signature = useSicSignature(supportsSignature ? uid : null);
  const [placements, setPlacements] = useState<
    Partial<Record<ClinicalFormId, NormalizedSignaturePlacement>>
  >({});
  const currentPlacement = placements[formId] ?? null;

  const updateCurrentPlacement = (next: NormalizedSignaturePlacement | null) => {
    setPlacements(prev => {
      const copy = { ...prev };
      if (next) copy[formId] = next;
      else delete copy[formId];
      return copy;
    });
  };

  return (
    <ClinicalFormEditor
      formId={formId}
      onFormChange={onFormChange}
      patients={patients}
      onBack={onBack}
      onClose={onClose}
      onDirtyChange={onDirtyChange}
      exportContext={
        supportsSignature ? JSON.stringify([signature.contextKey, currentPlacement]) : ''
      }
      exportDirty={supportsSignature && signature.hasLocalOverride}
      exportBlocked={supportsSignature && (signature.busy || signature.failed)}
      exportFields={
        supportsSignature ? (
          <ClinicalFormSignatureField
            signature={signature}
            positionTarget={positionTarget}
            placement={currentPlacement}
            onPlacementChange={updateCurrentPlacement}
          />
        ) : undefined
      }
      onGeneratePdf={async (form, values, hidden) => {
        const target = buildPositionTarget(form);
        const assets = target
          ? await signature.resolvePdfAssets(
              resolvePlacementRectOverrides(target, placements[form.id])
            )
          : undefined;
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
