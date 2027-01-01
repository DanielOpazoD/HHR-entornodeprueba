/**
 * PatientEpisodeTimeline
 *
 * Orchestrator component for the patient detail view in global search.
 * Shows demographics, movement history, and grouped hospitalization episodes.
 */

import React from 'react';
import { ArrowLeft, Loader2, User } from 'lucide-react';
import type { MasterPatient } from '@/types/domain/patientMaster';
import type {
  ClinicalDocSummary,
  GroupedEpisode,
  EpisodeDocuments,
  SelectedPatientDetail,
} from '@/features/census/components/global-search/globalSearchContracts';
import { MovementTimeline } from '@/features/census/components/global-search/MovementTimeline';
import { EpisodeBlockCard } from '@/features/census/components/global-search/EpisodeBlockCard';

export const DemographicsCard: React.FC<{ patient: MasterPatient }> = ({ patient }) => (
  <div className="bg-white rounded-lg border border-slate-200 px-3 py-2 mb-2">
    <div className="flex items-center gap-2">
      <div className="w-8 h-8 rounded-full bg-medical-100 flex items-center justify-center">
        <User size={16} className="text-medical-600" />
      </div>
      <div className="min-w-0 flex-1">
        <h3 className="truncate text-sm font-bold text-slate-800">{patient.fullName}</h3>
        <span className="text-xs font-mono text-slate-500">{patient.rut}</span>
      </div>
      {patient.vitalStatus === 'Fallecido' && (
        <span className="ml-auto text-xs font-semibold text-red-600 bg-red-50 border border-red-200 rounded-full px-2.5 py-0.5">
          Fallecido
        </span>
      )}
    </div>
  </div>
);

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface PatientEpisodeTimelineProps extends SelectedPatientDetail {
  onRetryHistory?: () => void;
  episodeDocuments: Record<string, EpisodeDocuments>;
  onLoadDocuments: (episodeKey: string, clinicalEpisodeId?: string) => void;
  onDownloadPdf: (docId: string) => Promise<void>;
  onOpenClinicalDocument?: (doc: ClinicalDocSummary, episode: GroupedEpisode) => void;
  onNavigateToDate?: (isoDate: string) => void;
  onBack: () => void;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export const PatientEpisodeTimeline: React.FC<PatientEpisodeTimelineProps> = ({
  master: patient,
  history,
  isLoadingHistory,
  historyWarning,
  historyRecordsRead = 0,
  onRetryHistory,
  episodes,
  episodeDocuments,
  onLoadDocuments,
  onDownloadPdf,
  onOpenClinicalDocument,
  onNavigateToDate,
  onBack,
}) => {
  return (
    <div className="flex flex-col gap-2 h-full" data-testid="patient-search-detail">
      <button
        type="button"
        onClick={onBack}
        className="flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-slate-700 transition-colors self-start"
      >
        <ArrowLeft size={14} />
        Volver a resultados
      </button>

      <DemographicsCard patient={patient} />

      {isLoadingHistory && (
        <div
          role="status"
          className="flex items-center gap-2 py-4 text-sm text-slate-400 justify-center"
        >
          <Loader2 size={16} className="animate-spin" />
          Cargando historial...
          {historyRecordsRead > 0 && <span>{historyRecordsRead} censos revisados</span>}
        </div>
      )}

      {!isLoadingHistory && historyWarning && (
        <div
          role="status"
          className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"
        >
          <p>{historyWarning}</p>
          {onRetryHistory && (
            <button type="button" className="mt-2 font-semibold underline" onClick={onRetryHistory}>
              Reintentar consulta
            </button>
          )}
        </div>
      )}

      {history && <MovementTimeline movements={history.movements} />}

      <h4 className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
        Episodios de hospitalización ({episodes.length})
      </h4>

      {episodes.length === 0 && (
        <p className="text-xs text-slate-400 py-4 text-center">Sin episodios registrados</p>
      )}

      <div
        className="relative border-l-2 border-medical-200 ml-1.5 flex-1"
        data-testid="episode-list"
      >
        {episodes.map(episode => (
          <EpisodeBlockCard
            key={episode.id}
            episode={episode}
            rut={patient.rut}
            lastSeenDate={history?.lastSeen}
            episodeDocuments={episodeDocuments}
            onLoadDocuments={onLoadDocuments}
            onDownloadPdf={onDownloadPdf}
            isLoadingHistory={isLoadingHistory}
            onOpenClinicalDocument={
              onOpenClinicalDocument ? doc => onOpenClinicalDocument(doc, episode) : undefined
            }
            onNavigateToDate={onNavigateToDate}
          />
        ))}
      </div>
    </div>
  );
};
