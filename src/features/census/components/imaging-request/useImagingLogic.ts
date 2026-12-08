import { createCachedRuntimeLoader } from '@/services/runtime/createCachedRuntimeLoader';
import { useState, useEffect } from 'react';
import type { PatientData } from '@/types/domain/patient';
import type { CustomMark } from '@/features/census/components/imaging-request/imagingRequestPdfService';
import { createScopedLogger } from '@/services/utils/loggerScope';
import { DocumentOption, ActiveTextMark } from './types';
import {
  buildImagingClosedState,
  resolveImagingCanvasIntent,
  runImagingPrintAction,
} from './imagingRequestDialogController';
import { useChangedOnRender } from '@/hooks/useChangedOnRender';
import { useCurrentSignatureUid } from '@/hooks/useUserSignatureImage';
import { useDocumentSignatureSelection } from '@/hooks/useDocumentSignatureSelection';
import {
  buildDefaultNormalizedPlacement,
  normalizedBoxToPdfBottomLeftRect,
  type NormalizedSignatureBox,
  type NormalizedSignaturePlacement,
} from '@/utils/signaturePlacementUtils';
import { getImagingDocumentPageGeometry } from './imagingViewerController';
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
  const [debouncedPhysician, setDebouncedPhysician] = useState('');
  const [marksByDoc, setMarksByDoc] = useState<Partial<Record<DocumentOption, CustomMark[]>>>({});
  const [isPrinting, setIsPrinting] = useState(false);
  const [toolMode, setToolMode] = useState<'cross' | 'text'>('cross');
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

  const pageGeometry = getImagingDocumentPageGeometry(selectedDoc);
  const defaultPlacement = buildDefaultNormalizedPlacement(
    pageGeometry.defaultRect,
    pageGeometry.pageWidth,
    pageGeometry.pageHeight,
    {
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

  // Debounce the physician name input
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedPhysician(requestingPhysician);
    }, 300);
    return () => clearTimeout(timer);
  }, [requestingPhysician]);

  // Cleanup when closing
  if (useChangedOnRender([isOpen]) && !isOpen) {
    const closedState = buildImagingClosedState();
    setMarksByDoc({});
    setIsPrinting(closedState.isPrinting);
    setToolMode(closedState.toolMode);
    setActiveText(closedState.activeText);
    setPrintError(null);
    setCustomPlacements({});
  }

  const handlePrint = async () => {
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
      await runImagingPrintAction(
        imagingPdfService,
        selectedDoc,
        patient,
        debouncedPhysician,
        marks,
        signatureAssets
      );
    } catch (err) {
      imagingDialogLogger.error('Error printing imaging document', err);
      setPrintError(
        resolveClinicalErrorMessage(err, 'No se pudo preparar el documento para imprimir.')
      );
    } finally {
      // Re-enable button quickly
      setIsPrinting(false);
    }
  };

  const handleCanvasClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (
      selectedDoc !== 'solicitud' &&
      selectedDoc !== 'encuesta' &&
      selectedDoc !== 'consentimiento'
    )
      return;

    const rect = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * 100;
    const y = ((e.clientY - rect.top) / rect.height) * 100;
    const canvasIntent = resolveImagingCanvasIntent(selectedDoc, toolMode, { x, y });

    if (canvasIntent.nextMark) {
      setMarksByDoc(prev => ({
        ...prev,
        [selectedDoc]: [...(prev[selectedDoc] ?? EMPTY_MARKS), canvasIntent.nextMark!],
      }));
    }
    setActiveText(canvasIntent.nextActiveText);
  };

  const handleUndoMark = () => {
    setMarksByDoc(prev => ({
      ...prev,
      [selectedDoc]: (prev[selectedDoc] ?? EMPTY_MARKS).slice(0, -1),
    }));
  };

  return {
    selectedDoc,
    setSelectedDoc,
    requestingPhysician,
    setRequestingPhysician,
    debouncedPhysician,
    marks,
    setMarks,
    isPrinting,
    toolMode,
    setToolMode,
    activeText,
    setActiveText,
    handlePrint,
    handleCanvasClick,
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
