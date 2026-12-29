import { createMaternalLookup } from './neonatalMaternalLookupIdentity';
import { identityConflict, indexReviewOwners } from './identityReview';
import { reviewApplies } from './reviewReceipt';
import type { PatientData } from '@/types/domain/patient';

import { planReviewedNeonatalSourceChanges } from './reviewedNeonatalSourcePlacement';
import { prepareNeonatalPlacementReviews } from './neonatalPlacementReviewPlan';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { RayenCensusSnapshot, RayenEncounter } from '../contracts/rayenSnapshot';
import type { CensusImportDiff } from '../contracts/censusImportDiff';
import { rayenToPatientData } from '../mapping/rayenToPatientData';
import { reconcileClinicalCribs } from './reconcileClinicalCribs';
import { diffSyncablePatientFields } from './patientSyncPolicy';
import { newbornOwnRut } from './clinicalCribMaternalAssociation';
import {
  activePrincipalBedPlacementIntents,
  blockedPrincipalMoveConflict,
  feasiblePrincipalMoveSourceBedIds,
  finalizeAdmissionsAgainstAcceptedMoves,
  occupiedLocalBedConflict,
  unverifiedCmaAliasConflict,
} from './principalBedMovePlan';
import {
  createCensusPatientIdentityIndex,
  hasUnverifiedCmaAliasIdentity,
} from './censusPatientIdentityIndex';
import { admittedAfterCensusDay, toIsoCensusDay } from './censusDayPolicy';
import {
  pendingClinicalCribDischargeIdentities,
  prepareActiveClinicalPlacements,
  shouldReconcileAsPrincipal,
} from './clinicalCribPlacementPolicy';
import { isOccupiedCensusPatient as isOccupied } from './censusReconciliationPredicates';
import { activeBedPlacements } from './gestionCamasActiveBedPolicy';
import { createEmptyCensusImportDiff, withCensusSummary } from './censusImportDiffFactory';
import { preparePavilionRecoverySyncScope } from './pavilionRecoverySyncPolicy';
import { CLINICAL_CRIB_PARENT_BEDS, mapRayenBed } from '../mapping/bedMapping';
import {
  isEloisaMedicoQuirurgicoService,
  NEONATAL_HOSPITALIZATION_BED_REVIEW_EVIDENCE,
} from '@/shared/census/neonatalHospitalizationPolicy';
import { prepareEquivalentBedSourceCollisions } from './bedOccupancyCollisionPolicy';
import {
  appendMissingFichaSignals,
  createDischargedEncounterMatcher,
} from './censusDischargeHistory';
export { requiresReview } from './censusReconciliationPredicates';

const stateFromBoolean = (value?: boolean) =>
  value === true ? 'confirmed' : value === false ? 'not-detected' : 'unknown';

export interface ReconcileOptions {
  reference?: Date;
  /** Episodes marked «paciente no válido»; their HHR beds are left to the marking action. */
  invalidEpisodeIds?: ReadonlySet<string>;
}
export const reconcileCensus = (
  current: DailyRecord,
  snapshot: RayenCensusSnapshot,
  options: ReconcileOptions = {}
): CensusImportDiff => {
  const reference = options.reference ?? new Date();
  const censusDay = toIsoCensusDay(current.date);
  const identities = createCensusPatientIdentityIndex(current, snapshot.encounters);
  const { occupiedBedIds, findCurrent, findCurrentCrib } = identities;
  const wasDischargedInHhr = createDischargedEncounterMatcher(current);
  const diff: CensusImportDiff = createEmptyCensusImportDiff(snapshot.isComplete === true);
  const consumedBedIds = new Set<string>();
  const confirmedPrincipalBedIds = new Set<string>();
  const claimedTargets = new Map<
    string,
    {
      patientName: string;
      source: RayenEncounter;
      kind: 'existing' | 'admission' | 'move';
      conflicted?: boolean;
    }
  >();
  type ProvisionalPlacement = {
    blockedAdmission?: CensusImportDiff['admissions'][number];
    blockedMove?: CensusImportDiff['moves'][number];
    blockedMoveUpdate?: CensusImportDiff['updates'][number];
  };
  const retractProvisionalPlacement = (
    bedId: string,
    encounterId: string
  ): ProvisionalPlacement => {
    const retracted: ProvisionalPlacement = {};
    for (let i = diff.admissions.length - 1; i >= 0; i -= 1) {
      const entry = diff.admissions[i];
      if (
        entry &&
        entry.bedId === bedId &&
        (entry.source?.encounterId === encounterId ||
          entry.patient.clinicalEpisodeId === encounterId)
      ) {
        retracted.blockedAdmission = entry;
        diff.admissions.splice(i, 1);
      }
    }
    for (let i = diff.moves.length - 1; i >= 0; i -= 1) {
      const entry = diff.moves[i];
      if (entry && entry.toBedId === bedId && entry.source.encounterId === encounterId) {
        retracted.blockedMove = entry;
        diff.moves.splice(i, 1);
      }
    }
    for (let i = diff.updates.length - 1; i >= 0; i -= 1) {
      const entry = diff.updates[i];
      if (entry && entry.bedId === bedId && entry.source?.encounterId === encounterId) {
        retracted.blockedMoveUpdate = entry;
        diff.updates.splice(i, 1);
      }
    }
    return retracted;
  };
  const claimTarget = (
    bedId: string,
    patientName: string,
    source: RayenEncounter,
    kind: 'existing' | 'admission' | 'move',
    pendingPlacement?: ProvisionalPlacement
  ): boolean => {
    const existing = claimedTargets.get(bedId);
    if (existing) {
      confirmedPrincipalBedIds.delete(bedId);
      const reason = `Dos pacientes de Rayen apuntan a la misma cama ${bedId} (${existing.patientName} y ${patientName}).`;
      // When two incoming/moving episodes target the same bed, hold BOTH in conflict
      // so neither arbitrarily wins based on snapshot order. Preserve their blocked placements
      // so if one claimant is confirmed discharged by Gestión de Camas, the survivor restores cleanly.
      if (existing.kind !== 'existing') {
        const retracted = retractProvisionalPlacement(bedId, existing.source.encounterId);
        if (!existing.conflicted) {
          existing.conflicted = true;
          diff.conflicts.push({
            bedId,
            rut: existing.source.run,
            patientName: existing.patientName,
            code: 'principal-bed-collision',
            reason,
            source: existing.source,
            ...retracted,
          });
        }
      }
      if (kind === 'existing') {
        claimedTargets.set(bedId, { patientName, source, kind, conflicted: true });
        return true;
      }
      diff.conflicts.push({
        bedId,
        rut: source.run,
        patientName,
        code: 'principal-bed-collision',
        reason,
        source,
        ...pendingPlacement,
      });
      return false;
    }
    claimedTargets.set(bedId, { patientName, source, kind });
    return true;
  };
  const activeScope = preparePavilionRecoverySyncScope(
    snapshot,
    current,
    occupiedBedIds,
    findCurrent,
    options.invalidEpisodeIds
  );
  const { snapshotEpisodeIds, activeBedByEpisode } = activeScope;
  let uniqueOwner: ReturnType<typeof indexReviewOwners> | undefined;
  const verified = (encounter: RayenEncounter) => {
    const match = findCurrent(encounter);
    if (!match) return true;
    const conflict = identityConflict(match.patient, encounter, () => {
      uniqueOwner ??= indexReviewOwners(current);
      return (
        uniqueOwner(match.patient, [match.patient.rut, encounter.run]) &&
        identities.isUniqueSource(encounter)
      );
    });
    if (!conflict) return true;
    consumedBedIds.add(match.bedId);
    activeBedByEpisode.delete(encounter.encounterId);
    diff.conflicts.push({
      ...conflict,
      code: 'unconfirmed-principal-bed',
      bedId: match.bedId,
      source: encounter,
      clinicalEpisodeId: encounter.encounterId,
    });
    return false;
  };
  const active = activeScope.activeEncounters.filter(verified);
  const discharged = activeScope.dischargedEncounters.filter(verified);
  diff.activeClinicalEpisodeIds = activeScope.activeClinicalEpisodeIds;
  activeScope.ignoredLocalBedIds.forEach(bedId => consumedBedIds.add(bedId));
  // Key by source object: two reports of one episode can disagree about its bed.
  const reported = new Map(snapshot.encounters.map(e => [e, rayenToPatientData(e, reference)]));
  const lookupMother = createMaternalLookup(current, snapshot.encounters);
  const mapPlacements = (encounters: RayenEncounter[]) =>
    prepareActiveClinicalPlacements(current, encounters, reported, lookupMother, identities);
  const eligibleForAdmission = (encounter: RayenEncounter) =>
    !admittedAfterCensusDay(encounter, censusDay) && !wasDischargedInHhr(encounter);
  const activeMapped = mapPlacements(active);
  const eligibleActivePrincipals: typeof activeMapped = [];
  const activeCribs: typeof activeMapped = [];
  for (const item of activeMapped) {
    const { encounter, mapped } = item;
    if (shouldReconcileAsPrincipal(item, findCurrent, wasDischargedInHhr)) {
      if (findCurrent(encounter) || eligibleForAdmission(encounter))
        eligibleActivePrincipals.push(item);
    } else if (mapped.isClinicalCrib && eligibleForAdmission(encounter)) activeCribs.push(item);
  }
  // Remove a disputed move before computing chains. Its origin cannot be
  // promised to another patient until the team has confirmed the new location.
  const retainReviewedBed = (
    bedId: string,
    episode: string,
    reportedBedId: string | null | undefined
  ) => {
    const patient = current.beds[bedId];
    const review = patient?.bedReview;
    if (
      !reportedBedId ||
      reportedBedId === bedId ||
      !review ||
      review.confirmedBedId !== bedId ||
      review.episode !== episode ||
      !reviewApplies(patient, review, current.date)
    )
      return false;
    // A CMA overnight conversion only blocks snapping back to a CMA virtual bed;
    // once Gestión de Camas assigns any real inpatient bed, let that move through.
    if (review.evidence === 'cma-overnight-stay' && !reportedBedId.startsWith('CMA_')) {
      return false;
    }
    (diff.reviewedBedDifferences ??= []).push({ bedId, encounterId: episode, reportedBedId });
    return true;
  };
  for (const [bedId, patient] of Object.entries(current.beds)) {
    const episode = patient.clinicalEpisodeId;
    if (!episode || !patient.bedReview || snapshotEpisodeIds.has(episode)) continue;
    const assigned = activeBedByEpisode.get(episode);
    if (assigned && retainReviewedBed(bedId, episode, mapRayenBed({ bed: assigned }).bedId)) {
      consumedBedIds.add(bedId);
      activeBedByEpisode.delete(episode);
    }
  }
  const principalPlacements = prepareEquivalentBedSourceCollisions({
    current,
    placements: eligibleActivePrincipals,
    findCurrent,
    diff,
  }).filter(({ encounter, mapped }) => {
    const match = findCurrent(encounter);
    if (!match || !retainReviewedBed(match.bedId, encounter.encounterId, mapped.bedId)) return true;
    consumedBedIds.add(match.bedId);
    return false;
  });
  const principalPlacementIntents = activePrincipalBedPlacementIntents(
    principalPlacements,
    findCurrent
  );
  const retainedClosures = new Set<string>();
  for (const encounter of discharged) {
    const match = findCurrent(encounter);
    if (!match) continue;
    const mapped = reported.get(encounter)!;
    if (
      encounter.verifiedBedPlacement &&
      retainReviewedBed(match.bedId, encounter.encounterId, mapped.bedId)
    ) {
      retainedClosures.add(match.bedId);
      continue;
    }
    principalPlacementIntents.push({
      sourceBedId: match.bedId,
      targetBedId: encounter.verifiedBedPlacement && mapped.bedId ? mapped.bedId : match.bedId,
    });
  }
  const assignments = activeBedPlacements(current, snapshotEpisodeIds, activeBedByEpisode);
  principalPlacementIntents.push(...assignments);
  const feasibleMoveSourceBedIds = feasiblePrincipalMoveSourceBedIds(
    principalPlacementIntents,
    current.beds
  );
  const tryMove = (
    fromBedId: string,
    toBedId: string,
    patient: PatientData,
    source: RayenEncounter,
    blockedMoveUpdate?: CensusImportDiff['updates'][number]
  ) => {
    const move = {
      fromBedId,
      toBedId,
      rut: patient.rut,
      patientName: patient.patientName,
      source,
    };
    if (
      !claimTarget(toBedId, patient.patientName, source, 'move', {
        blockedMove: move,
        ...(blockedMoveUpdate ? { blockedMoveUpdate } : {}),
      })
    ) {
      return false;
    }
    if (!feasibleMoveSourceBedIds.has(fromBedId)) {
      diff.conflicts.push(
        blockedPrincipalMoveConflict(
          current,
          fromBedId,
          toBedId,
          patient,
          source,
          blockedMoveUpdate
        )
      );
      return false;
    }
    diff.moves.push(move);
    confirmedPrincipalBedIds.add(toBedId);
    return true;
  };
  // CMA provenance remains available for first-sync review; it does not imply an egreso.
  const tryAdmit = (
    source: RayenEncounter,
    patient: PatientData,
    bedId: string,
    isCma: boolean
  ) => {
    const admission = { bedId, patient, isCma, source };
    if (
      !claimTarget(bedId, patient.patientName, source, 'admission', { blockedAdmission: admission })
    )
      return;
    const conflict = occupiedLocalBedConflict(current, bedId, patient, source);
    if (conflict && !feasibleMoveSourceBedIds.has(bedId)) {
      diff.conflicts.push({ ...conflict, blockedAdmission: admission });
      return;
    }
    diff.admissions.push(admission);
    confirmedPrincipalBedIds.add(bedId);
  };
  const addUpdate = (
    bedId: string,
    patient: PatientData,
    source: RayenEncounter,
    changes: CensusImportDiff['updates'][number]['changes']
  ) => {
    diff.updates.push({
      bedId,
      rut: patient.rut,
      patientName: patient.patientName,
      changes,
      patient,
      source,
    });
  };
  const retainedClosedCribs: typeof activeMapped = [];
  const trackClinicalClosure = (bedId: string, patient: PatientData, encounter: RayenEncounter) => {
    const documentType =
      patient.documentType === 'Pasaporte' || encounter.documentType === 'Pasaporte'
        ? ('Pasaporte' as const)
        : undefined;
    diff.pendingAdministrativeDischarges.push({
      bedId,
      rut: patient.rut,
      ...(documentType ? { documentType } : {}),
      patientName: patient.patientName,
      signal: 'clinical-closure',
      encounterId: encounter.encounterId,
      verification: {
        medicalEpicrisis: stateFromBoolean(
          encounter.hasNurseDischarge || encounter.hasMedicalDischarge
        ),
        nursingEpicrisis: stateFromBoolean(encounter.hasNurseDischarge),
        hospitalDischarge: 'unknown',
      },
      source: encounter,
    });
  };
  for (const { encounter, mapped } of principalPlacements) {
    const { patient, bedId } = mapped;
    const match = findCurrent(encounter);
    const movingNestedCrib =
      bedId && !mapped.isClinicalCrib ? findCurrentCrib(encounter) : undefined;
    if (movingNestedCrib) {
      diff.conflicts.push({
        bedId,
        rut: patient.rut,
        patientName: patient.patientName,
        scope: 'clinical-crib',
        neonatalAssociationReview: true,
        reason: `El recién nacido sigue asociado a ${movingNestedCrib.bedId}; su traslado a ${bedId} requiere revisión.`,
        source: encounter,
      });
      continue;
    }
    if (!bedId) {
      diff.conflicts.push({
        bedId: null,
        rut: patient.rut,
        patientName: patient.patientName,
        reason: `La ubicación que informa Rayen quedó sin confirmar frente a las camas del censo (servicio "${encounter.service ?? ''}", sala "${encounter.room ?? ''}", cama "${encounter.bed ?? ''}"). Revisa la ubicación del paciente en Gestión de Camas.`,
        source: encounter,
      });
      continue;
    }
    if (match) {
      consumedBedIds.add(match.bedId);
      const hasCmaConversionReview =
        match.patient.bedReview?.fromBedId?.startsWith('CMA_') ||
        match.patient.bedReview?.evidence === 'cma-overnight-stay';
      const hasNeonatalBedReminder =
        match.patient.bedReview?.evidence === NEONATAL_HOSPITALIZATION_BED_REVIEW_EVIDENCE;
      // Evaluate the ORIGINAL Eloísa encounter (before clinicalCribPlacementPolicy transforms a
      // reviewed crib into isClinicalCrib: false) so reminders never auto-clear prematurely.
      const rawPlacement = mapRayenBed(encounter);
      const isConfirmedAmqiInpatientBed = Boolean(
        rawPlacement.bedId &&
        CLINICAL_CRIB_PARENT_BEDS.has(rawPlacement.bedId) &&
        !rawPlacement.isClinicalCrib &&
        !rawPlacement.isCma &&
        isEloisaMedicoQuirurgicoService(encounter.service)
      );
      const changes = diffSyncablePatientFields(match.patient, patient);
      if (
        match.patient.bedMode === 'Cuna' &&
        isConfirmedAmqiInpatientBed &&
        !changes.some(change => change.field === 'bedMode')
      ) {
        changes.push({ field: 'bedMode', from: 'Cuna', to: 'Cama' });
      }
      const pendingMoveUpdate = changes.length
        ? {
            bedId,
            rut: patient.rut,
            patientName: patient.patientName,
            changes,
            patient,
            source: encounter,
          }
        : undefined;
      if (match.bedId === bedId) {
        if (!claimTarget(bedId, patient.patientName, encounter, 'existing')) continue;
        confirmedPrincipalBedIds.add(bedId);
      } else if (hasUnverifiedCmaAliasIdentity(match, bedId, patient)) {
        diff.conflicts.push(unverifiedCmaAliasConflict(match.bedId, patient, encounter));
        continue;
      } else if (!tryMove(match.bedId, bedId, patient, encounter, pendingMoveUpdate)) continue;

      if (!bedId.startsWith('CMA_') && !mapped.isCma && hasCmaConversionReview) {
        (diff.confirmedCmaConversionBedIds ??= []).push(bedId);
      }
      if (
        hasNeonatalBedReminder &&
        isConfirmedAmqiInpatientBed &&
        rawPlacement.bedId === bedId &&
        match.patient.clinicalEpisodeId &&
        match.patient.clinicalEpisodeId === encounter.encounterId
      ) {
        (diff.confirmedNeonatalHospitalizations ??= []).push({
          bedId,
          episodeId: encounter.encounterId,
        });
      }

      // A confirmed move carries the same source changes as an occupied bed.
      if (changes.length) addUpdate(bedId, patient, encounter, changes);
      else if (match.bedId === bedId) diff.unchangedCount += 1;
      continue;
    }
    tryAdmit(encounter, patient, bedId, mapped.isCma);
  }
  for (const { sourceBedId, targetBedId, patient, source } of assignments) {
    if (consumedBedIds.has(sourceBedId)) continue;
    consumedBedIds.add(sourceBedId);
    if (sourceBedId !== targetBedId) {
      tryMove(sourceBedId, targetBedId, patient, source);
    } else if (claimTarget(targetBedId, patient.patientName, source, 'existing')) {
      confirmedPrincipalBedIds.add(targetBedId);
      diff.unchangedCount += 1;
    }
  }
  // Clinical closure never vacates a bed; Gestión de Camas must confirm statistical discharge.
  const retainClosedCrib = (
    item: (typeof activeMapped)[number],
    existing: ReturnType<typeof findCurrentCrib>
  ) => {
    const { encounter, mapped, maternalAssociationConflict, usesMaternalRun } = item;
    if (!eligibleForAdmission(encounter)) return;
    const crib = { encounter, mapped, maternalAssociationConflict, usesMaternalRun };
    if (maternalAssociationConflict) {
      retainedClosedCribs.push(crib);
      return;
    }
    const prior = existing?.bedId;
    const moved = prior ? diff.moves.find(m => m.fromBedId === prior) : undefined;
    const bedId = mapped.bedId ?? moved?.toBedId ?? prior;
    if (!bedId) return;
    if (!existing) {
      const admission = diff.admissions.find(a => a.bedId === bedId);
      const incoming = diff.moves.find(m => m.toBedId === bedId);
      const parent =
        admission?.patient ??
        (incoming ? current.beds[incoming.fromBedId] : undefined) ??
        current.beds[bedId];
      if (!isOccupied(parent)) return;
    }
    crib.mapped = {
      ...mapped,
      bedId,
      isClinicalCrib: true,
      patient: { ...mapped.patient, bedId, bedMode: 'Cuna' },
    };
    retainedClosedCribs.push(crib);
    trackClinicalClosure(bedId, existing?.patient ?? mapped.patient, encounter);
  };
  const closedMapped = mapPlacements(discharged);
  for (const item of closedMapped) {
    const { encounter, mapped } = item;
    const match = findCurrent(encounter);
    const crib = findCurrentCrib(encounter);
    if ((mapped.isClinicalCrib || crib) && match?.patient.bedMode !== 'Cuna') {
      retainClosedCrib(item, crib);
      continue;
    }
    if (match) {
      if (consumedBedIds.has(match.bedId)) continue;
      consumedBedIds.add(match.bedId);
      const verifiedTargetBedId =
        encounter.verifiedBedPlacement && !retainedClosures.has(match.bedId) ? mapped.bedId : null;
      const retainedBedId =
        verifiedTargetBedId &&
        verifiedTargetBedId !== match.bedId &&
        tryMove(match.bedId, verifiedTargetBedId, match.patient, encounter)
          ? verifiedTargetBedId
          : match.bedId;
      // Old Ficha responses may omit room/bed on closure. An omitted location is compatible with
      // the matched local patient. A different location is accepted only when the official patient
      // flow report confirms it; otherwise the local placement stays review-gated.
      if (!mapped.bedId || mapped.bedId === match.bedId) {
        confirmedPrincipalBedIds.add(match.bedId);
      }
      const hasClosedCmaConversionReview =
        match.patient.bedReview?.fromBedId?.startsWith('CMA_') ||
        match.patient.bedReview?.evidence === 'cma-overnight-stay';
      if (
        hasClosedCmaConversionReview &&
        mapped.bedId &&
        !mapped.bedId.startsWith('CMA_') &&
        !mapped.isCma
      ) {
        (diff.confirmedCmaConversionBedIds ??= []).push(retainedBedId);
      }
      const ownRut = newbornOwnRut(match.patient);
      if (retainedBedId === match.bedId && ownRut !== match.patient.rut) {
        // A closed newborn keeps its bed but not a number that cannot be its own document.
        const patient = { ...match.patient, rut: ownRut };
        addUpdate(
          match.bedId,
          patient,
          encounter,
          diffSyncablePatientFields(match.patient, patient)
        );
      }
      trackClinicalClosure(retainedBedId, match.patient, encounter);
      continue;
    }
    // A movement already recorded in HHR remains an explicit local decision. Otherwise, restore
    // the clinically closed encounter if its bed can be resolved; the administrative report may
    // later replace that provisional admission with the definitive statistical movement.
    if (wasDischargedInHhr(encounter)) continue;
    const { patient, bedId } = mapped;
    if (bedId) {
      // Evidence belongs to the episode even when a replacement already occupies its old bed.
      trackClinicalClosure(bedId, patient, encounter);
      tryAdmit(encounter, patient, bedId, mapped.isCma);
    }
  }
  const finalizedAdmissions = finalizeAdmissionsAgainstAcceptedMoves(
    current,
    diff.admissions,
    diff.moves
  );
  diff.admissions = finalizedAdmissions.admissions;
  diff.conflicts.push(...finalizedAdmissions.conflicts);
  for (const conflict of finalizedAdmissions.conflicts) {
    if (conflict.bedId) confirmedPrincipalBedIds.delete(conflict.bedId);
  }
  // Resolve cribs after principals so provisional admissions can receive their newborn.
  reconcileClinicalCribs(
    current,
    [...activeCribs, ...retainedClosedCribs],
    diff,
    confirmedPrincipalBedIds,
    pendingClinicalCribDischargeIdentities(retainedClosedCribs)
  );
  // Ficha absence signals a pending check, never a statistical movement.
  if (snapshot.isComplete === true)
    appendMissingFichaSignals(current, diff, occupiedBedIds, consumedBedIds);
  planReviewedNeonatalSourceChanges(current, diff, [...active, ...discharged]);
  diff.neonatalPlacementReviews = prepareNeonatalPlacementReviews(current, diff, [
    ...activeMapped,
    ...closedMapped,
  ]);
  return withCensusSummary(diff);
};
