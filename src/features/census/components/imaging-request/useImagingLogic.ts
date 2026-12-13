import { usePrintGuard } from '@/hooks/usePrintGuard';
import { createCachedRuntimeLoader } from '@/services/runtime/createCachedRuntimeLoader';
import { useState } from 'react';
import type { PatientData } from '@/types/domain/patient';
import type { CustomMark } from '@/features/census/components/imaging-request/imagingRequestPdfService';
import { createScopedLogger } from '@/services/utils/loggerScope';
import type { DocumentOption, ActiveTextMark, MarkTool } from './types';
import {
  buildImagingFormPatient,
  resolveImagingCanvasIntent,
} from './imagingRequestDialogController';
import { useCurrentSignatureUid } from '@/hooks/useUserSignatureImage';
import { useDocumentSignatureSelection } from '@/hooks/useDocumentSignatureSelection';
import {
  buildDefaultNormalizedPlacement,
  normalizedBoxToPdfBottomLeftRect,
  type NormalizedSignatureBox,
  type NormalizedSignaturePlacement,
} from '@/utils/signaturePlacementUtils';
import { IMAGING_TEMPLATES } from './imagingRequestPdfCoordinates';
import { resolveClinicalErrorMessage } from '@/utils/errorPresentation';

interface UseImagingLogicProps {
  isOpen: boolean;
  patient: PatientData;
}

const imagingDialogLogger = createScopedLogger('ImagingDialog');

const loadImagingPdfService = createCachedRuntimeLoader(
  () => import('@/features/census/components/imaging-request/imagingRequestPdfService')
);

const EMPTY_MARKS: CustomMark[] = [];

export const useImagingLogic = ({ isOpen, patient }: UseImagingLogicProps) => {
  const [selectedDoc, setSelectedDoc] = useState<DocumentOption>('solicitud');
  const [requestingPhysician, setRequestingPhysician] = useState('');
  const [diagnosis, setDiagnosis] = useState<string>();
  const formPatient = buildImagingFormPatient(patient, diagnosis);
  const [marksByDoc, setMarksByDoc] = useState<Partial<Record<DocumentOption, CustomMark[]>>>({});
  const [isPrinting, setIsPrinting] = useState(false);
  const [toolMode, setToolMode] = useState<MarkTool>(null);
  const [activeText, setActiveText] = useState<ActiveTextMark | null>(null);
  const [printError, setPrintError] = useState<string | null>(null);
  const [customPlacements, setCustomPlacements] = useState<
    Partial<Record<DocumentOption, NormalizedSignaturePlacement>>
  >({});
  const signatureUid = useCurrentSignatureUid();
  const signing = useDocumentSignatureSelection(isOpen ? signatureUid : null);
  const marks = marksByDoc[selectedDoc] ?? EMPTY_MARKS;

  const setMarks: React.Dispatch<React.SetStateAction<CustomMark[]>> = updater => {
    setMarksByDoc(prev => {
      const current = prev[selectedDoc] ?? EMPTY_MARKS;
      const next = typeof updater === 'function' ? updater(current) : updater;
      return { ...prev, [selectedDoc]: next };
    });
  };

  const pageGeometry = IMAGING_TEMPLATES[selectedDoc];
  const defaultPlacement = buildDefaultNormalizedPlacement(
    pageGeometry.defaultRect,
    pageGeometry.pageWidth,
    pageGeometry.pageHeight,
    {
      stampRect: pageGeometry.stampRect,
      hasSignature: Boolean(signing.signature.url),
      hasStamp: Boolean(signing.stamp.url),
    }
  );
  const activeCustom = customPlacements[selectedDoc];
  const signatureBox = activeCustom?.signature ?? defaultPlacement.signature;
  const stampBox = activeCustom?.stamp ?? defaultPlacement.stamp;
  const hasCustomSignaturePlacement = Boolean(activeCustom?.signature || activeCustom?.stamp);

  const updateSignatureBox = (next: NormalizedSignatureBox) => {
    setCustomPlacements(prev => ({
      ...prev,
      [selectedDoc]: { ...prev[selectedDoc], signature: next },
    }));
  };

  const updateStampBox = (next: NormalizedSignatureBox) => {
    setCustomPlacements(prev => ({
      ...prev,
      [selectedDoc]: { ...prev[selectedDoc], stamp: next },
    }));
  };

  const resetSignaturePlacement = () => {
    setCustomPlacements(prev => {
      const next = { ...prev };
      delete next[selectedDoc];
      return next;
    });
  };

  const startPrint = usePrintGuard(selectedDoc);
  const handlePrint = async () => {
    const isCurrent = startPrint();
    setIsPrinting(true);
    setPrintError(null);
    try {
      const rectOverrides = hasCustomSignaturePlacement
        ? {
            signatureRect: signing.signature.url
              ? normalizedBoxToPdfBottomLeftRect(
                  signatureBox,
                  pageGeometry.pageWidth,
                  pageGeometry.pageHeight
                )
              : undefined,
            stampRect: signing.stamp.url
              ? normalizedBoxToPdfBottomLeftRect(
                  stampBox,
                  pageGeometry.pageWidth,
                  pageGeometry.pageHeight
                )
              : undefined,
          }
        : undefined;
      const [imagingPdfService, signatureAssets] = await Promise.all([
        loadImagingPdfService(),
        signing.resolvePdfAssets(rectOverrides),
      ]);
      if (!isCurrent()) return;
      await imagingPdfService.printImagingDocument(
        selectedDoc,
        formPatient,
        requestingPhysician,
        marks,
        signatureAssets,
        isCurrent
      );
    } catch (err) {
      if (!isCurrent()) return;
      imagingDialogLogger.error('Error printing imaging document', err);
      setPrintError(
        resolveClinicalErrorMessage(err, 'No se pudo preparar el documento para imprimir.')
      );
    } finally {
      setIsPrinting(false);
    }
  };

  const handleCanvasClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * 100;
    const y = ((e.clientY - rect.top) / rect.height) * 100;
    const canvasIntent = resolveImagingCanvasIntent(selectedDoc, toolMode, {
      x,
      y,
    });

    const mark = canvasIntent.nextMark;
    if (mark) setMarks(current => [...current, mark]);
    setActiveText(canvasIntent.nextActiveText);
  };

  const handleUndoMark = () => setMarks(current => current.slice(0, -1));

  return {
    selectedDoc,
    setSelectedDoc: (doc: DocumentOption) => {
      if (doc === selectedDoc) return;
      setToolMode(null);
      setActiveText(null);
      setSelectedDoc(doc);
    },
    requestingPhysician,
    setRequestingPhysician,
    formPatient,
    setDiagnosis,
    marks,
    setMarks,
    isPrinting,
    toolMode,
    setToolMode,
    activeText,
    setActiveText,
    handlePrint,
    handleCanvasClick: toolMode ? handleCanvasClick : undefined,
    handleUndoMark,
    signatureUid,
    signing,
    printError,
    signatureBox,
    stampBox,
    updateSignatureBox,
    updateStampBox,
    hasCustomSignaturePlacement,
    resetSignaturePlacement,
  };
};
