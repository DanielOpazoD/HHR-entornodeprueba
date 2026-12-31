import { cudyrDocumentKey, cudyrNameKey } from '@/domain/cudyr/cudyrSourceIdentity';
import { isNeonatalPlaceholderName } from '@/domain/patient/neonatalIdentityPrimitives';
import {
  cudyrApplicationSourceDate,
  monthlySourceIsFinal,
} from '@/services/cudyr/cudyrMonthlyProjection';
import { createCudyrIdentityResolver } from '@/services/cudyr/cudyrNameReconciliation';
import { newbornRowMatchesSupplementPatient } from '@/services/cudyr/cudyrNeonatalIdentity';
import type { CudyrReportDataset } from '@/types/domain/cudyrReport';
import type { ArchivedCudyrSupplement } from '@/services/cudyr/cudyrSupplementService';
import { compareCudyrMonth } from '../reconciliation/cudyrMonthlyComparison';
import { getNextDay } from '@/utils/clinicalDayUtils';

export interface CudyrMonthlyCheck {
  key: string;
  patientName: string;
  date: string;
  result: string;
  state: 'found' | 'empty' | 'incomplete';
  detail: string;
  needsReview: boolean;
}
/** Results are source statements, not new clinical observations or changes to eligibility. */
export const verifyCudyrMonthlySources = (
  data: CudyrReportDataset,
  sources: ArchivedCudyrSupplement[]
) => {
  const identity = createCudyrIdentityResolver(
    data,
    sources.map(s => s.report)
  );
  const nextDay = getNextDay(data.to);
  const checks: CudyrMonthlyCheck[] = [];
  const now = new Date(data.generatedAt);
  for (const archive of sources) {
    const report = archive.report;
    const finalDays = new Map<string, boolean>();
    const isFinal = (date: string) => {
      if (!finalDays.has(date)) finalDays.set(date, monthlySourceIsFinal(archive, date, now));
      return finalDays.get(date);
    };
    const comparison = new Map(
      compareCudyrMonth(data, report, undefined, identity).map(c => [c.key, c.status])
    );
    for (const patient of report.patients) {
      const id = identity(patient.document, patient.patientName);
      const doc = cudyrDocumentKey(patient.document);
      const shared = data.rows.some(
        r => cudyrDocumentKey(r.rut) === doc && identity(r.rut, r.patientName) !== id
      );
      const duplicated =
        report.patients.filter(p => identity(p.document, p.patientName) === id).length > 1;
      const matchesConfirmedProvisional = (
        r: CudyrReportDataset['rows'][number],
        p: ArchivedCudyrSupplement['report']['patients'][number],
        reportPatients: ArchivedCudyrSupplement['report']['patients']
      ) => {
        if (r.monthlyEvidence?.identityMatch !== 'neonatal_provisional_match') return false;
        if (newbornRowMatchesSupplementPatient(r, p, data.rows)) return true;
        // Generic placeholders (e.g. "RN") require non-empty document proof; never match "-" or "".
        if (isNeonatalPlaceholderName(p.patientName) && !cudyrDocumentKey(p.document)) {
          return false;
        }
        const recordedName = cudyrNameKey(r.monthlyEvidence.sourcePatientName || '');
        if (!recordedName || cudyrNameKey(p.patientName) !== recordedName) return false;
        return (
          reportPatients.filter(other => cudyrNameKey(other.patientName) === recordedName)
            .length === 1
        );
      };
      const own = data.rows.filter(
        r =>
          (Boolean(doc) &&
            Boolean(cudyrDocumentKey(r.rut)) &&
            identity(r.rut, r.patientName) === id) ||
          Boolean(
            (r.verifiedContext ||
              r.monthlyEvidence?.identityMatch === 'episode_document_correction' ||
              r.monthlyEvidence?.identityMatch === 'neonatal_provisional_match') &&
            ((r.monthlyEvidence?.reportId === archive.id &&
              r.monthlyEvidence.sourceRow === patient.sourceRow) ||
              matchesConfirmedProvisional(r, patient, report.patients))
          )
      );
      for (const day of patient.days) {
        // The next report is retained whole; only day 1 participates in this month's boundary check.
        if (
          !(day.sourceDate > data.from && day.sourceDate <= nextDay) &&
          !own.some(r => cudyrApplicationSourceDate(r.evaluation?.recordedAt) === day.sourceDate)
        )
          continue;
        const match = comparison.get(`category:${patient.sourceRow}:${day.sourceDay}`);
        // The workbook and row number may change when another night is filled.
        // Only compare an existing, uniquely attributed application. Never assign an episode here.
        const previous = own.filter(
          r =>
            r.monthlyEvidence?.state === 'found' &&
            r.monthlyEvidence.sourceDate === day.sourceDate &&
            r.monthlyEvidence.reportId !== archive.id
        );
        const linked = own.find(
          r =>
            r.monthlyEvidence?.reportId === archive.id &&
            r.monthlyEvidence.sourceDate === day.sourceDate &&
            (r.monthlyEvidence.sourceRow === undefined ||
              r.monthlyEvidence.sourceRow === patient.sourceRow) &&
            r.monthlyEvidence.state === 'found' &&
            r.clinicalEpisodeId
        );
        if (day.category) {
          const prior = previous.length === 1 ? previous[0] : undefined;
          const repeated =
            prior &&
            ((doc && !shared && !duplicated) ||
              prior.monthlyEvidence?.identityMatch === 'neonatal_provisional_match') &&
            prior.clinicalEpisodeId &&
            prior.evaluation?.category === day.category &&
            !own.some(
              other =>
                other !== prior &&
                (other.date === prior.date || other.monthlyEvidence?.sourceDate === day.sourceDate)
            ) &&
            isFinal(prior.date);
          const confirmed = Boolean(
            linked || repeated || (!previous.length && match === 'compatible')
          );
          checks.push({
            key: `${archive.id}:${patient.sourceRow}:${day.sourceDay}`,
            patientName: patient.patientName,
            date: day.sourceDate,
            result: day.category,
            state: 'found',
            needsReview: !confirmed,
            detail: confirmed
              ? 'Coincidencia con HHR; se conserva su turno.'
              : 'Categoría recuperada del informe; episodio o turno por cotejar.',
          });
          continue;
        }
        // Do not count blank cells outside the observed stay. No inferred episode from shared RN RUTs.
        const context = own.filter(
          r =>
            (getNextDay(r.date) === day.sourceDate && !r.monthlyEvidence) ||
            (r.monthlyEvidence?.reportId === archive.id &&
              r.monthlyEvidence.sourceDate === day.sourceDate &&
              r.monthlyEvidence.sourceRow === patient.sourceRow)
        );
        if (!context.length && !previous.length) continue;
        const singleContext = context.length === 1 ? context[0] : undefined;
        const reviewedLink =
          Boolean(singleContext) &&
          (singleContext?.verifiedContext ||
            singleContext?.monthlyEvidence?.linkMethod === 'episode_timeline') &&
          singleContext?.monthlyEvidence?.state === 'absent';
        const ambiguous =
          previous.length > 0 ||
          (!reviewedLink &&
            (context.some(r => r.monthlyEvidence?.state === 'conflict') ||
              !doc ||
              new Set(context.map(r => r.clinicalEpisodeId).filter(Boolean)).size !== 1 ||
              context.some(r => !r.clinicalEpisodeId) ||
              shared ||
              duplicated));
        checks.push({
          key: `${archive.id}:${patient.sourceRow}:${day.sourceDay}`,
          patientName: patient.patientName,
          date: day.sourceDate,
          result: day.originalValue || '—',
          state: ambiguous ? 'incomplete' : 'empty',
          needsReview: ambiguous,
          detail: previous.length
            ? 'El informe posterior está vacío. Se conserva la aplicación verificada en HHR.'
            : ambiguous
              ? 'Identidad o episodio sin resolver.'
              : 'No registrado para esta celda consultada; la elegibilidad determina si cuenta en el cumplimiento.',
        });
      }
    }
  }
  // Include census patients absent from the report: absence of the whole patient is not a negative cell.
  for (const row of data.rows) {
    if (
      row.monthlyEvidence &&
      row.monthlyEvidence.state !== 'conflict' &&
      sources.some(s => s.id === row.monthlyEvidence?.reportId)
    )
      continue;
    if (
      sources.some(
        s =>
          s.report.month ===
            (cudyrApplicationSourceDate(row.evaluation?.recordedAt) || getNextDay(row.date)).slice(
              0,
              7
            ) &&
          s.report.patients.some(
            p =>
              ((Boolean(cudyrDocumentKey(p.document)) &&
                Boolean(cudyrDocumentKey(row.rut)) &&
                identity(p.document, p.patientName) === identity(row.rut, row.patientName)) ||
                (row.monthlyEvidence?.identityMatch === 'neonatal_provisional_match' &&
                  (newbornRowMatchesSupplementPatient(row, p, data.rows) ||
                    (!(isNeonatalPlaceholderName(p.patientName) && !cudyrDocumentKey(p.document)) &&
                      Boolean(cudyrNameKey(row.monthlyEvidence.sourcePatientName || '')) &&
                      cudyrNameKey(p.patientName) ===
                        cudyrNameKey(row.monthlyEvidence.sourcePatientName || '') &&
                      s.report.patients.filter(
                        other =>
                          cudyrNameKey(other.patientName) ===
                          cudyrNameKey(row.monthlyEvidence?.sourcePatientName || '')
                      ).length === 1)))) &&
              p.days.some(
                d =>
                  d.sourceDate ===
                  (cudyrApplicationSourceDate(row.evaluation?.recordedAt) || getNextDay(row.date))
              )
          )
      )
    )
      continue;
    checks.push({
      key: `hhr:${row.key}`,
      patientName: row.patientName,
      date: row.date,
      result: row.evaluation?.category || '—',
      state: 'incomplete',
      needsReview: true,
      detail:
        'Sin fila identificada en el informe mensual. Se conserva el resultado HHR y su elegibilidad.',
    });
  }
  return {
    checks,
    censusVerified: data.coverage.filter(d => d.censusVerification?.state === 'verified').length,
    daysAvailable: data.coverage.filter(d => d.state === 'disponible').length,
    expectedDays: Number(data.to.slice(8)),
    censusIncomplete:
      data.issues.length > 0 ||
      new Set(data.coverage.filter(d => d.state === 'disponible').map(d => d.date)).size !==
        Number(data.to.slice(8)),
    unresolved: checks.filter(c => c.needsReview).length,
  };
};
