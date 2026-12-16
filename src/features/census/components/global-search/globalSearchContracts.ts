/**
 * Global Patient Search — Shared contracts and types.
 *
 * Centralizes all type definitions used across the global search feature
 * to avoid inline anonymous types and ensure consistency.
 */

import type { MasterPatient, HospitalizationEvent } from '@/types/domain/patientMaster';
import type { PatientHistoryResult } from '@/features/census/services/patientHistoryService';

export interface ClinicalDocSummary {
  id: string;
  episodeKey: string;
  documentType: string;
  status: string;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
}

export interface EpisodeDocuments {
  episodeKey: string;
  docs: ClinicalDocSummary[];
  isLoading: boolean;
  /** The read failed: `docs` is unknown, not empty. */
  loadFailed?: boolean;
}

export interface SelectedPatientDetail {
  master: MasterPatient;
  history: PatientHistoryResult | null;
  isLoadingHistory: boolean;
  historyWarning?: string | null;
  historyRecordsRead?: number;
  episodes: GroupedEpisode[];
}

export interface GroupedEpisode {
  id: string;
  admission: HospitalizationEvent;
  discharge: HospitalizationEvent | null;
  diagnosis: string;
  bedName: string;
  daysOfStay: number | null;
  clinicalEpisodeId?: string;
  lastSeenDate?: string;
  sharedAdmissionDate?: boolean;
}
