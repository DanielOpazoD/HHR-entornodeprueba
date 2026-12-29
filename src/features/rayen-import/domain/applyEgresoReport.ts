import { withCensusSummary } from './censusImportDiffFactory';
import { clinicalCribConflictBeds } from './clinicalCribConflictBeds';
import { CLINICAL_CRIB_PARENT_BEDS, mapRayenBed } from '../mapping/bedMapping';
import {
  isEloisaMedicoQuirurgicoService,
  NEONATAL_HOSPITALIZATION_BED_REVIEW_EVIDENCE,
} from '@/shared/census/neonatalHospitalizationPolicy';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import {
  CONFIRMED_HOSPITAL_DISCHARGE,
  type CensusImportDiff,
  type DischargeEntry,
  type PendingAdministrativeDischargeEntry,
} from '../contracts/censusImportDiff';
import type { EgresoReportRow, ReportEgreso } from '../contracts/egresoReport';
import {
  resolveReportedOccupant,
  reportRowStamp,
  createReportEpisodeMatcher,
  findPlannedBedByEpisode,
  firstKnownEpisode,
  findOccupiedBed,
  findOccupiedClinicalCrib,
  hasRecordedMovement,
  hasPlannedPatientIdentity,
  indexPrincipalBeds,
  reportEgresoFromRow,
  resolveActiveEpisode,
  resolveReportDischarge,
  selectReportRowsByEpisode,
  unchangedClinicalCribEpisodes,
} from './egresoReportPolicy';
import { mergeSyncablePatient } from './patientSyncPolicy';
import { resolveReleasedBedPlacements } from './resolveReleasedBedPlacements';
import {
  appendReportConflict,
  markReportChecked,
  pushUniqueConflict,
} from './egresoReportConflicts';
import { isSameDocument, isSameDocumentBeforeLetterRule, normalizeRut } from '@/utils/rutUtils';
import { selectEligibleEgresoRows, type PromotionCandidate } from './egresoReportEligibility';
import { dropRedundantUnverifiedReportConflicts } from './redundantReportRowConflicts';
import { buildClinicalCribPromotionCandidates } from './associatedClinicalCribDischarge';
import { hasIndependentClinicalCribOutcome } from './censusDischargeHistory';
import { finalizeDischargePlan } from './dischargePlanInvariants';
import { cribConflictBlocksDischarge, hasDifferentIncomingPrincipal } from './cribPromotionGuards';
import { isUnavailableForAdmission } from './censusReconciliationPredicates';
import { resolveReportBedId } from '../mapping/resolveReportBed';
import { isPavilionRecoveryLocation } from './pavilionRecoverySyncPolicy';
export { markEgresoReportUnavailable } from './egresoReportConflicts';
export const applyEgresoReport = (
  initial: CensusImportDiff,
  reportRows: EgresoReportRow[],
  record: DailyRecord
): CensusImportDiff => {
  const diff = markReportChecked(initial);
  const eligibleLocationRows = reportRows.filter(row => !isPavilionRecoveryLocation(row.bedLabel));
  if (eligibleLocationRows.length === 0) return diff;
  const {
    diff: eligibilityDiff,
    rows,
    sourceDocuments,
    occupied,
    occupiedCribs,
  } = selectEligibleEgresoRows(diff, eligibleLocationRows, record);
  let reviewed = eligibilityDiff;
  const byRun = selectReportRowsByEpisode(
    rows,
    key =>
      key.startsWith('episode:')
        ? key.slice(8)
        : resolveActiveEpisode(
            diff,
            key,
            findOccupiedBed(occupied, key)?.clinicalEpisodeId ??
              findOccupiedClinicalCrib(occupiedCribs, key)?.patient.clinicalEpisodeId
          ),
    sourceDocuments
  );
  // Check only rows selected for application, retaining the source document that eligibility
  // may have replaced with the matched occupant's document. The report routes still read a
  // document stored before the letter rule by its digits; such a match is reviewed, not applied.
  const blockedDocuments: string[] = [];
  // Only rows without an episode need this list, shared for the whole report.
  let plannedDocuments: (string | undefined)[] | undefined;
  for (const [key, row] of byRun) {
    if (row.encounterId?.trim()) continue;
    const document = sourceDocuments.get(row) ?? row.run;
    if (!normalizeRut(document)) continue;
    const current = resolveReportedOccupant(occupied, occupiedCribs, row.run, row.encounterId);
    const currentCrib = current ? undefined : findOccupiedClinicalCrib(occupiedCribs, row.run);
    const ambiguous = (candidate?: string) =>
      isSameDocumentBeforeLetterRule(candidate, document) && !isSameDocument(candidate, document);
    plannedDocuments ??= [
      ...diff.admissions.flatMap(entry => [entry.patient.rut, entry.patient.clinicalCrib?.rut]),
      ...diff.moves.map(entry => entry.rut),
      ...diff.updates
        .filter(entry => entry.changes.some(change => change.field === 'clinicalCrib'))
        .map(entry => entry.rut),
      ...diff.pendingAdministrativeDischarges.map(entry => entry.rut),
      ...diff.discharges.map(entry => entry.rut),
    ];
    if (!ambiguous(current?.rut ?? currentCrib?.patient.rut) && !plannedDocuments.some(ambiguous))
      continue;
    byRun.delete(key);
    blockedDocuments.push(document);
    reviewed = appendReportConflict(reviewed, {
      bedId: resolveReportBedId(row.bedLabel) || null,
      rut: document,
      patientName: row.patientName,
      reason: `El documento ${document} del informe de egresos coincide solo en sus dígitos con otro documento; se requiere revisión antes de aplicar el egreso.`,
    });
  }
  if (byRun.size === 0) return reviewed;
  const reportConfirmsEpisode = createReportEpisodeMatcher(byRun);
  const activeCribsByParent = buildClinicalCribPromotionCandidates(diff, occupiedCribs);
  const principalBedFor = indexPrincipalBeds(diff, occupied);
  const conflictedCribParents = clinicalCribConflictBeds(diff, record);
  const promotedCribs = new Map<string, PromotionCandidate>();
  const blockedPromotionCribParents = new Set<string>();
  const confirmsPatient = ({ patient, source }: PromotionCandidate) =>
    reportConfirmsEpisode(patient.rut, source?.encounterId ?? patient.clinicalEpisodeId);
  for (const reportRow of byRun.values()) {
    const document = reportRow.run;
    const reportedEpisode = String(reportRow.encounterId ?? '').trim();
    const exactPrincipal = findOccupiedBed(occupied, document, reportRow.encounterId);
    const exactPlannedBed = findPlannedBedByEpisode(diff, reportedEpisode);
    const parentBedId = exactPlannedBed ?? exactPrincipal?.bedId ?? principalBedFor(document);
    if (!parentBedId) continue;
    const crib = activeCribsByParent.get(parentBedId);
    if (!crib || conflictedCribParents.has(parentBedId)) continue;
    const identifiesParent =
      exactPrincipal?.clinicalEpisodeId === reportedEpisode ||
      exactPlannedBed === parentBedId ||
      (normalizeRut(document)
        ? isSameDocumentBeforeLetterRule(crib.principalRut, document)
        : exactPrincipal?.bedId === parentBedId);
    if (
      !identifiesParent ||
      (exactPrincipal && cribConflictBlocksDischarge(exactPrincipal, record, conflictedCribParents))
    )
      continue;
    const episode = resolveActiveEpisode(diff, document, exactPrincipal?.clinicalEpisodeId);
    if (!reportConfirmsEpisode(document, episode) || confirmsPatient(crib)) continue;
    if (hasDifferentIncomingPrincipal(diff, parentBedId, reportedEpisode, document)) {
      blockedPromotionCribParents.add(parentBedId);
      if (exactPrincipal?.bedId) blockedPromotionCribParents.add(exactPrincipal.bedId);
      continue;
    }
    promotedCribs.set(parentBedId, crib);
  }
  const promotedCribDocuments = [...promotedCribs.values()].map(crib => crib.patient.rut);
  const isPromotedCrib = (rut?: string): boolean =>
    promotedCribDocuments.some(document => isSameDocumentBeforeLetterRule(document, rut));
  const unchangedCribEpisodes = unchangedClinicalCribEpisodes(diff, occupiedCribs);
  const admissions = diff.admissions
    .filter(entry => !confirmsPatient(entry))
    .map(entry => {
      const crib = entry.patient.clinicalCrib;
      return reportConfirmsEpisode(crib?.rut, crib?.clinicalEpisodeId)
        ? { ...entry, patient: { ...entry.patient, clinicalCrib: undefined } }
        : entry;
    });
  for (const [bedId, crib] of promotedCribs) {
    const currentCrib = findOccupiedClinicalCrib(
      occupiedCribs,
      crib.patient.rut,
      crib.source?.encounterId,
      bedId
    )?.patient;
    const promotedPatient = currentCrib
      ? mergeSyncablePatient(currentCrib, crib.patient)
      : crib.patient;
    admissions.push({
      bedId,
      patient: {
        ...promotedPatient,
        bedId,
        bedMode: 'Cuna',
        hasCompanionCrib: false,
        clinicalCrib: undefined,
        clinicalEpisodeId: crib.patient.clinicalEpisodeId || promotedPatient.clinicalEpisodeId,
      },
      isCma: false,
      source: crib.source,
    });
  }
  const updates = diff.updates.flatMap(entry => {
    const isCribOnlyUpdate =
      entry.changes.length > 0 &&
      entry.changes.every(
        change => change.field === 'clinicalCrib' || change.field === 'hasCompanionCrib'
      );
    // Drop every pending update for a discharged principal (never leak maternal edits onto promoted RN).
    if (
      reportConfirmsEpisode(entry.patient?.rut ?? entry.rut, entry.patient?.clinicalEpisodeId) ||
      (!isCribOnlyUpdate && reportConfirmsEpisode(entry.rut, entry.source?.encounterId))
    ) {
      return [];
    }
    if (isCribOnlyUpdate && reportConfirmsEpisode(entry.rut, entry.source?.encounterId)) {
      return [];
    }
    const removesPromotedCrib =
      promotedCribs.has(entry.bedId) &&
      isPromotedCrib(entry.rut) &&
      entry.changes.some(change => change.field === 'clinicalCrib');
    return removesPromotedCrib ? [] : [entry];
  });
  // A confirmed egreso supersedes its provisional move so apply order cannot relocate it.
  const moves = diff.moves.filter(
    entry => !reportConfirmsEpisode(entry.rut, entry.source.encounterId)
  );
  const notReported = (entry: DischargeEntry | PendingAdministrativeDischargeEntry) =>
    !reportConfirmsEpisode(entry.rut, entry.encounterId ?? entry.source?.encounterId);
  const pendingAdministrativeDischarges = diff.pendingAdministrativeDischarges.filter(notReported);
  const conflicts = reviewed.conflicts.filter(entry => {
    if (blockedDocuments.some(document => isSameDocument(document, entry.rut))) return true;
    if (reportConfirmsEpisode(entry.rut, entry.source?.encounterId)) {
      const occupant = entry.bedId ? record.beds[entry.bedId] : undefined;
      const conflictedPatient = entry.scope === 'clinical-crib' ? occupant?.clinicalCrib : occupant;
      const identitylessOccupant =
        conflictedPatient?.patientName?.trim() &&
        !normalizeRut(conflictedPatient.rut) &&
        !conflictedPatient.clinicalEpisodeId;
      if (!identitylessOccupant) return false;
    }
    return !(
      entry.bedId !== null &&
      promotedCribs.has(entry.bedId) &&
      isPromotedCrib(entry.rut) &&
      entry.code === 'unconfirmed-principal-bed'
    );
  });
  const discharges = diff.discharges.filter(notReported);
  const reportEgresos: ReportEgreso[] = [];
  let overriddenUnchanged = 0;
  for (const cribEpisode of unchangedCribEpisodes) {
    const activeCrib = diff.activeClinicalCribs?.find(
      crib => crib.source.encounterId === cribEpisode
    );
    if (activeCrib && confirmsPatient(activeCrib)) overriddenUnchanged += 1;
  }
  byRun.forEach(row => {
    const reportedEpisode = String(row.encounterId ?? '').trim();
    const current = resolveReportedOccupant(occupied, occupiedCribs, row.run, row.encounterId);
    const currentCrib = current
      ? undefined
      : findOccupiedClinicalCrib(occupiedCribs, row.run, row.encounterId);
    const occupant = current ?? currentCrib?.patient;
    if (!occupant) {
      if (!hasRecordedMovement(record, row.run, row.encounterId))
        reportEgresos.push(reportEgresoFromRow(row));
      return;
    }
    const run = normalizeRut(row.run);
    const sameDocument = (rut?: string) =>
      Boolean(run) && isSameDocumentBeforeLetterRule(rut, row.run);
    const activeSnapshotCrib =
      currentCrib &&
      diff.activeClinicalCribs?.find(
        crib => crib.source.encounterId === reportedEpisode || sameDocument(crib.patient.rut)
      );
    const activeEpisode = current
      ? reportedEpisode === current.clinicalEpisodeId
        ? reportedEpisode
        : resolveActiveEpisode(diff, row.run, current.clinicalEpisodeId)
      : firstKnownEpisode(
          activeSnapshotCrib?.source.encounterId,
          activeSnapshotCrib?.patient.clinicalEpisodeId,
          occupant.clinicalEpisodeId
        );

    // A different confirmed episode can add history, but never release the occupied bed or crib.
    if (reportedEpisode && reportedEpisode !== activeEpisode) {
      if (!activeEpisode) {
        pushUniqueConflict(conflicts, {
          bedId: currentCrib?.parentBedId ?? occupant.bedId,
          rut: current ? row.run : occupant.rut,
          patientName: occupant.patientName,
          reason: `El egreso identifica un episodio (${reportedEpisode}), pero el episodio activo de ${current ? 'HHR' : 'la cuna'} quedó sin confirmar. Revisa el episodio antes de registrar el alta.`,
        });
      } else if (!hasRecordedMovement(record, row.run, reportedEpisode)) {
        reportEgresos.push(reportEgresoFromRow(row));
      }
      return;
    }
    if (current) {
      const blockedParents = new Set([...conflictedCribParents, ...blockedPromotionCribParents]);
      const cribBlock = cribConflictBlocksDischarge(current, record, blockedParents);
      if (cribBlock) {
        pushUniqueConflict(conflicts, cribBlock);
        return;
      }
      const promotionBedId =
        findPlannedBedByEpisode(diff, activeEpisode) ?? principalBedFor(row.run) ?? current.bedId;
      const promotedCrib = promotedCribs.get(promotionBedId);
      const dischargeResolution = resolveReportDischarge(row, current);
      const occupiedCrib = record.beds[current.bedId]?.clinicalCrib;
      if (
        occupiedCrib?.patientName?.trim() &&
        !promotedCrib &&
        !reportConfirmsEpisode(occupiedCrib.rut, occupiedCrib.clinicalEpisodeId) &&
        !hasIndependentClinicalCribOutcome(record, diff.reportEgresos, occupiedCrib) &&
        (dischargeResolution.kind !== 'alta' || dischargeResolution.status !== 'Vivo')
      ) {
        pushUniqueConflict(conflicts, {
          bedId: current.bedId,
          code: 'crib-conflict-blocks-discharge',
          rut: current.rut ?? '',
          patientName: current.patientName,
          reason: `El egreso (${dischargeResolution.kind}) de ${current.patientName} no se aplicó: la cuna de ${current.bedId} (${occupiedCrib.patientName}) sigue ocupada sin destino confirmado; resuélvelo y vuelve a sincronizar.`,
        });
        return;
      }
      // Confirmed departures stop contributing to the unchanged aggregate.
      if (!hasPlannedPatientIdentity(diff, row.run, activeEpisode)) overriddenUnchanged += 1;
      if (promotedCrib && unchangedCribEpisodes.has(promotedCrib.source?.encounterId ?? '')) {
        overriddenUnchanged += 1;
      }
      discharges.push({
        // The report label may already show a later physical placement. Application still targets
        // the currently occupied HHR bed; its confirmed provisional move was removed above.
        bedId: current.bedId,
        rut: record.beds[current.bedId]?.rut || row.run,
        patientName: current.patientName,
        ...dischargeResolution,
        reason: 'administrative-discharge',
        encounterId: row.encounterId ?? current.clinicalEpisodeId,
        expectedOccupant: {
          clinicalEpisodeId: current.clinicalEpisodeId,
          rut: current.rut ?? row.run,
          admissionDate: current.admissionDate,
          admissionTime: current.admissionTime,
        },
        verification: CONFIRMED_HOSPITAL_DISCHARGE,
        ...reportRowStamp(row),
      });
      return;
    }
    if (currentCrib) {
      const { parent, patient, parentBedId } = currentCrib;
      const parentEpisode = parent.clinicalEpisodeId?.trim();
      // Sin update si la madre ya sale en este plan (por una llamada anterior): un
      // update sobre una cama que la corrida desocupa se «salta» al aplicar y dejaba
      // la corrida «Parcial» sin motivo real.
      const parentLeaves =
        reportConfirmsEpisode(parent.rut, parent.clinicalEpisodeId) ||
        discharges.some(entry => entry.bedId === parentBedId);
      if (!parentLeaves) {
        const parentMove = diff.moves.find(
          entry =>
            entry.fromBedId === parentBedId ||
            (Boolean(parentEpisode) && entry.source?.encounterId === parentEpisode)
        );
        const targetBedId = parentMove?.toBedId ?? parentBedId;
        const source =
          diff.pendingAdministrativeDischarges.find(
            entry => entry.encounterId === reportedEpisode || sameDocument(entry.rut)
          )?.source ?? activeSnapshotCrib?.source;
        updates.push({
          bedId: targetBedId,
          rut: patient.rut,
          patientName: patient.patientName,
          changes: [{ field: 'clinicalCrib', from: patient, to: undefined }],
          patient: { ...parent, bedId: targetBedId },
          source,
        });
      }
      const encounterId = row.encounterId ?? patient.clinicalEpisodeId;
      if (hasRecordedMovement(record, row.run, encounterId)) return;
      reportEgresos.push({
        ...reportEgresoFromRow({ ...row, run: patient.rut || row.run, encounterId }),
        fromClinicalCrib: true,
      });
    }
  });
  const finalDischarges = finalizeDischargePlan({ ...diff, reportEgresos }, discharges, record);
  const releasedBeds = resolveReleasedBedPlacements(
    admissions,
    moves,
    discharges,
    dropRedundantUnverifiedReportConflicts(conflicts, finalDischarges, record, reportEgresos),
    bedId => !isUnavailableForAdmission(record.beds[bedId])
  );
  const promotedMoveBySource = new Map(
    releasedBeds.promotedMoves.map(move => [move.fromBedId, move])
  );
  const relocatedPendingDischarges = pendingAdministrativeDischarges.map(entry => {
    const move = promotedMoveBySource.get(entry.bedId);
    if (!move) return entry;
    const pendingEpisode = entry.encounterId ?? entry.source?.encounterId;
    const samePatient = pendingEpisode
      ? move.source.encounterId === pendingEpisode
      : isSameDocumentBeforeLetterRule(move.rut, entry.rut);
    return samePatient ? { ...entry, bedId: move.toBedId } : entry;
  });
  const relocatedUpdates = [
    ...updates.map(entry => {
      const move = promotedMoveBySource.get(entry.bedId);
      if (!move) return entry;
      const parentEpisode = entry.patient?.clinicalEpisodeId?.trim();
      const sameParent = parentEpisode
        ? move.source.encounterId === parentEpisode
        : isSameDocumentBeforeLetterRule(move.rut, entry.patient?.rut ?? entry.rut);
      return sameParent
        ? { ...entry, bedId: move.toBedId, patient: { ...entry.patient, bedId: move.toBedId } }
        : entry;
    }),
    ...releasedBeds.promotedMoveUpdates,
  ];
  // Preserve CMA→regular-ward and neonatal crib→AMQI clearance when a blocked move promotes after discharge.
  const confirmedCmaConversionBedIds = [...(diff.confirmedCmaConversionBedIds ?? [])];
  const confirmedNeonatalHospitalizations = [...(diff.confirmedNeonatalHospitalizations ?? [])];
  for (const move of releasedBeds.promotedMoves) {
    const sourcePatient = record.beds[move.fromBedId];
    const hasCmaConversionReview =
      sourcePatient?.bedReview?.fromBedId?.startsWith('CMA_') ||
      sourcePatient?.bedReview?.evidence === 'cma-overnight-stay';
    if (
      hasCmaConversionReview &&
      !move.toBedId.startsWith('CMA_') &&
      !confirmedCmaConversionBedIds.includes(move.toBedId)
    ) {
      confirmedCmaConversionBedIds.push(move.toBedId);
    }
    const rawPlacement = mapRayenBed(move.source);
    if (
      sourcePatient?.bedReview?.evidence === NEONATAL_HOSPITALIZATION_BED_REVIEW_EVIDENCE &&
      sourcePatient.clinicalEpisodeId &&
      sourcePatient.clinicalEpisodeId === move.source.encounterId &&
      rawPlacement.bedId === move.toBedId &&
      CLINICAL_CRIB_PARENT_BEDS.has(rawPlacement.bedId) &&
      !rawPlacement.isClinicalCrib &&
      !rawPlacement.isCma &&
      isEloisaMedicoQuirurgicoService(move.source.service) &&
      !confirmedNeonatalHospitalizations.some(
        item => item.bedId === move.toBedId && item.episodeId === move.source.encounterId
      )
    ) {
      confirmedNeonatalHospitalizations.push({
        bedId: move.toBedId,
        episodeId: move.source.encounterId,
      });
    }
  }
  // Attach an incoming newborn crib waiting on `unconfirmed-principal-bed` once its mother's
  // admission or move onto the newly discharged bed is promoted in this same pass.
  const resolvedCribConflictBeds = new Set<string>();
  const finalAdmissions = releasedBeds.admissions.map(entry => {
    if (
      !releasedBeds.promotedAdmissions.includes(entry) ||
      entry.patient.clinicalCrib?.patientName?.trim() ||
      entry.patient.biologicalSex === 'Masculino' ||
      conflictedCribParents.has(entry.bedId)
    ) {
      return entry;
    }
    const matchingCribs = (diff.activeClinicalCribs ?? []).filter(
      crib =>
        crib.parentBedId === entry.bedId &&
        !reportConfirmsEpisode(crib.patient.rut, crib.source.encounterId)
    );
    if (matchingCribs.length !== 1) return entry;
    const [crib] = matchingCribs;
    if (!crib) return entry;
    resolvedCribConflictBeds.add(entry.bedId);
    return {
      ...entry,
      patient: {
        ...entry.patient,
        hasCompanionCrib: false,
        clinicalCrib: { ...crib.patient, bedId: entry.bedId },
      },
    };
  });
  for (const move of releasedBeds.promotedMoves) {
    const sourcePatient = record.beds[move.fromBedId];
    if (
      !sourcePatient ||
      sourcePatient.clinicalCrib?.patientName?.trim() ||
      sourcePatient.biologicalSex === 'Masculino' ||
      conflictedCribParents.has(move.toBedId)
    ) {
      continue;
    }
    const matchingCribs = (diff.activeClinicalCribs ?? []).filter(
      crib =>
        crib.parentBedId === move.toBedId &&
        !reportConfirmsEpisode(crib.patient.rut, crib.source.encounterId)
    );
    if (matchingCribs.length !== 1) continue;
    const [crib] = matchingCribs;
    if (!crib) continue;
    resolvedCribConflictBeds.add(move.toBedId);
    relocatedUpdates.push({
      bedId: move.toBedId,
      rut: crib.patient.rut,
      patientName: crib.patient.patientName,
      changes: [
        {
          field: 'clinicalCrib',
          from: undefined,
          to: { ...crib.patient, bedId: move.toBedId },
        },
        ...(sourcePatient.hasCompanionCrib
          ? [{ field: 'hasCompanionCrib' as const, from: true, to: false }]
          : []),
      ],
      patient: { ...sourcePatient, bedId: move.toBedId },
      source: crib.source,
    });
  }
  const finalConflicts = releasedBeds.conflicts.filter(
    entry =>
      !(
        entry.scope === 'clinical-crib' &&
        entry.code === 'unconfirmed-principal-bed' &&
        entry.bedId !== null &&
        resolvedCribConflictBeds.has(entry.bedId)
      )
  );
  return withCensusSummary(
    {
      ...diff,
      admissions: finalAdmissions,
      updates: relocatedUpdates,
      moves: releasedBeds.moves,
      discharges: finalDischarges,
      pendingAdministrativeDischarges: relocatedPendingDischarges,
      ...(confirmedCmaConversionBedIds.length > 0 ? { confirmedCmaConversionBedIds } : {}),
      ...(confirmedNeonatalHospitalizations.length > 0
        ? { confirmedNeonatalHospitalizations }
        : {}),
      conflicts: finalConflicts,
      reportEgresos,
      unchangedCount: Math.max(0, diff.unchangedCount - overriddenUnchanged),
    },
    Math.max(0, diff.summary.unchanged - overriddenUnchanged)
  );
};
