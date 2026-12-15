import { cudyrDocumentKey } from '@/domain/cudyr/cudyrSourceIdentity';
import { createCudyrRecoveredRow } from './cudyrRecoveredRow';
import { createCudyrCaptureCheck, groupBy } from './cudyrArchiveCoverage';
import type { CudyrReportDataset, CudyrReportRow } from '@/types/domain/cudyrReport';
import type { CudyrSupplementDay } from '@/types/domain/cudyrSupplement';
import type { ArchivedCudyrSupplement } from './cudyrSupplementService';
import { previousCensusIsoDay } from '@/domain/evaluationScales/importedCudyr';
import { createCudyrIdentityResolver, cudyrOrderedIdentity } from './cudyrNameReconciliation';
import { resolveRepeatedMonthlyEpisodes } from './cudyrMonthlyEpisodeLink';
import {
  MONTHLY_REPORT_SOURCE,
  archivedIdentitiesForCorrections,
  blankBelongsToOtherStay,
  collectPositiveCells,
  cudyrApplicationSourceDate,
  dropUnreviewedLegacyScores,
  isAuthorizedCudyrAdminAdjustment,
  isCurrentMonthlyCell,
  isEloisaCudyr,
  isResolvedRepeat,
  keepsOtherDayApplication,
  matchesCorrectedEpisode,
  monthlyPatientIdentity,
  monthlySourceIsFinal,
  positiveCellKey,
  selectVerifiedArchives,
  type MonthlyCell,
  type MonthlyEvidence,
  type MonthlySourcePass,
} from './cudyrMonthlyCellMatching';

export {
  cudyrDocumentKey,
  cudyrNameKey,
  cudyrFullNameKey,
} from '@/domain/cudyr/cudyrSourceIdentity';
export {
  cudyrApplicationSourceDate,
  isAuthorizedCudyrAdminAdjustment,
  isEloisaCudyr,
  monthlySourceIsFinal,
};

/** CUD-08: a positive cell with no census row is kept, without inventing bed or eligibility. */
const monthlyRecoveredRow = (
  { archive, patient, cell }: MonthlyCell,
  date: string,
  ambiguous: boolean
): CudyrReportRow => ({
  ...createCudyrRecoveredRow(date, patient.patientName, patient.document),
  key: `monthly:${archive.id}:${patient.sourceRow}:${date}`,
  diagnosis: patient.diagnosis,
  identitySource: MONTHLY_REPORT_SOURCE,
  identitySourceDate: cell.sourceDate,
  service: patient.service,
  eligibilityReason:
    'Paciente recuperado de Eloísa: falta su contexto censal y de cama de este día.',
  contextSource: 'eloisa_monthly_report',
  cudyrStatus: 'registrado',
  warnings: [
    ambiguous
      ? 'Categoría oficial sin asociación clínica: identidad o turno ambiguo.'
      : 'Falta en el censo HHR de este día. No se presume cama ni elegibilidad.',
  ],
});

/**
 * ID-01/CUD-06: the census row a monthly cell belongs to, or none when the cell does not apply.
 * Ambiguous identities or shifts are flagged; a positive cell is then kept on a row of its own.
 */
const locateMonthlyCellRow = (pass: MonthlySourcePass, at: MonthlyCell) => {
  const { archive, who, cell } = at;
  const matches = (row: CudyrReportRow) =>
    pass.identity(row.rut, row.patientName) === who.id || matchesCorrectedEpisode(pass, at, row);
  // CUD-06/CUD-10: an original application time wins over the date-only night-shift rule.
  // An earlier cell may have replaced an unverified evaluation and cleared its time.
  const matching = (pass.byApplicationDay.get(cell.sourceDate) ?? []).filter(
    row => row.evaluation?.recordedAt && matches(row)
  );
  const match = matching.length === 1 ? matching[0] : undefined;
  const date = match?.date ?? previousCensusIsoDay(cell.sourceDate);
  const { from, to } = pass.input;
  if (date < from || date > to || !monthlySourceIsFinal(archive, date, pass.now)) return undefined;
  const dailyRows = pass.byCensusDay.get(date) ?? [];
  const candidates = dailyRows.filter(matches);
  if (!cell.category && who.duplicated && blankBelongsToOtherStay(at, candidates)) return undefined;
  const resolvedRepeat = isResolvedRepeat(at, candidates);
  const ambiguous =
    (who.duplicated && !resolvedRepeat) ||
    candidates.length > 1 ||
    matching.length > 1 ||
    (!cell.category && who.absenceAmbiguous);
  // Only an unambiguous link can retain a previous receipt. Unlinked positives
  // still use one representative per identity/day and remain subject to review.
  if (
    cell.category &&
    !isCurrentMonthlyCell(pass, at) &&
    (ambiguous || !candidates[0]?.clinicalEpisodeId)
  )
    return undefined;
  if (ambiguous) {
    for (const r of candidates)
      r.warnings.push('Informe mensual: identidad o turno ambiguo; requiere cotejo.');
    if (!cell.category) return undefined;
  }
  let row = ambiguous ? undefined : candidates[0];
  if (keepsOtherDayApplication(row, cell, matching)) return undefined;
  if (!row && !cell.category) return undefined;
  if (!row) {
    row = monthlyRecoveredRow(at, date, ambiguous);
    dailyRows.push(row);
    pass.byCensusDay.set(date, dailyRows);
    pass.rows.push(row);
  }
  return { row, resolvedRepeat, documentCorrection: matchesCorrectedEpisode(pass, at, row) };
};

/** SRC-02: where the cell came from, and how its report identity was matched to the census. */
const monthlyCellEvidence = (
  { archive, patient, cell }: MonthlyCell,
  row: CudyrReportRow,
  resolvedRepeat: boolean,
  documentCorrection: boolean
): MonthlyEvidence => ({
  reportId: archive.id,
  sourceDate: cell.sourceDate,
  checkedAt: archive.capture!.observedAt,
  state: cell.category ? 'found' : 'absent',
  sourceRow: patient.sourceRow,
  ...(resolvedRepeat ? { linkMethod: 'episode_timeline' as const } : {}),
  ...(documentCorrection
    ? {
        identityMatch: 'episode_document_correction' as const,
        sourcePatientName: patient.patientName,
      }
    : cudyrOrderedIdentity(row.rut, row.patientName) !==
        cudyrOrderedIdentity(patient.document, patient.patientName)
      ? {
          identityMatch: 'census_name_normalization' as const,
          sourcePatientName: patient.patientName,
        }
      : {}),
});

/** CUD-01: a reviewed contingency remains authoritative; source evidence stays visible separately. */
const keepAuthorizedAdjustment = (row: CudyrReportRow, cell: CudyrSupplementDay) => {
  if (cell.category && cell.category !== row.evaluation?.category) {
    const warning =
      'Eloísa difiere del ajuste administrativo; se conserva la excepción autorizada.';
    if (!row.warnings.includes(warning)) row.warnings.push(warning);
  }
  row.cudyrStatus = 'registrado';
};

/** CUD-08/CUD-11: the final report category; differing final reports leave the day for review. */
const applyMonthlyCategory = (
  pass: MonthlySourcePass,
  { archive, patient, cell }: MonthlyCell,
  category: string,
  row: CudyrReportRow,
  evidence: MonthlyEvidence
) => {
  if (
    !row.clinicalEpisodeId &&
    (pass.positiveCategories.get(positiveCellKey(pass.identity, patient, cell))?.size || 0) > 1
  ) {
    evidence.state = 'conflict';
    row.warnings.push(
      'Los informes finales de Eloísa contienen categorías diferentes para este día; se muestra la más reciente y requiere cotejo.'
    );
  }
  const prior = row.evaluation;
  // Keep richer metadata only when it describes the same category/application date.
  const compatible =
    prior?.category === category &&
    (!prior.recordedAt || cudyrApplicationSourceDate(prior.recordedAt) === cell.sourceDate);
  if (prior && !compatible)
    row.warnings.push(
      `Categoría actualizada desde el informe final de Eloísa (${prior.category} → ${category}).`
    );
  row.evaluation = compatible
    ? prior
    : {
        category,
        source: MONTHLY_REPORT_SOURCE,
        recordedAt: '',
        sourceEvaluationId: '',
        author: '',
        authorId: '',
        authorRole: '',
        metadataWarning: 'Informe mensual: autor y hora no informados.',
      };
  row.cudyrStatus = evidence.state === 'conflict' ? 'por_revisar' : 'registrado';
  row.evaluationCount = Math.max(row.evaluationCount, 1);
  if (!compatible || !row.evaluationCapturedAt)
    row.evaluationCapturedAt = archive.capture!.observedAt;
};

/** CUD-07/CUD-08: record one monthly cell on its row: found, contradicted, or not registered. */
const recordMonthlyCell = (
  pass: MonthlySourcePass,
  at: MonthlyCell,
  row: CudyrReportRow,
  resolvedRepeat: boolean,
  documentCorrection: boolean
) => {
  const { archive, cell } = at;
  const prior = row.evaluation;
  if (
    prior &&
    row.clinicalEpisodeId &&
    isEloisaCudyr(prior.source) &&
    pass.hasCompleteCapture(row)
  ) {
    // A later workbook can fill other nights, never rewrite a confirmed application.
    if (
      prior.category !== cell.category ||
      (prior.recordedAt && cudyrApplicationSourceDate(prior.recordedAt) !== cell.sourceDate)
    ) {
      const warning =
        'El informe posterior difiere del resultado verificado. Se conserva la aplicación original de Eloísa.';
      if (!row.warnings.includes(warning)) row.warnings.push(warning);
      return;
    }
    if (row.monthlyEvidence?.state === 'found') return;
  }
  if (
    cell.category &&
    pass.latest.get(archive.month)?.id !== archive.id &&
    isCurrentMonthlyCell(pass, at)
  )
    row.warnings.push(
      'Resultado oficial conservado de un informe anterior. La versión posterior no aporta categoría para esta identidad y día.'
    );
  const evidence = monthlyCellEvidence(at, row, resolvedRepeat, documentCorrection);
  row.monthlyEvidence = evidence;
  if (isAuthorizedCudyrAdminAdjustment(row.evaluation)) keepAuthorizedAdjustment(row, cell);
  else if (cell.category) applyMonthlyCategory(pass, at, cell.category, row, evidence);
  else if (row.evaluation) {
    // A positive original Eloísa application is still evidence; flag contradictory source cells.
    evidence.state = 'conflict';
    row.warnings.push(
      'El informe mensual no muestra la aplicación de Eloísa ya guardada; requiere cotejo.'
    );
  } else row.cudyrStatus = 'sin_registro_observado';
};

/** Rebuildable official-source projection: no invented author, time, bed, or clinical episode. */
export const applyCudyrMonthlySources = (
  input: CudyrReportDataset,
  archives: ArchivedCudyrSupplement[]
): CudyrReportDataset => {
  const now = new Date(input.generatedAt);
  const rows = input.rows.map(r => ({ ...r, warnings: [...r.warnings] }));
  // Eloísa results and justified administrative exceptions contribute. Unreviewed legacy scores do not.
  dropUnreviewedLegacyScores(rows);
  const { verified, latest } = selectVerifiedArchives(archives, now);
  const finish = (): CudyrReportDataset => ({
    ...input,
    rows: rows.sort(
      (a, b) =>
        a.date.localeCompare(b.date) || a.bedId.localeCompare(b.bedId) || a.key.localeCompare(b.key)
    ),
  });
  if (!verified.length) return finish();

  const identity = createCudyrIdentityResolver(
    input,
    verified.map(a => a.report)
  );
  const pass: MonthlySourcePass = {
    hasCompleteCapture: createCudyrCaptureCheck(input.captures ?? [], now),
    input,
    now,
    rows,
    byDocument: groupBy(input.rows, row => cudyrDocumentKey(row.rut)),
    byCensusDay: groupBy(rows, row => row.date),
    byApplicationDay: groupBy(
      rows,
      row => cudyrApplicationSourceDate(row.evaluation?.recordedAt) ?? ''
    ),
    identity,
    latest,
    archivedIdentities: archivedIdentitiesForCorrections(input),
    ...collectPositiveCells(verified, identity, now),
  };
  // A delayed import of an older file must not precede a receipt already stored by HHR.
  verified.sort(
    (a, b) => Date.parse(a.importedAt) - Date.parse(b.importedAt) || a.id.localeCompare(b.id)
  );
  for (const archive of verified) {
    const { links: repeatedLinks, groups } = resolveRepeatedMonthlyEpisodes(
      input,
      archive.report,
      identity
    );
    for (const patient of archive.report.patients) {
      const who = monthlyPatientIdentity(pass, groups, patient);
      for (const cell of patient.days) {
        const at: MonthlyCell = { archive, repeatedLinks, patient, who, cell };
        if (!cell.category && !isCurrentMonthlyCell(pass, at)) continue;
        const located = locateMonthlyCellRow(pass, at);
        if (located)
          recordMonthlyCell(
            pass,
            at,
            located.row,
            located.resolvedRepeat,
            located.documentCorrection
          );
      }
    }
  }
  return finish();
};
