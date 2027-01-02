import { isOccupiedCensusPatient as isOccupied } from '../domain/censusReconciliationPredicates';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { CensusImportDiff } from '../contracts/censusImportDiff';

/**
 * Deterministic JSON-like key for structural comparisons in the Rayen import: object keys sorted,
 * undefined object entries omitted, and undefined values (top level or inside arrays) written as null.
 * Not a fingerprint: `canonicalizeClinicalValue` keeps its own encoding for stored clinical identities.
 */
export const stableStringify = (value: unknown): string => {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => left.localeCompare(right));
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`).join(',')}}`;
};

const indexAuthoritativeEpisodes = (authoritative: DailyRecord): Map<string, string> => {
  const episodes = new Map<string, string>();
  Object.entries(authoritative.beds).forEach(([bedId, patient]) => {
    if (!isOccupied(patient) || !patient.clinicalEpisodeId) return;
    const previousBed = episodes.get(patient.clinicalEpisodeId);
    if (previousBed && previousBed !== bedId) {
      throw new Error(
        `El censo autoritativo contiene el episodio ${patient.clinicalEpisodeId} en ${previousBed} y ${bedId}.`
      );
    }
    episodes.set(patient.clinicalEpisodeId, bedId);
  });
  return episodes;
};

/**
 * Structural Rayen persistence always starts directly from the server-authoritative record
 * after verifying that no episode appears in duplicate beds.
 */
export const buildRayenStructuralPersistenceBase = (
  authoritative: DailyRecord,
  _local?: DailyRecord | null,
  _diff?: CensusImportDiff
): DailyRecord => {
  indexAuthoritativeEpisodes(authoritative);
  return authoritative;
};
