import React, { useMemo, useState } from 'react';
import { useClinicalFormPatients, useClinicalFormSession } from './forms/useClinicalFormSession';
import type { PdfSignaturePositionTarget } from '@/features/clinical-library/components/tools/forms/PdfSignaturePositionerModal';
import { topLeftRectToBottomLeft } from '@/services/pdf/pdfSignatureOverlay';
import {
  normalizedBoxToPdfBottomLeftRect,
  type NormalizedSignaturePlacement,
} from '@/utils/signaturePlacementUtils';
import { getClinicalForm } from '../../domain/forms/clinicalFormCatalog';
import { SIC_FORM_ID } from '../../domain/forms/sicFormData';
import type {
  ClinicalFormDefinition,
  ClinicalFormId,
  ClinicalFormPatientOption,
} from '../../domain/forms/clinicalFormTypes';
import { generateClinicalFormPdf } from '../../services/clinicalFormPdf';
import { ClinicalFormEditor } from './forms/ClinicalFormEditor';
import { useDocumentSignatureSelection } from '@/hooks/useDocumentSignatureSelection';
import { ClinicalFormSignatureField } from './forms/SicSignatureField';
import type { ToolComponentProps } from './ToolFrame';

export { LibraryExitConfirmation } from '../LibraryExitConfirmation';

type Props = Pick<ToolComponentProps, 'onBack' | 'onClose' | 'onMinimize' | 'onDirtyChange'> & {
  formId: ClinicalFormId;
  onFormChange: (id: ClinicalFormId) => void;
  hiddenEntryIds?: ReadonlyArray<string>;
  documentTitles?: ReadonlyMap<string, string>;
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
  const { signatureUid, sessionKey } = useClinicalFormSession();
  return getClinicalForm(props.formId).internalOnly ? (
    <ClinicalFormSession
      key={`${props.formId}:${sessionKey}`}
      {...props}
      uid={signatureUid}
      patients={NO_PATIENTS}
      allowDocx={false}
    />
  ) : (
    <PatientClinicalFormSession key={sessionKey} {...props} uid={signatureUid} />
  );
};

const PatientClinicalFormSession: React.FC<Props & { uid: string | null }> = props => {
  const patients = useClinicalFormPatients();
  return <ClinicalFormSession {...props} patients={patients} allowDocx />;
};

const ClinicalFormSession: React.FC<
  Props & {
    uid: string | null;
    patients: ReadonlyArray<ClinicalFormPatientOption>;
    allowDocx: boolean;
  }
> = ({
  uid,
  formId,
  onFormChange,
  hiddenEntryIds,
  documentTitles,
  onBack,
  onClose,
  onMinimize,
  onDirtyChange,
  patients,
  allowDocx,
}) => {
  const definition = getClinicalForm(formId);
  const positionTarget = useMemo(() => buildPositionTarget(definition), [definition]);
  const supportsSignature = Boolean(positionTarget);
  const signature = useDocumentSignatureSelection(supportsSignature ? uid : null);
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
      hiddenEntryIds={hiddenEntryIds}
      documentTitles={documentTitles}
      onBack={onBack}
      onClose={onClose}
      onMinimize={onMinimize}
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
        return generateClinicalFormPdf(form, values, hidden, assets);
      }}
      onGenerateDocx={
        allowDocx
          ? async (form, values, hidden, annexes) => {
              if (form.id === SIC_FORM_ID) {
                const { generateSicFormDocx } = await import('../../services/sicFormDocx');
                return generateSicFormDocx(
                  form,
                  values,
                  hidden,
                  await signature.resolvePdfAssets()
                );
              }
              const { generateClinicalFormDocx } = await import('../../services/clinicalFormDocx');
              return generateClinicalFormDocx(form, values, hidden, annexes);
            }
          : undefined
      }
    />
  );
};
