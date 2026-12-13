import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import type { CapturedCudyrMonthlyReport } from '@/services/cudyr/cudyrMonthlyReportCapture';
import {
  cudyrDocumentKey,
  cudyrFullNameKey,
  cudyrIdentity,
  cudyrNameKey,
} from '@/domain/cudyr/cudyrSourceIdentity';
import { buildImportedCudyr } from '@/domain/evaluationScales/importedCudyr';
import {
  CUDYR_DOCUMENTARY_SOURCE,
  hasAcceptedCudyr,
  hasUniqueDocumentaryCudyrIdentity,
  isProtectedCudyrDay,
  type DocumentaryCudyr,
} from '@/features/rayen-import/domain/documentaryCudyr';
import { resolveCudyrPendingStatus } from '@/domain/cudyr/cudyrPending';
import { cudyrModality } from '@/domain/cudyr/cudyrModality';
import { isCudyrPatientEligible } from '@/domain/cudyr/cudyrEligibility';
import { isValidRut } from '@/utils/rutUtils';
import { getNextDay, normalizeDateOnly } from '@/utils/clinicalDayUtils';
import type { CudyrCategoryInput } from '@/domain/evaluationScales/importedCudyr';

const patients = (record: DailyRecord): PatientData[] =>
  Object.values(record.beds).flatMap(p => (p.clinicalCrib ? [p, p.clinicalCrib] : [p]));

const recoveryCandidates = (record: DailyRecord) =>
  Object.entries(record.beds).flatMap(([bedId, patient]) => {
    const candidates: {
      patient: PatientData;
      bedId: string;
      section: 'census' | 'crib';
    }[] = [{ patient, bedId, section: 'census' }];
    if (patient.clinicalCrib)
      candidates.push({ patient: patient.clinicalCrib, bedId, section: 'crib' });
    return candidates;
  });

const hasDocumentaryIdentity = (patient: PatientData): boolean =>
  patient.documentType === 'RUT' &&
  isValidRut(patient.rut) &&
  Boolean(patient.patientName.trim()) &&
  !patient.neonatalMaternalRut &&
  patient.identityStatus !== 'provisional';

/** A passport is compared only with the same passport, never as a RUN (ID-01). */
const isPassportDocument = (patient: PatientData): boolean =>
  patient.documentType === 'Pasaporte' &&
  Boolean(cudyrDocumentKey(patient.rut)) &&
  !isValidRut(patient.rut) &&
  Boolean(patient.patientName.trim()) &&
  !patient.neonatalMaternalRut &&
  patient.identityStatus !== 'provisional';

export interface DailyCudyrGap {
  clinicalEpisodeId: string;
  date: string;
  patient: PatientData;
  sourceDate: string;
}

/** Only two existing census days; neither an absent live episode nor a blank XLS is a discharge. */
export const planDailyCudyrGaps = (
  records: readonly DailyRecord[],
  episodeIds: readonly string[],
  source: { map: ReadonlyMap<string, CudyrCategoryInput>; historyAvailable: boolean },
  now: Date,
  selectedDate = records[0]?.date
): DailyCudyrGap[] =>
  records.flatMap(record => {
    if (
      isProtectedCudyrDay(record) ||
      resolveCudyrPendingStatus(record.date, now).phase !== 'overdue'
    )
      return [];
    return recoveryCandidates(record).flatMap(({ patient, bedId, section }) => {
      const modality = cudyrModality({ ...patient, bedId, section });
      if (
        (modality === 'cuna' || modality === 'cma' || modality === 'uea') &&
        !hasDocumentaryIdentity(patient)
      )
        return [];
      const id = patient.clinicalEpisodeId;
      const live = id ? source.map.get(id) : undefined;
      return id &&
        episodeIds.includes(id) &&
        !hasAcceptedCudyr(patient) &&
        !(
          live &&
          (record.date === selectedDate ||
            (source.historyAvailable && live.source === 'gestion_camas')) &&
          buildImportedCudyr(live, record.date)
        )
        ? [
            {
              clinicalEpisodeId: id,
              date: record.date,
              patient,
              sourceDate: getNextDay(record.date),
            },
          ]
        : [];
    });
  });

export type DailyCudyrGapResolution =
  | { kind: 'recovered'; cudyr: DocumentaryCudyr }
  | { kind: 'attribution_unreliable' }
  | { kind: 'documentary_inconclusive' }
  // CUD-07: no record was expected, so a blank report is the answer rather than a missing one.
  | { kind: 'not_applicable' }
  // CUD-07: the closed night's report answered for others, not for this patient. Nothing failed:
  // the CUDYR views show it as «Sin registro», and that is where a person can act on it.
  | { kind: 'not_recorded' };

const NEONATAL_NAME_PREFIX = /^(?:R\.?\s*N\.?|RECIEN\s+NACID[OA])(?:\s|$)/;
const NAME_FILLER_TOKENS = new Set(['DE', 'DEL', 'LA', 'LAS', 'LO', 'LOS', 'Y']);

const isNeonatalName = (name: string): boolean => NEONATAL_NAME_PREFIX.test(cudyrNameKey(name));

const significantNameTokens = (name: string): Set<string> =>
  new Set(
    cudyrNameKey(name)
      .replace(NEONATAL_NAME_PREFIX, '')
      .split(/[^A-Z0-9Ñ]+/)
      .filter(token => token.length >= 2 && !NAME_FILLER_TOKENS.has(token))
  );

/**
 * In Eloísa's monthly CUDYR report, a newborn without its own RUN appears under the mother's RUN
 * as a separate «RN ...» row. Exclude that sibling newborn row only when the target is not a
 * newborn and the row carries an RN prefix sharing at least one maternal name/surname token.
 */
const isAssociatedNewbornDocumentaryRow = (rowName: string, motherName: string): boolean => {
  if (isNeonatalName(motherName) || !isNeonatalName(rowName)) return false;
  const motherTokens = significantNameTokens(motherName);
  const newbornTokens = significantNameTokens(rowName);
  return [...newbornTokens].some(token => motherTokens.has(token));
};

const hasKnownReadmission = (records: readonly DailyRecord[], patient: PatientData): boolean =>
  records.some(record =>
    patients(record).some(
      other =>
        cudyrDocumentKey(other.rut) === cudyrDocumentKey(patient.rut) &&
        other.clinicalEpisodeId !== patient.clinicalEpisodeId
    )
  );

/** No name-only, bed, maternal-document or duplicate-episode attribution. Blank means unknown. */
export const recoverDailyCudyrGap = (
  gap: DailyCudyrGap,
  records: readonly DailyRecord[],
  source: CapturedCudyrMonthlyReport
): DailyCudyrGapResolution => {
  const { patient, sourceDate } = gap;
  // Only a recorded admission can prove the short stay; a missing date stays inconclusive.
  const withoutCategory = (): DailyCudyrGapResolution => {
    if (!normalizeDateOnly(patient.admissionDate)) return { kind: 'documentary_inconclusive' };
    if (!isCudyrPatientEligible(gap.date, patient)) return { kind: 'not_applicable' };
    // A report with no category at all for that morning may simply not be complete yet.
    const reportAnswersThatDay = source.report.patients.some(row =>
      row.days.some(day => day.sourceDate === sourceDate && day.state === 'category')
    );
    return reportAnswersThatDay ? { kind: 'not_recorded' } : { kind: 'documentary_inconclusive' };
  };
  if (
    records.some(
      record =>
        patients(record).filter(p => p.clinicalEpisodeId === patient.clinicalEpisodeId).length > 1
    )
  )
    return { kind: 'attribution_unreliable' };
  const passport = isPassportDocument(patient);
  if (
    patient.clinicalEpisodeId !== gap.clinicalEpisodeId ||
    (!hasDocumentaryIdentity(patient) && !passport)
  )
    return { kind: 'attribution_unreliable' };
  if (source.report.month !== sourceDate.slice(0, 7)) return { kind: 'documentary_inconclusive' };
  const document = cudyrDocumentKey(patient.rut);
  const identity = cudyrIdentity(patient.rut, patient.patientName);
  if (passport) {
    // A passport never receives a documentary category, but its own blank night still answers
    // that nobody recorded it (CUD-07), so it does not keep every sync partial.
    // A missing row may sit under another identifier, so only the same passport and name answer.
    const rows = source.report.patients.filter(p => cudyrDocumentKey(p.document) === document);
    const [row] = rows;
    if (!row || rows.length > 1 || cudyrIdentity(row.document, row.patientName) !== identity)
      return { kind: 'attribution_unreliable' };
    const categorizedThatMorning = (candidate: typeof row) =>
      candidate.days.some(d => d.sourceDate === sourceDate && d.state === 'category');
    // The same person may also appear under another identifier: a categorized row with the same
    // name or clinical record contradicts «nobody recorded it».
    const name = cudyrFullNameKey(patient.patientName);
    const contradicted = source.report.patients.some(
      other =>
        other !== row &&
        (cudyrFullNameKey(other.patientName) === name ||
          (Boolean(row.clinicalRecord.trim()) &&
            other.clinicalRecord.trim() === row.clinicalRecord.trim())) &&
        categorizedThatMorning(other)
    );
    return categorizedThatMorning(row) || contradicted
      ? { kind: 'attribution_unreliable' }
      : withoutCategory();
  }
  if (
    !hasUniqueDocumentaryCudyrIdentity(
      records.filter(record => record.date === gap.date || record.date === sourceDate),
      patient,
      gap.date
    )
  )
    return { kind: 'attribution_unreliable' };
  // A repeated documentary row may represent a readmission; do not pick the latest/first row.
  const sameDocumentRows = source.report.patients.filter(
    p => cudyrDocumentKey(p.document) === document
  );
  if (sameDocumentRows.length === 0) return withoutCategory();
  const rows = sameDocumentRows.filter(
    row => cudyrIdentity(row.document, row.patientName) === identity
  );
  const nonMatchingRows = sameDocumentRows.filter(
    row => cudyrIdentity(row.document, row.patientName) !== identity
  );
  if (
    nonMatchingRows.some(
      row => !isAssociatedNewbornDocumentaryRow(row.patientName, patient.patientName)
    )
  )
    return { kind: 'attribution_unreliable' };
  if (rows.length === 0) return withoutCategory();
  // A readmission may repeat the row. With one episode that night, only one row can answer for it.
  const answering = rows.filter(row =>
    row.days.some(d => d.sourceDate === sourceDate && d.state === 'category')
  );
  if (rows.length > 1 && !hasKnownReadmission(records, patient))
    return { kind: 'attribution_unreliable' };
  if (answering.length > 1) return { kind: 'attribution_unreliable' };
  const row = answering[0] ?? rows[0];
  if (!row) return withoutCategory();
  const cells = row.days.filter(d => d.sourceDate === sourceDate);
  const cell = cells.length === 1 ? cells[0] : undefined;
  const category = cell?.category;
  if (!cell || !category || cell.state !== 'category' || !/^[A-D][1-3]$/.test(category))
    return withoutCategory();
  return {
    kind: 'recovered',
    cudyr: {
      category,
      recordedDate: gap.date,
      source: CUDYR_DOCUMENTARY_SOURCE,
      documentaryEvidence: {
        reportId: source.reportId,
        sourceRow: row.sourceRow,
        sourceDate,
        clinicalEpisodeId: gap.clinicalEpisodeId,
        document: patient.rut,
        patientName: patient.patientName,
        documentType: 'RUT',
      },
    },
  };
};
