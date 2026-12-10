import { buildPatientPresenceSnapshot } from '@/domain/clinical-episode/clinicalEpisode';
import type {
  ClinicalDocumentCountsByBed,
  UnifiedBedRow,
} from '@/features/census/types/censusTableTypes';

/** Maps a bed to its patient's clinical episode key. */
export interface BedEpisodeBinding {
  bedId: string;
  episodeKey: string;
  currentPatientRut?: string;
}

/**
 * Extracts bed-to-episode-key bindings from occupied census rows.
 * Only the main row shows a count for its own patient.
 */
export const buildBedEpisodeBindings = (unifiedRows: UnifiedBedRow[]): BedEpisodeBinding[] =>
  unifiedRows
    .filter(
      (row): row is Extract<UnifiedBedRow, { kind: 'occupied' }> =>
        row.kind === 'occupied' && !row.isSubRow
    )
    .flatMap(row => {
      const snapshot = buildPatientPresenceSnapshot(row.data, row.bed.id);
      if (!snapshot) {
        return [];
      }

      return [
        {
          bedId: snapshot.bedId,
          episodeKey: snapshot.episodeKey,
          currentPatientRut: snapshot.patientRut,
        },
      ];
    });

/** Maps server-aggregated per-episode document counts to occupied census beds. */
export const mapClinicalDocumentCountsToBeds = (
  bindings: BedEpisodeBinding[],
  countsByEpisode: Record<string, number>
): ClinicalDocumentCountsByBed => {
  const counts: Record<string, number> = {};
  for (const binding of bindings) {
    counts[binding.bedId] = countsByEpisode[binding.episodeKey] ?? 0;
  }
  return counts;
};
