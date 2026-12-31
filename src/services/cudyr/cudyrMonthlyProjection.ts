import { cudyrDocumentKey } from '@/domain/cudyr/cudyrSourceIdentity';
import { createCudyrRecoveredRow } from './cudyrRecoveredRow';
import { createCudyrCaptureCheck, groupBy } from './cudyrArchiveCoverage';
import type { CudyrReportDataset, CudyrReportRow } from '@/types/domain/cudyrReport';
import type { ArchivedCudyrSupplement } from './cudyrSupplementService';
import { previousCensusIsoDay } from '@/domain/evaluationScales/importedCudyr';
import { createCudyrIdentityResolver, cudyrOrderedIdentity } from './cudyrNameReconciliation';
import { resolveRepeatedMonthlyEpisodes } from './cudyrMonthlyEpisodeLink';
import {
  isNewbornReportRow,
  isNewbornSupplementPatient,
  locateProvisionalNewbornMatch,
  newbornRowMatchesSupplementPatient,
  type CudyrNeonatalContextMap,
} from './cudyrNeonatalIdentity';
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

const pushUniqueWarning = (row: CudyrReportRow, warning: string) => {
  if (!row.warnings.includes(warning)) row.warnings.push(warning);
};

const hasForeignAnnulledApplication = (
  pass: MonthlySourcePass,
  clinicalEpisodeId: string | undefined,
  sourceDate: string,
  targetCensusDate: string
): boolean => {
  if (!clinicalEpisodeId) return false;
  const censusDates = pass.annulledDatesByEpisode.get(clinicalEpisodeId)?.get(sourceDate);
  if (!censusDates || censusDates.size === 0) return false;
  return [...censusDates].some(censusDate => censusDate !== targetCensusDate);
};
/** Idempotent creation/reuse of an unlinked monthly-report row across repeated projections. */
const upsertRecoveredRow = (
  pass: MonthlySourcePass,
  at: MonthlyCell,
  date: string,
  ambiguous: boolean
): CudyrReportRow => {
  const dailyRows = pass.byCensusDay.get(date) ?? [];
  const recoveredKey = `monthly:${at.archive.id}:${at.patient.sourceRow}:${date}`;
  const existing = dailyRows.find(
    r => r.contextSource === 'eloisa_monthly_report' && r.key === recoveredKey
  );
  if (existing) return existing;
  const created = monthlyRecoveredRow(at, date, ambiguous);
  dailyRows.push(created);
  pass.byCensusDay.set(date, dailyRows);
  pass.rows.push(created);
  return created;
};

/**
 * ID-01/CUD-06: the census row a monthly cell belongs to, or none when the cell does not apply.
 * Ambiguous identities or shifts are flagged; a positive cell is then kept on a row of its own.
 */
const locateMonthlyCellRow = (pass: MonthlySourcePass, at: MonthlyCell) => {
  const { archive, who, cell } = at;
  const exactMatches = (row: CudyrReportRow, sourcePatient = at.patient) => {
    const hasDocs =
      Boolean(cudyrDocumentKey(sourcePatient.document)) && Boolean(cudyrDocumentKey(row.rut));
    return (
      (hasDocs &&
        pass.identity(row.rut, row.patientName) ===
          pass.identity(sourcePatient.document, sourcePatient.patientName)) ||
      (sourcePatient === at.patient && matchesCorrectedEpisode(pass, at, row))
    );
  };
  const matches = (row: CudyrReportRow) => exactMatches(row, at.patient);

  const { from, to } = pass.input;
  const dateAllowed = (candidateDate: string) =>
    candidateDate >= from &&
    candidateDate <= to &&
    monthlySourceIsFinal(archive, candidateDate, pass.now);

  // If an earlier archive already bound this exact Excel sourceDate to an episode row
  // (e.g. via recordedAt, which was subsequently cleared on category replacement), route later
  // archives to that same row instead of falling back to previousCensusIsoDay and double-counting.
  if (cell.category) {
    const claimed = pass.rows.filter(
      row =>
        row.contextSource !== 'eloisa_monthly_report' &&
        Boolean(row.clinicalEpisodeId) &&
        row.monthlyEvidence?.sourceDate === cell.sourceDate &&
        (matches(row) ||
          newbornRowMatchesSupplementPatient(
            row,
            at.patient,
            pass.input.rows,
            pass.neonatalContexts
          ))
    );
    if (claimed.length === 1) {
      const target = claimed[0]!;
      if (!dateAllowed(target.date)) return undefined;
      const isNewbornTarget =
        isNewbornSupplementPatient(at.patient) || isNewbornReportRow(target, pass.neonatalContexts);
      if (isNewbornTarget) {
        const check = locateProvisionalNewbornMatch({
          dailyRows: pass.byCensusDay.get(target.date) ?? [],
          archivePatients: archive.report.patients,
          patient: at.patient,
          allRows: pass.input.rows,
          contexts: pass.neonatalContexts,
          exactMatchesRow: exactMatches,
        });
        if (check.status === 'ambiguous') {
          for (const r of check.candidates)
            pushUniqueWarning(r, 'Informe mensual: identidad o turno ambiguo; requiere cotejo.');
          if (!isCurrentMonthlyCell(pass, at)) return undefined;
          return {
            row: upsertRecoveredRow(pass, at, target.date, true),
            resolvedRepeat: false,
            documentCorrection: false,
            neonatalProvisional: false,
          };
        }
      }
      return {
        row: target,
        resolvedRepeat: false,
        documentCorrection: matchesCorrectedEpisode(pass, at, target),
        neonatalProvisional: !matches(target),
      };
    }
    if (claimed.length > 1) {
      const fallbackDate = previousCensusIsoDay(cell.sourceDate);
      if (!dateAllowed(fallbackDate)) return undefined;
      for (const r of claimed)
        pushUniqueWarning(r, 'Informe mensual: identidad o turno ambiguo; requiere cotejo.');
      if (!isCurrentMonthlyCell(pass, at)) return undefined;
      return {
        row: upsertRecoveredRow(pass, at, fallbackDate, true),
        resolvedRepeat: false,
        documentCorrection: false,
        neonatalProvisional: false,
      };
    }
  }

  // CUD-06/CUD-10: an original application time wins over the date-only night-shift rule.
  // An earlier cell may have replaced an unverified evaluation and cleared its time.
  // Also include rows with annulled/conflicting observations on cell.sourceDate so an annulled
  // evening observation cannot spill onto previousCensusIsoDay.
  const blockedTimedRows = cell.category
    ? (pass.blockedByApplicationDay.get(cell.sourceDate) ?? [])
    : [];
  const timedRows = [
    ...(pass.byApplicationDay.get(cell.sourceDate) ?? []).filter(row =>
      Boolean(row.evaluation?.recordedAt)
    ),
    ...blockedTimedRows,
  ];
  const matching = timedRows.filter(matches);
  const match = matching.length === 1 ? matching[0] : undefined;
  const date = match?.date ?? previousCensusIsoDay(cell.sourceDate);
  const dailyRows = pass.byCensusDay.get(date) ?? [];
  const candidates = dateAllowed(date) ? dailyRows.filter(matches) : [];

  const involvesNewborn =
    isNewbornSupplementPatient(at.patient) ||
    candidates.some(r => isNewbornReportRow(r, pass.neonatalContexts)) ||
    matching.some(r => isNewbornReportRow(r, pass.neonatalContexts));

  // Neonatal matching is strictly positive-only: never infer neonatal absence from empty cells.
  if (!cell.category && involvesNewborn) return undefined;

  // Whenever a newborn is involved (even if one twin carries an exact maternal RUN match),
  // enforce bidirectional uniqueness across BOTH exact and provisional matches.
  if (cell.category && involvesNewborn) {
    const timedNewborn = locateProvisionalNewbornMatch({
      dailyRows: timedRows,
      archivePatients: archive.report.patients,
      patient: at.patient,
      allRows: pass.input.rows,
      contexts: pass.neonatalContexts,
      exactMatchesRow: exactMatches,
    });
    if (timedNewborn.status === 'matched' && timedNewborn.row) {
      if (!dateAllowed(timedNewborn.row.date)) return undefined;
      // Verify uniqueness against the FULL census day of timedNewborn.row, not just timedRows,
      // so a twin without a timed observation still triggers twin ambiguity.
      const fullDayCheck = locateProvisionalNewbornMatch({
        dailyRows: pass.byCensusDay.get(timedNewborn.row.date) ?? [],
        archivePatients: archive.report.patients,
        patient: at.patient,
        allRows: pass.input.rows,
        contexts: pass.neonatalContexts,
        exactMatchesRow: exactMatches,
      });
      if (fullDayCheck.status !== 'matched' || fullDayCheck.row?.key !== timedNewborn.row.key) {
        for (const r of fullDayCheck.candidates)
          pushUniqueWarning(r, 'Informe mensual: identidad o turno ambiguo; requiere cotejo.');
        if (!isCurrentMonthlyCell(pass, at)) return undefined;
        return {
          row: upsertRecoveredRow(pass, at, timedNewborn.row.date, true),
          resolvedRepeat: false,
          documentCorrection: false,
          neonatalProvisional: false,
        };
      }
      if (keepsOtherDayApplication(timedNewborn.row, cell, [timedNewborn.row])) return undefined;
      return {
        row: timedNewborn.row,
        resolvedRepeat: false,
        documentCorrection: matchesCorrectedEpisode(pass, at, timedNewborn.row),
        neonatalProvisional: !matches(timedNewborn.row),
      };
    }
    if (timedNewborn.status === 'ambiguous') {
      if (!dateAllowed(date)) return undefined;
      for (const r of timedNewborn.candidates)
        pushUniqueWarning(r, 'Informe mensual: identidad o turno ambiguo; requiere cotejo.');
      if (!isCurrentMonthlyCell(pass, at)) return undefined;
      return {
        row: upsertRecoveredRow(pass, at, date, true),
        resolvedRepeat: false,
        documentCorrection: false,
        neonatalProvisional: false,
      };
    }
    if (!dateAllowed(date)) return undefined;
    const dailyNewborn = locateProvisionalNewbornMatch({
      dailyRows,
      archivePatients: archive.report.patients,
      patient: at.patient,
      allRows: pass.input.rows,
      contexts: pass.neonatalContexts,
      exactMatchesRow: exactMatches,
    });
    if (dailyNewborn.status === 'matched' && dailyNewborn.row) {
      if (
        hasForeignAnnulledApplication(
          pass,
          dailyNewborn.row.clinicalEpisodeId,
          cell.sourceDate,
          date
        )
      )
        return undefined;
      if (keepsOtherDayApplication(dailyNewborn.row, cell, [])) return undefined;
      return {
        row: dailyNewborn.row,
        resolvedRepeat: false,
        documentCorrection: matchesCorrectedEpisode(pass, at, dailyNewborn.row),
        neonatalProvisional: !matches(dailyNewborn.row),
      };
    }
    if (dailyNewborn.status === 'ambiguous') {
      for (const r of dailyNewborn.candidates)
        pushUniqueWarning(r, 'Informe mensual: identidad o turno ambiguo; requiere cotejo.');
      if (!isCurrentMonthlyCell(pass, at)) return undefined;
      return {
        row: upsertRecoveredRow(pass, at, date, true),
        resolvedRepeat: false,
        documentCorrection: false,
        neonatalProvisional: false,
      };
    }
    // Never let an empty/punctuation-only newborn document bypass neonatal placeholder guards via fallback.
    if (!cudyrDocumentKey(at.patient.document)) {
      if (!isCurrentMonthlyCell(pass, at)) return undefined;
      return {
        row: upsertRecoveredRow(pass, at, date, false),
        resolvedRepeat: false,
        documentCorrection: false,
        neonatalProvisional: false,
      };
    }
  }

  if (!dateAllowed(date)) return undefined;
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
      pushUniqueWarning(r, 'Informe mensual: identidad o turno ambiguo; requiere cotejo.');
    if (!cell.category) return undefined;
  }
  let row = ambiguous ? undefined : candidates[0];
  if (
    cell.category &&
    row &&
    !matching.includes(row) &&
    hasForeignAnnulledApplication(pass, row.clinicalEpisodeId, cell.sourceDate, date)
  )
    return undefined;
  if (keepsOtherDayApplication(row, cell, matching)) return undefined;
  if (!row && !cell.category) return undefined;
  if (!row) {
    row = upsertRecoveredRow(pass, at, date, ambiguous);
  }
  return {
    row,
    resolvedRepeat,
    documentCorrection: matchesCorrectedEpisode(pass, at, row),
    neonatalProvisional: false,
  };
};

/** SRC-02: where the cell came from, and how its report identity was matched to the census. */
const monthlyCellEvidence = (
  { archive, patient, cell }: MonthlyCell,
  row: CudyrReportRow,
  resolvedRepeat: boolean,
  documentCorrection: boolean,
  neonatalProvisional: boolean
): MonthlyEvidence => ({
  reportId: archive.id,
  sourceDate: cell.sourceDate,
  checkedAt: archive.capture!.observedAt,
  state: cell.category ? 'found' : 'absent',
  sourceRow: patient.sourceRow,
  ...(resolvedRepeat ? { linkMethod: 'episode_timeline' as const } : {}),
  ...(neonatalProvisional
    ? {
        identityMatch: 'neonatal_provisional_match' as const,
        sourcePatientName: patient.patientName,
      }
    : documentCorrection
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

/** CUD-01: an outage contingency applies only when Eloísa has no record for the day. */
const keepAuthorizedAdjustment = (row: CudyrReportRow) => {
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
    pushUniqueWarning(
      row,
      'Los informes finales de Eloísa contienen categorías diferentes para este día; se muestra la más reciente y requiere cotejo.'
    );
  }
  const prior = row.evaluation;
  const replacingAdminContingency = isAuthorizedCudyrAdminAdjustment(prior);
  // Keep richer Eloísa metadata only when it describes the same category/application date.
  // Never preserve administrative outage provenance when Eloísa reports an official category.
  const compatible =
    !replacingAdminContingency &&
    prior?.category === category &&
    (!prior.recordedAt || cudyrApplicationSourceDate(prior.recordedAt) === cell.sourceDate);
  if (replacingAdminContingency && prior) {
    pushUniqueWarning(
      row,
      prior.category !== category
        ? `Resultado oficial de Eloísa (${category}) prevalece sobre el ajuste administrativo por contingencia (${prior.category}).`
        : `Resultado oficial de Eloísa (${category}) sustituye el ajuste administrativo por contingencia.`
    );
  } else if (prior && !compatible) {
    pushUniqueWarning(
      row,
      `Categoría actualizada desde el informe final de Eloísa (${prior.category} → ${category}).`
    );
  }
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
  documentCorrection: boolean,
  neonatalProvisional: boolean
) => {
  const { archive, cell } = at;
  const prior = row.evaluation;
  // Never let a monthly Excel cell resurrect an annulled (`isDeleted`) or conflicting observation.
  if (pass.blockedObservationRows.has(row.key)) {
    const evidence = monthlyCellEvidence(
      at,
      row,
      resolvedRepeat,
      documentCorrection,
      neonatalProvisional
    );
    if (cell.category || row.cudyrStatus === 'por_revisar') {
      evidence.state = 'conflict';
      row.monthlyEvidence = evidence;
      row.evaluation = null;
      row.cudyrStatus = 'por_revisar';
      if (cell.category) {
        pushUniqueWarning(
          row,
          'El informe mensual contiene una categoría que contradice una aplicación anulada o en conflicto en Eloísa; requiere revisión.'
        );
      }
      return;
    }
    row.monthlyEvidence = evidence;
    row.cudyrStatus = 'sin_registro_observado';
    return;
  }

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
      pushUniqueWarning(
        row,
        'El informe posterior difiere del resultado verificado. Se conserva la aplicación original de Eloísa.'
      );
      return;
    }
    if (row.monthlyEvidence?.state === 'found') return;
  }
  if (
    cell.category &&
    pass.latest.get(archive.month)?.id !== archive.id &&
    isCurrentMonthlyCell(pass, at)
  )
    pushUniqueWarning(
      row,
      'Resultado oficial conservado de un informe anterior. La versión posterior no aporta categoría para esta identidad y día.'
    );
  const evidence = monthlyCellEvidence(
    at,
    row,
    resolvedRepeat,
    documentCorrection,
    neonatalProvisional
  );
  row.monthlyEvidence = evidence;
  if (cell.category) applyMonthlyCategory(pass, at, cell.category, row, evidence);
  else if (isAuthorizedCudyrAdminAdjustment(row.evaluation)) keepAuthorizedAdjustment(row);
  else if (row.evaluation) {
    // A positive original Eloísa application is still evidence; flag contradictory source cells.
    evidence.state = 'conflict';
    pushUniqueWarning(
      row,
      'El informe mensual no muestra la aplicación de Eloísa ya guardada; requiere cotejo.'
    );
  } else row.cudyrStatus = 'sin_registro_observado';
};

/** Identify rows with annulled (`isDeleted`) or conflicting source observations before monthly projection. */
const collectBlockedObservationRows = (
  input: CudyrReportDataset,
  rows: CudyrReportRow[],
  extraObservations: CudyrReportDataset['observations'] = []
) => {
  const deletedByEpisodeDay = new Set<string>();
  const obsDatesByEpisodeDay = new Map<string, Set<string>>();
  const annulledDatesByEpisode = new Map<string, Map<string, Set<string>>>();
  for (const obs of [...(input.observations || []), ...extraObservations]) {
    const episode = obs.evaluation.clinicalEpisodeId;
    if (!episode) continue;
    const key = `${obs.censusDate}:${episode}`;
    const appDate = cudyrApplicationSourceDate(obs.evaluation.recordedAt);
    if (obs.evaluation.isDeleted) {
      deletedByEpisodeDay.add(key);
      if (appDate) {
        let byDate = annulledDatesByEpisode.get(episode);
        if (!byDate) {
          byDate = new Map();
          annulledDatesByEpisode.set(episode, byDate);
        }
        let censusDates = byDate.get(appDate);
        if (!censusDates) {
          censusDates = new Set();
          byDate.set(appDate, censusDates);
        }
        censusDates.add(obs.censusDate);
      }
    }
    if (appDate) {
      const dates = obsDatesByEpisodeDay.get(key) || new Set<string>();
      dates.add(appDate);
      obsDatesByEpisodeDay.set(key, dates);
    }
  }
  const blocked = new Set<string>();
  const blockedByApplicationDay = new Map<string, CudyrReportRow[]>();
  for (const row of rows) {
    if (!row.clinicalEpisodeId || row.evaluation !== null) continue;
    const episodeDay = `${row.date}:${row.clinicalEpisodeId}`;
    if (row.cudyrStatus === 'por_revisar' || deletedByEpisodeDay.has(episodeDay)) {
      blocked.add(row.key);
      for (const appDate of obsDatesByEpisodeDay.get(episodeDay) || []) {
        const list = blockedByApplicationDay.get(appDate) || [];
        list.push(row);
        blockedByApplicationDay.set(appDate, list);
      }
    }
  }
  return { blocked, blockedByApplicationDay, annulledDatesByEpisode };
};

/** Rebuildable official-source projection: no invented author, time, bed, or clinical episode. */
export const applyCudyrMonthlySources = (
  input: CudyrReportDataset,
  archives: ArchivedCudyrSupplement[],
  neonatalContexts?: CudyrNeonatalContextMap,
  extraObservations?: CudyrReportDataset['observations']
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
    verified.map(a => a.report),
    neonatalContexts
  );
  const {
    blocked: blockedObservationRows,
    blockedByApplicationDay,
    annulledDatesByEpisode,
  } = collectBlockedObservationRows(input, rows, extraObservations);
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
    blockedObservationRows,
    blockedByApplicationDay,
    annulledDatesByEpisode,
    neonatalContexts,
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
            located.documentCorrection,
            located.neonatalProvisional
          );
      }
    }
  }
  return finish();
};
