import type { MasterPatient } from '@/types/domain/patientMaster';
import type { PatientHistoryResult } from '@/features/census/services/patientHistoryService';
import type { PatientEpisodeTimelineState } from './globalSearchContracts';
import { groupEpisodesAsBlocks } from './episodeGroupingController';
import { resolveAccreditedClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';

export const buildPatientEpisodeTimelineState = (
  patient: MasterPatient,
  history: PatientHistoryResult | null
): PatientEpisodeTimelineState => {
  const groupedEpisodes = groupEpisodesAsBlocks(patient.hospitalizations ?? [], history);
  const latest = groupedEpisodes[0];
  if (
    latest?.admission.type === 'Ingreso' &&
    !latest.clinicalEpisodeId &&
    !latest.sharedAdmissionDate &&
    (patient.lastAdmission ? latest.admission.date === patient.lastAdmission : !latest.discharge)
  ) {
    const id = resolveAccreditedClinicalEpisodeId({
      clinicalEpisodeId: patient.lastClinicalEpisodeId,
    });
    if (id && !groupedEpisodes.some(episode => episode.clinicalEpisodeId === id))
      latest.clinicalEpisodeId = id;
  }
  return {
    groupedEpisodes,
    episodeCount: groupedEpisodes.length,
    hasEpisodes: groupedEpisodes.length > 0,
  };
};
