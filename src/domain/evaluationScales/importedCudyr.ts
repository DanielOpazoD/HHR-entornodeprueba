/**
 * Builds the daily imported CUDYR (CRD) result. Gestión de Camas is preferred because it exposes
 * the official history, author and 14-item breakdown; Ficha Médico supplies a latest-value fallback.
 *
 * The CUDYR categorization belongs to the night shift that started on the census day. A result
 * recorded in Rapa Nui from 00:00 inclusive until before 12:00 on D + 1 therefore belongs to census D. The moment
 * when HHR later synchronizes the result never changes that owning date. "S/C" (sin categorizar)
 * and blanks yield null.
 */

import { cudyrIdentity } from '@/domain/cudyr/cudyrSourceIdentity';
import { addCalendarDays } from '@/utils/clinicalDateUtils';
import type { ImportedCudyr } from '@/types/domain/evaluationScores';
import { getClinicalCalendarDateISO, readClinicalTimestamp } from '@/utils/clinicalTimeZone';

export const previousCensusIsoDay = (isoDay: string): string => {
  const [year = NaN, month = NaN, day = NaN] = isoDay.split('-').map(Number);
  const previous = new Date(Date.UTC(year, month - 1, day - 1));
  return previous.toISOString().slice(0, 10);
};

/** Resolves the census/night-shift date that owns an official CUDYR application. */
export const resolveCudyrOwningCensusDay = (recordedAt: string): string | null => {
  const stamp = readClinicalTimestamp(recordedAt);
  if (!stamp) return null;
  return stamp.hhmm < '12:00' ? previousCensusIsoDay(stamp.iso) : stamp.iso;
};

/**
 * Checks ownership from the source timestamp whenever it is available. This also repairs the
 * interpretation of legacy snapshots whose `recordedDate` stored the calendar application day
 * instead of the night-shift census day.
 */
export const importedCudyrBelongsToCensus = (
  cudyr: Partial<Pick<ImportedCudyr, 'recordedDate' | 'recordedAt'>> | null | undefined,
  censusIsoDay: string
): boolean => {
  if (!cudyr) return false;
  if (cudyr.recordedAt) {
    return resolveCudyrOwningCensusDay(cudyr.recordedAt) === censusIsoDay;
  }
  return (cudyr.recordedDate ?? null) === censusIsoDay;
};

export const CUDYR_DOCUMENTARY_SOURCE = 'Eloísa · informe mensual';
const CUDYR_CATEGORY_PATTERN = /^[A-D][1-3]$/;

export type CudyrPatient = {
  clinicalEpisodeId?: string;
  rut?: string;
  patientName?: string;
  evaluationScores?: { cudyr?: Partial<ImportedCudyr> };
};

/** An imported workbook cell belongs to one patient, episode and night, never to a bed. */
export const importedCudyrBelongsToPatient = (
  patient: CudyrPatient | null | undefined,
  censusIsoDay: string
): boolean => {
  const cudyr = patient?.evaluationScores?.cudyr;
  if (!cudyr || !importedCudyrBelongsToCensus(cudyr, censusIsoDay)) return false;
  const evidence = cudyr.documentaryEvidence;
  if (!evidence) return cudyr.source !== CUDYR_DOCUMENTARY_SOURCE;
  return Boolean(
    evidence.reportId &&
    patient?.clinicalEpisodeId &&
    patient.rut &&
    patient.patientName &&
    evidence.document &&
    evidence.patientName &&
    evidence.clinicalEpisodeId === patient.clinicalEpisodeId &&
    evidence.sourceDate === addCalendarDays(censusIsoDay, 1) &&
    cudyrIdentity(evidence.document, evidence.patientName) ===
      cudyrIdentity(patient.rut, patient.patientName)
  );
};

/** An administrative removal belongs to its episode even though it has no category. */
export const resolveValidImportedCudyrCategory = (
  patient: CudyrPatient | null | undefined,
  censusIsoDay: string
): string | null => {
  if (!importedCudyrBelongsToPatient(patient, censusIsoDay)) return null;
  const normalized = String(patient?.evaluationScores?.cudyr?.category || '')
    .trim()
    .toUpperCase();
  return CUDYR_CATEGORY_PATTERN.test(normalized) ? normalized : null;
};

/** Provenance label shown for the preferred official source. */
export const CUDYR_IMPORT_SOURCE = 'Eloísa · Gestión de Camas';
export const CUDYR_FALLBACK_SOURCE = 'Eloísa · Ficha Médico';
export const CUDYR_ADMIN_ADJUSTMENT_SOURCE = 'HHR · ajuste administrativo';

/** Administrative results remain authoritative until an administrator explicitly changes them. */
export const isAdministrativeCudyrAdjustment = (
  cudyr: Pick<ImportedCudyr, 'source'> | null | undefined
): boolean => cudyr?.source === CUDYR_ADMIN_ADJUSTMENT_SOURCE;

export interface CudyrHistoryInput {
  id?: string;
  category: string;
  recordedAt: string;
  author?: string;
  authorRole?: string;
  dependencyScore?: number | null;
  riskScore?: number | null;
  items?: Array<{ fieldId: string; label: string; typeId: number; value: string }>;
}

const compareNumericOrLexDesc = (a?: string, b?: string): number => {
  const left = (a ?? '').trim();
  const right = (b ?? '').trim();
  if (left === right) return 0;
  if (!left) return 1;
  if (!right) return -1;
  if (/^\d+$/.test(left) && /^\d+$/.test(right)) {
    const normLeft = left.replace(/^0+/, '') || '0';
    const normRight = right.replace(/^0+/, '') || '0';
    if (normLeft.length !== normRight.length) return normRight.length - normLeft.length;
    if (normLeft !== normRight) return normRight > normLeft ? 1 : -1;
  }
  return right > left ? 1 : -1;
};

const compareStringsAsc = (a?: string, b?: string): number => {
  const left = a ?? '';
  const right = b ?? '';
  if (left === right) return 0;
  return left < right ? -1 : 1;
};

const compareNullableNumbersDesc = (a?: number | null, b?: number | null): number => {
  const left = a ?? -Infinity;
  const right = b ?? -Infinity;
  if (left === right) return 0;
  return right > left ? 1 : -1;
};

const compareCudyrCandidates = (
  a: CudyrHistoryInput & { epoch: number },
  b: CudyrHistoryInput & { epoch: number }
): number =>
  b.epoch - a.epoch ||
  compareNumericOrLexDesc(a.id, b.id) ||
  compareStringsAsc(a.recordedAt, b.recordedAt) ||
  compareStringsAsc(a.category, b.category) ||
  compareStringsAsc(a.author, b.author) ||
  compareNullableNumbersDesc(a.dependencyScore, b.dependencyScore) ||
  compareNullableNumbersDesc(a.riskScore, b.riskScore);

export interface CudyrCategoryInput {
  /** Composite category as reported by Ficha Médico, e.g. "D3" (or "S/C" when not categorized). */
  crdValue: string;
  /** When it was categorized, ISO instant with offset, e.g. "2026-07-10T23:12:04.74+00:00". */
  crdDateTime: string;
  author?: string;
  authorRole?: string;
  source?: 'gestion_camas' | 'ficha_medico';
  history?: CudyrHistoryInput[];
}

/**
 * The imported CUDYR result if (and only if) its owning night shift matches `censusIsoDay`.
 */
export const buildImportedCudyr = (
  input: CudyrCategoryInput,
  censusIsoDay: string
): ImportedCudyr | null => {
  const fallback: CudyrHistoryInput = {
    category: input.crdValue,
    recordedAt: input.crdDateTime,
    author: input.author,
    authorRole: input.authorRole,
  };
  const candidates = (input.history?.length ? input.history : [fallback])
    .map(entry => {
      const category = (entry.category ?? '').trim();
      const epoch = Date.parse(entry.recordedAt ?? '');
      if (!/^[A-D][1-3]$/i.test(category) || Number.isNaN(epoch)) return null;
      const owningCensusDate = resolveCudyrOwningCensusDay(entry.recordedAt);
      if (!owningCensusDate) return null;
      return {
        ...entry,
        category: category.toUpperCase(),
        epoch,
        recordedDate: getClinicalCalendarDateISO(new Date(epoch)),
        owningCensusDate,
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry))
    .sort(compareCudyrCandidates);
  const selected = candidates.find(entry => entry.owningCensusDate === censusIsoDay);
  if (!selected) return null;
  const history = candidates
    .filter(entry => entry.owningCensusDate <= censusIsoDay)
    .map(({ epoch: _epoch, owningCensusDate: _owningCensusDate, ...entry }) => entry);
  return {
    category: selected.category,
    recordedDate: selected.owningCensusDate,
    recordedAt: selected.recordedAt,
    author: selected.author,
    authorRole: selected.authorRole,
    dependencyScore: selected.dependencyScore,
    riskScore: selected.riskScore,
    items: selected.items,
    history,
    source: input.source === 'gestion_camas' ? CUDYR_IMPORT_SOURCE : CUDYR_FALLBACK_SOURCE,
  };
};
