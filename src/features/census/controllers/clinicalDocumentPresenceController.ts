import {
  buildPatientPresenceSnapshot,
  doesClinicalDocumentMatchPatientIdentity,
  resolveClinicalDocumentPatientIdentifier,
  type ClinicalDocumentIdentitySource,
} from '@/domain/clinical-episode/clinicalEpisode';
import type {
  ClinicalDocumentCountsByBed,
  UnifiedBedRow,
} from '@/features/census/types/censusTableTypes';

/** Lightweight projection of a clinical-document record for presence checks. */
export type ClinicalDocumentPresenceRecord = {
  status: string;
  episodeKey: string;
  patientRut?: string;
};

type ClinicalDocumentPresenceSourceRecord = ClinicalDocumentPresenceRecord &
  ClinicalDocumentIdentitySource;

/** Retain only badge inputs in the polling cache; full records remain repository-owned. */
export const projectClinicalDocumentPresence = (
  records: ClinicalDocumentPresenceSourceRecord[]
): ClinicalDocumentPresenceRecord[] =>
  records.map(record => ({
    status: record.status,
    episodeKey: record.episodeKey,
    patientRut: resolveClinicalDocumentPatientIdentifier(record),
  }));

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

const recordMatchesPatientRut = (
  record: ClinicalDocumentPresenceSourceRecord,
  binding: BedEpisodeBinding
): boolean => doesClinicalDocumentMatchPatientIdentity(record, binding.currentPatientRut);

export const countActiveClinicalDocumentsByBed = (
  bindings: BedEpisodeBinding[],
  records: ClinicalDocumentPresenceSourceRecord[]
): ClinicalDocumentCountsByBed => {
  const byEpisode = new Map<string, ClinicalDocumentPresenceSourceRecord[]>();
  for (const record of records) {
    if (record.status === 'archived') continue;
    const entries = byEpisode.get(record.episodeKey);
    if (entries) entries.push(record);
    else byEpisode.set(record.episodeKey, [record]);
  }
  const counts: Record<string, number> = {};
  for (const binding of bindings) {
    let totalCount = 0;
    for (const record of byEpisode.get(binding.episodeKey) || []) {
      if (recordMatchesPatientRut(record, binding)) totalCount++;
    }
    counts[binding.bedId] = totalCount;
  }
  return counts;
};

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
