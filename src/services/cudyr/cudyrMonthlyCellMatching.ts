import {
  CUDYR_ADMIN_ADJUSTMENT_SOURCE,
  previousCensusIsoDay,
} from '@/domain/evaluationScales/importedCudyr';
import { resolveCudyrPendingStatus } from '@/domain/cudyr/cudyrPending';
import { resolveAccreditedClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import { cudyrDocumentKey, cudyrFullNameKey } from '@/domain/cudyr/cudyrSourceIdentity';
import { getClinicalCalendarDateISO } from '@/utils/clinicalTimeZone';
import type {
  CudyrReportDataset,
  CudyrReportEvaluation,
  CudyrReportRow,
} from '@/types/domain/cudyrReport';
import type { CudyrSupplementDay, CudyrSupplementPatient } from '@/types/domain/cudyrSupplement';
import type { ArchivedCudyrSupplement } from './cudyrSupplementService';
import type { cudyrOrderedIdentity } from './cudyrNameReconciliation';
import type { CudyrNeonatalContextMap } from './cudyrNeonatalIdentity';
import { collectCudyrArchiveFacts, cudyrTypedIdentity } from './cudyrReportFacts';

export { CUDYR_DOCUMENTARY_SOURCE as MONTHLY_REPORT_SOURCE } from '@/domain/evaluationScales/importedCudyr';

export type CudyrIdentity = typeof cudyrOrderedIdentity;
export type MonthlyEvidence = NonNullable<CudyrReportRow['monthlyEvidence']>;

export interface ForeignTimedObservation {
  censusDate: string;
  clinicalEpisodeId?: string;
  identities: ReadonlySet<string>;
}

/** Final, verified monthly reports and the rows they project onto, for one report pass. */
export interface MonthlySourcePass {
  hasCompleteCapture: (row: CudyrReportRow) => boolean;
  input: CudyrReportDataset;
  now: Date;
  rows: CudyrReportRow[];
  byDocument: Map<string, CudyrReportRow[]>;
  byCensusDay: Map<string, CudyrReportRow[]>;
  byApplicationDay: Map<string, CudyrReportRow[]>;
  identity: CudyrIdentity;
  latest: Map<string, ArchivedCudyrSupplement>;
  positiveVersions: Map<string, string>;
  positiveCategories: Map<string, Set<string>>;
  archivedIdentities: Map<string, Set<string>>;
  blockedObservationRows: ReadonlySet<string>;
  blockedByApplicationDay: Map<string, CudyrReportRow[]>;
  annulledDatesByEpisode: Map<string, Map<string, Set<string>>>;
  foreignTimedByApplicationDay: Map<string, ForeignTimedObservation[]>;
  foreignPositiveDatesByEpisode: Map<string, Map<string, Set<string>>>;
  neonatalContexts?: CudyrNeonatalContextMap;
}

/** What one report row says about its patient's identity in this report and in the census. */
export interface MonthlyPatientIdentity {
  id: string;
  duplicated: boolean;
  absenceAmbiguous: boolean;
}

/** One cell of one report row being projected, with what is known about that row's identity. */
export interface MonthlyCell {
  archive: ArchivedCudyrSupplement;
  repeatedLinks: Map<number, string>;
  patient: CudyrSupplementPatient;
  who: MonthlyPatientIdentity;
  cell: CudyrSupplementDay;
}

export const cudyrApplicationSourceDate = (value?: string) => {
  if (!value || !Number.isFinite(Date.parse(value))) return null;
  return getClinicalCalendarDateISO(new Date(value));
};

export const isEloisaCudyr = (source: string) => /elo[ií]sa/i.test(source);

/** A justified administrative contingency: it stays authoritative over Eloísa's cell for its row. */
export const isAuthorizedCudyrAdminAdjustment = (
  evaluation: CudyrReportEvaluation | null
): boolean =>
  evaluation?.source === CUDYR_ADMIN_ADJUSTMENT_SOURCE &&
  Boolean(evaluation.adjustmentReason?.trim() && evaluation.adjustmentEvidence?.trim());

export const monthlySourceIsFinal = (r: ArchivedCudyrSupplement, day: string, now: Date) => {
  const times = [r.capture?.observedAt || '', r.importedAt];
  return (
    r.bytesVerified === true &&
    r.capture?.source === 'extension_monthly_report' &&
    times.every(
      t =>
        Number.isFinite(Date.parse(t)) &&
        Date.parse(t) <= now.getTime() &&
        resolveCudyrPendingStatus(day, new Date(t)).phase === 'overdue'
    )
  );
};

/** CUD-01: an unreviewed legacy manual score stays in the census, never as official CUDYR. */
export const dropUnreviewedLegacyScores = (rows: CudyrReportRow[]) => {
  for (const row of rows)
    if (
      row.evaluation &&
      !isEloisaCudyr(row.evaluation.source) &&
      !isAuthorizedCudyrAdminAdjustment(row.evaluation)
    ) {
      row.evaluation = null;
      row.evaluationCount = 0;
      row.evaluationCapturedAt = undefined;
      row.cudyrStatus = 'sin_captura';
      row.warnings.push(
        'Puntuación manual antigua conservada en el censo; no se utiliza como CUDYR oficial.'
      );
    }
};

const observedBy = (value: string, now: Date) =>
  Number.isFinite(Date.parse(value)) && Date.parse(value) <= now.getTime();

/** The newest capture of a month wins; on the same capture time, the latest import. */
const isNewerMonthlyArchive = (
  archive: ArchivedCudyrSupplement,
  old: ArchivedCudyrSupplement | undefined
) =>
  !old ||
  Date.parse(archive.capture!.observedAt) > Date.parse(old.capture!.observedAt) ||
  (Date.parse(archive.capture!.observedAt) === Date.parse(old.capture!.observedAt) &&
    archive.importedAt > old.importedAt);

/** SRC-01: only byte-verified extension captures observed by now count, oldest first. */
export const selectVerifiedArchives = (archives: ArchivedCudyrSupplement[], now: Date) => {
  const latest = new Map<string, ArchivedCudyrSupplement>();
  const verified: ArchivedCudyrSupplement[] = [];
  for (const a of archives) {
    if (a.capture?.source !== 'extension_monthly_report' || a.bytesVerified !== true) continue;
    if (!observedBy(a.capture.observedAt, now) || !observedBy(a.importedAt, now)) continue;
    verified.push(a);
    if (isNewerMonthlyArchive(a, latest.get(a.month))) latest.set(a.month, a);
  }
  verified.sort(
    (a, b) =>
      Date.parse(a.capture!.observedAt) - Date.parse(b.capture!.observedAt) ||
      a.importedAt.localeCompare(b.importedAt)
  );
  return { verified, latest };
};

export const positiveCellKey = (
  identity: CudyrIdentity,
  patient: CudyrSupplementPatient,
  cell: CudyrSupplementDay
) => JSON.stringify([identity(patient.document, patient.patientName), cell.sourceDate]);

/** CUD-08: keep the newest positive per identity/day; a later empty snapshot cannot erase it. */
export const collectPositiveCells = (
  verified: ArchivedCudyrSupplement[],
  identity: CudyrIdentity,
  now: Date
) => {
  const positiveVersions = new Map<string, string>();
  const positiveCategories = new Map<string, Set<string>>();
  for (const archive of verified)
    for (const patient of archive.report.patients)
      for (const cell of patient.days)
        if (
          cell.category &&
          monthlySourceIsFinal(archive, previousCensusIsoDay(cell.sourceDate), now)
        ) {
          const key = positiveCellKey(identity, patient, cell);
          positiveVersions.set(key, archive.id);
          const categories = positiveCategories.get(key) || new Set<string>();
          categories.add(cell.category);
          positiveCategories.set(key, categories);
        }
  return { positiveVersions, positiveCategories };
};

/** ID-01/ID-02: a report row needs one document holder, and an absence needs one known episode. */
export const monthlyPatientIdentity = (
  pass: MonthlySourcePass,
  groups: ReadonlyMap<string, CudyrSupplementPatient[]>,
  patient: CudyrSupplementPatient
): MonthlyPatientIdentity => {
  const { identity, byDocument } = pass;
  const id = identity(patient.document, patient.patientName);
  const duplicated = !cudyrDocumentKey(patient.document) || groups.get(id)?.length !== 1;
  // Aliases only reconcile names within one document. A second holder or stay rules out absence.
  const rows = byDocument.get(cudyrDocumentKey(patient.document)) ?? [];
  const episode = rows[0]?.clinicalEpisodeId;
  const absenceAmbiguous =
    !episode ||
    rows.some(r => r.clinicalEpisodeId !== episode || identity(r.rut, r.patientName) !== id);
  return { id, duplicated, absenceAmbiguous };
};

/** A positive cell counts from its newest positive report; a blank only from the month's latest. */
export const isCurrentMonthlyCell = (
  pass: MonthlySourcePass,
  { archive, patient, cell }: MonthlyCell
) =>
  cell.category
    ? pass.positiveVersions.get(positiveCellKey(pass.identity, patient, cell)) === archive.id
    : pass.latest.get(archive.month)?.id === archive.id;

export const archivedIdentitiesForCorrections = (input: CudyrReportDataset) => {
  const episodes = new Set(
    input.rows
      .filter(row => row.documentManualOverride && row.clinicalEpisodeId)
      .map(row => row.clinicalEpisodeId)
  );
  const byEpisode = new Map<string, Set<string>>();
  if (!episodes.size) return byEpisode;
  for (const { patient } of collectCudyrArchiveFacts(input.observations, input.captures)) {
    const episode = resolveAccreditedClinicalEpisodeId(patient);
    if (!episode || !episodes.has(episode)) continue;
    const identity = cudyrTypedIdentity(patient);
    if (!identity) continue;
    const identities = byEpisode.get(episode) || new Set<string>();
    identities.add(identity);
    byEpisode.set(episode, identities);
  }
  return byEpisode;
};

/** A former document may confirm the very same positive application. A blank or a different
 * category keeps its own evidence and cannot replace an episode's preserved result. */
export const matchesCorrectedEpisode = (
  pass: MonthlySourcePass,
  { patient, cell }: MonthlyCell,
  row: CudyrReportRow
) => {
  if (
    !row.documentManualOverride ||
    !row.evaluation ||
    !cell.category ||
    !isEloisaCudyr(row.evaluation.source) ||
    row.evaluation.category !== cell.category ||
    cudyrFullNameKey(patient.patientName) !== cudyrFullNameKey(row.patientName) ||
    cudyrApplicationSourceDate(row.evaluation.recordedAt) !== cell.sourceDate
  )
    return false;
  const identity = cudyrTypedIdentity({ rut: patient.document, patientName: patient.patientName });
  return Boolean(
    identity &&
    identity !== cudyrTypedIdentity(row) &&
    pass.archivedIdentities.get(row.clinicalEpisodeId)?.has(identity)
  );
};

/** A blank in another stay is not contrary evidence to this day's proven positive owner. */
export const blankBelongsToOtherStay = (
  { archive, repeatedLinks, cell }: MonthlyCell,
  candidates: CudyrReportRow[]
) => {
  const single = candidates.length === 1 ? candidates[0] : undefined;
  return Boolean(
    single &&
    archive.report.patients.some(
      other =>
        repeatedLinks.get(other.sourceRow) === single.clinicalEpisodeId &&
        other.days.some(day => day.sourceDate === cell.sourceDate && day.category)
    )
  );
};

/** ID-02: a repeated report identity resolves only through its own episode timeline. */
export const isResolvedRepeat = (
  { repeatedLinks, patient, cell }: MonthlyCell,
  candidates: CudyrReportRow[]
) => {
  const linkedEpisode = cell.category ? repeatedLinks.get(patient.sourceRow) : undefined;
  const single = candidates.length === 1 ? candidates[0] : undefined;
  return Boolean(linkedEpisode && single && single.clinicalEpisodeId === linkedEpisode);
};

/** CUD-10: a row whose recorded application belongs to another source day keeps its own evidence. */
export const keepsOtherDayApplication = (
  row: CudyrReportRow | undefined,
  cell: CudyrSupplementDay,
  matching: CudyrReportRow[]
) =>
  Boolean(
    row?.monthlyEvidence &&
    row.evaluation?.recordedAt &&
    row.monthlyEvidence.sourceDate !== cell.sourceDate &&
    !matching.length
  );
