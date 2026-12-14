import { useCallback, useState } from 'react';

import { useNotification } from '@/context/UIContext';
import {
  loadRayenHospitalizationBridge,
  type RayenHospitalizationDocumentType,
  type RayenHospitalizationEpisode,
} from '@/features/rayen-import/census-status';

interface PatientReportContext {
  patientRun: string;
  patientDocumentType?: 'RUT' | 'Pasaporte';
  patientName: string;
  clinicalEpisodeId?: string;
  admissionDate?: string;
  censusDate?: string;
}

export const useHospitalizationReportDownload = () => {
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const { success, error: notifyError } = useNotification();

  const download = useCallback(
    async (
      context: PatientReportContext,
      episode: RayenHospitalizationEpisode,
      documentType: RayenHospitalizationDocumentType
    ): Promise<void> => {
      const key = `${episode.encId}:${documentType}`;
      if (downloadingKey) return;
      setDownloadingKey(key);
      try {
        const episodeAdmissionDate =
          episode.startDate ||
          (episode.encId === context.clinicalEpisodeId ? context.admissionDate : undefined);
        const { requestRayenHospitalizationDocument } = await loadRayenHospitalizationBridge();
        const result = await requestRayenHospitalizationDocument({
          patientRun: context.patientRun,
          ...(context.patientDocumentType
            ? { patientDocumentType: context.patientDocumentType }
            : {}),
          ...(episodeAdmissionDate ? { admissionDate: episodeAdmissionDate } : {}),
          censusDate: context.censusDate,
          clinicalEpisodeId: episode.encId,
          documentType,
        });
        if (!result.ok) {
          notifyError(
            'No se pudo obtener el informe',
            result.error || 'Eloísa no entregó el documento seleccionado.'
          );
          return;
        }
        success(
          documentType !== 'history' ? 'Epicrisis descargada' : 'Ficha clínica abierta',
          documentType !== 'history'
            ? `Se descargó la epicrisis ${documentType === 'nursing-epicrisis' ? 'de enfermería' : 'médica'} de ${context.patientName}.`
            : 'Eloísa abrió la ficha completa del episodio en una pestaña nueva.'
        );
      } catch (error) {
        notifyError(
          'No se pudo obtener el informe',
          error instanceof Error ? error.message : String(error)
        );
      } finally {
        setDownloadingKey(null);
      }
    },
    [downloadingKey, notifyError, success]
  );

  return { downloadingKey, download };
};
