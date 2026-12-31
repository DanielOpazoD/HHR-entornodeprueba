import type { CudyrReportRow } from '@/types/domain/cudyrReport';
import { cudyrDocumentKey } from '@/domain/cudyr/cudyrSourceIdentity';
import { isNewbornReportRow } from '@/services/cudyr/cudyrNeonatalIdentity';
import { removeAccents } from '@/utils/stringUtils';

const labels = {
  cma_pabellon: 'CMA · Pabellón',
  cma_hospitalizados: 'CMA · Hospitalizados',
  cma: 'CMA · ubicación no informada',
  uea: 'Urgencias / UEA',
  cuna: 'Cuna RN sano',
  under_eight_hours: 'Hospitalización < 8 horas',
  ambulatory: 'Procedimiento ambulatorio',
  departure_before_cutoff: 'Egreso antes del corte (01:00)',
  manual: 'Otra excepción manual',
  other: 'Otras exclusiones',
};
type Reason = keyof typeof labels;
const reason = (row: CudyrReportRow): Reason => {
  const manualReason = row.exclusion?.reason;
  if (manualReason === 'under_eight_hours') return 'under_eight_hours';
  if (manualReason === 'healthy_crib') return 'cuna';
  if (manualReason === 'uea_observation') return 'uea';
  if (manualReason === 'ambulatory_procedure') return 'ambulatory';
  if (
    manualReason === 'discharged_before_cutoff' ||
    manualReason === 'transferred_before_cutoff' ||
    manualReason === 'deceased_before_cutoff'
  )
    return 'departure_before_cutoff';
  if (manualReason === 'not_hospitalized' || manualReason === 'other_clinical') return 'manual';
  if (manualReason === 'cma' || row.modality === 'cma') {
    const bed = removeAccents(row.bedName).toLowerCase();
    return bed.includes('pabellon')
      ? 'cma_pabellon'
      : bed.includes('hospitaliz')
        ? 'cma_hospitalizados'
        : 'cma';
  }
  if (row.modality === 'cuna') return 'cuna';
  if (row.modality === 'uea') return 'uea';
  if (/menor de 8|<\s*8|menos de 8/i.test(row.eligibilityReason)) return 'under_eight_hours';
  return manualReason ? 'manual' : 'other';
};
const nameWords = (value: string): string[] =>
  removeAccents(value)
    .toUpperCase()
    .split(/[^A-Z0-9Ñ]+/)
    .filter(Boolean);

const compatibleAdultNames = (a: string, b: string): boolean => {
  const wordsA = nameWords(a);
  const wordsB = nameWords(b);
  if (!wordsA.length || !wordsB.length) return true;
  const setA = new Set(wordsA);
  const setB = new Set(wordsB);
  const [shorter, longer] = wordsA.length <= wordsB.length ? [wordsA, setB] : [wordsB, setA];
  // Name expansion/refinement (e.g. "Ana Prueba" <-> "Ana Sofía Prueba").
  if (shorter.every(word => longer.has(word))) return true;
  // Shared given name plus at least one surname token.
  return wordsA[0] === wordsB[0] && wordsA.slice(1).some(word => setB.has(word));
};

const isKnownNewbornRow = (row: CudyrReportRow): boolean =>
  isNewbornReportRow(row) ||
  row.exclusion?.reason === 'healthy_crib' ||
  /\bcuna\b/i.test(row.bedName || '');

const buildPersonKey = (excluded: CudyrReportRow[]) => {
  const keyByRow = new Map<string, string>();
  const adultsByDoc = new Map<string, CudyrReportRow[]>();

  for (const row of excluded) {
    const document = cudyrDocumentKey(row.rut);
    if (!document || isKnownNewbornRow(row)) {
      keyByRow.set(row.key, `episode:${row.clinicalEpisodeId || row.key}`);
      continue;
    }
    const list = adultsByDoc.get(document) || [];
    list.push(row);
    adultsByDoc.set(document, list);
  }

  // Keep rows from the same episode together and collapse readmissions/name refinements
  // of the same adult while keeping a context-only named newborn sharing maternal RUN separate.
  for (const [document, rows] of adultsByDoc) {
    const clusters: Array<{
      episodes: Set<string>;
      dates: Set<string>;
      names: Set<string>;
      rows: CudyrReportRow[];
    }> = [];

    // First group rows that share a clinicalEpisodeId so name corrections within an episode never split.
    const episodeBuckets = new Map<string, CudyrReportRow[]>();
    for (const row of rows) {
      const bucketId = row.clinicalEpisodeId ? `ep:${row.clinicalEpisodeId}` : `row:${row.key}`;
      const bucket = episodeBuckets.get(bucketId) || [];
      bucket.push(row);
      episodeBuckets.set(bucketId, bucket);
    }

    for (const bucket of episodeBuckets.values()) {
      const bucketEpisodes = new Set(bucket.map(r => r.clinicalEpisodeId).filter(Boolean));
      const bucketDates = new Set(bucket.map(r => r.date));
      const bucketNames = new Set(bucket.map(r => r.patientName).filter(Boolean));
      const target = clusters.find(cluster => {
        const overlappingDateWithDifferentEpisode =
          bucketEpisodes.size > 0 &&
          cluster.episodes.size > 0 &&
          [...bucketDates].some(date => cluster.dates.has(date));
        if (overlappingDateWithDifferentEpisode) return false;
        return [...bucketNames].some(name =>
          [...cluster.names].some(existing => compatibleAdultNames(name, existing))
        );
      });
      if (target) {
        for (const ep of bucketEpisodes) target.episodes.add(ep);
        for (const d of bucketDates) target.dates.add(d);
        for (const n of bucketNames) target.names.add(n);
        target.rows.push(...bucket);
      } else {
        clusters.push({
          episodes: bucketEpisodes,
          dates: bucketDates,
          names: bucketNames,
          rows: [...bucket],
        });
      }
    }

    clusters.forEach((cluster, index) => {
      const personKey = clusters.length === 1 ? `doc:${document}` : `doc:${document}:${index}`;
      for (const row of cluster.rows) keyByRow.set(row.key, personKey);
    });
  }

  return (row: CudyrReportRow) =>
    keyByRow.get(row.key) ?? `episode:${row.clinicalEpisodeId || row.key}`;
};
/** Mutually exclusive reasons per patient-day; a person may have different reasons on other days. */
export const cudyrExclusionSummary = (rows: CudyrReportRow[]) => {
  const excluded = [
    ...new Map(
      rows
        .filter(r => r.eligibility === 'no_elegible' && !r.resolvedSystemDeparture)
        .map(r => [r.key, r])
    ).values(),
  ];
  const person = buildPersonKey(excluded);
  const summarize = (items: CudyrReportRow[]) => ({
    patientDays: items.length,
    patients: new Set(items.map(person)).size,
    withCudyr: items.filter(r => r.evaluation !== null).length,
  });
  return {
    ...summarize(excluded),
    groups: (Object.entries(labels) as [Reason, string][])
      .map(([key, label]) => ({
        key,
        label,
        rows: excluded.filter(r => reason(r) === key),
        ...summarize(excluded.filter(r => reason(r) === key)),
      }))
      .filter(group => group.patientDays > 0),
  };
};
