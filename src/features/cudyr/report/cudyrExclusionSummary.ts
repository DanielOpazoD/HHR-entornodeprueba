import type { CudyrReportRow } from '@/types/domain/cudyrReport';
import { cudyrDocumentKey, cudyrFullNameKey } from '@/domain/cudyr/cudyrSourceIdentity';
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
const buildPersonKey = (excluded: CudyrReportRow[]) => {
  const namesByDoc = new Map<string, Set<string>>();
  for (const row of excluded) {
    const document = cudyrDocumentKey(row.rut);
    if (!document) continue;
    const names = namesByDoc.get(document) || new Set<string>();
    names.add(cudyrFullNameKey(row.patientName));
    namesByDoc.set(document, names);
  }
  return (row: CudyrReportRow) => {
    const document = cudyrDocumentKey(row.rut);
    // Historical newborns (even context-only named ones) may share their mother's document;
    // key adults by document + full name when a document carries distinct names so mother
    // readmissions still collapse to 1 patient while staying separate from the newborn.
    const newborn =
      isNewbornReportRow(row) ||
      row.exclusion?.reason === 'healthy_crib' ||
      /\bcuna\b/i.test(row.bedName || '');
    if (!document || newborn) return `episode:${row.clinicalEpisodeId || row.key}`;
    if ((namesByDoc.get(document)?.size || 0) > 1) {
      return `doc:${document}:${cudyrFullNameKey(row.patientName) || row.clinicalEpisodeId || row.key}`;
    }
    return `doc:${document}`;
  };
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
