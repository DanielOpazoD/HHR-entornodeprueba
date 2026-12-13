import { onSessionChange } from '@/services/session/sessionStorageTransition';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SyslabExamItem, SyslabPdfDownloadStatus } from '@/types/domain/labExamTypes';
import { downloadCombinedSyslabPdf } from '@/features/laboratory/services/syslabPdfBundleService';
import { useChangedOnRender } from '@/hooks/useChangedOnRender';
import { resolveClinicalErrorMessage } from '@/utils/errorPresentation';

interface UseLabViewerPdfDownloadParams {
  examList: SyslabExamItem[];
  selectedExamIds: Set<string>;
  selectedRut: string;
  setError: (message: string | null) => void;
}

export const useLabViewerPdfDownload = ({
  examList,
  selectedExamIds,
  selectedRut,
  setError,
}: UseLabViewerPdfDownloadParams) => {
  const [isDownloadingSelectedPdfs, setIsDownloadingSelectedPdfs] = useState(false);
  const [pdfDownloadStatus, setPdfDownloadStatus] = useState<SyslabPdfDownloadStatus | null>(null);
  const request = useRef<AbortController | null>(null);
  const selectionKey = useMemo(() => [...selectedExamIds].sort().join('|'), [selectedExamIds]);

  if (useChangedOnRender([selectionKey])) setPdfDownloadStatus(null);

  const cancelPdfDownload = useCallback(() => {
    request.current?.abort();
    setIsDownloadingSelectedPdfs(false);
    setPdfDownloadStatus(null);
  }, []);

  useEffect(() => {
    const unsubscribe = onSessionChange(cancelPdfDownload);
    return () => {
      unsubscribe();
      request.current?.abort();
    };
  }, [cancelPdfDownload]);

  const downloadSelectedPdfs = useCallback(async () => {
    const selectedExams = examList.filter(exam => selectedExamIds.has(exam.id));
    const selectedLinks = selectedExams.map(exam => exam.link);
    request.current?.abort();
    request.current = new AbortController();
    const { signal } = request.current;
    setError(null);
    setIsDownloadingSelectedPdfs(true);
    setPdfDownloadStatus({
      phase: 'validating',
      completed: 0,
      total: selectedExams.length,
      pageCount: 0,
    });
    try {
      if (
        selectedLinks.length !== selectedExamIds.size ||
        selectedLinks.some(link => typeof link !== 'string' || link.length === 0)
      ) {
        throw new Error(
          'Uno de los informes seleccionados no está disponible. Actualiza la búsqueda antes de descargar.'
        );
      }
      const result = await downloadCombinedSyslabPdf({
        exams: selectedExams,
        rut: selectedRut,
        signal,
        onProgress: progress => {
          if (!signal.aborted) setPdfDownloadStatus(progress);
        },
      });
      if (!signal.aborted) {
        setPdfDownloadStatus({
          phase: 'success',
          completed: result.reportCount,
          total: result.reportCount,
          pageCount: result.pageCount,
          filename: result.filename,
          legacyExtension: result.legacyExtension,
        });
      }
    } catch (error) {
      if (!signal.aborted) {
        setPdfDownloadStatus(null);
        setError(resolveClinicalErrorMessage(error, 'No se pudo descargar el PDF combinado.'));
      }
    } finally {
      if (!signal.aborted) setIsDownloadingSelectedPdfs(false);
    }
  }, [examList, selectedExamIds, selectedRut, setError]);

  return {
    cancelPdfDownload,
    downloadSelectedPdfs,
    isDownloadingSelectedPdfs,
    pdfDownloadStatus,
  };
};
