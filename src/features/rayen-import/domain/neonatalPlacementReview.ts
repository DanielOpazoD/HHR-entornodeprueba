import type { PatientData } from '@/types/domain/patient';

import { EMPTY_PATIENT } from '@/constants/patient';
import {
  isMaternalCandidatePatient,
  sharesConfirmedMaternalDocument,
} from './clinicalCribMaternalAssociation';
import {
  formatRnOfMotherName,
  isNeonatalPlaceholderName,
  resolveNeonatalNameFields,
} from './neonatalIdentityPolicy';
import { mergeSyncablePatient } from './patientSyncPolicy';
import { neonatalSourcePlacementKey } from './reviewedNeonatalSourcePlacement';
import {
  includeAutomaticMaternalChoices,
  occupied,
  plannedCribOccupied,
} from './neonatalPlacementReviewPlan';
import { isValidRut, isSameRut } from '@/utils/rutUtils';
import type { NeonatalPlacementDecision } from '@/types/domain/neonatalPlacementDecision';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { CensusImportDiff, FieldChange } from '../contracts/censusImportDiff';
import { CLINICAL_CRIB_PARENT_BEDS, mapRayenBed } from '../mapping/bedMapping';
import { ownerKey as buildRayenReviewOwnerKey } from './reviewReceipt';
import {
  isEloisaMedicoQuirurgicoService,
  NEONATAL_HOSPITALIZATION_BED_REVIEW_EVIDENCE,
} from '@/shared/census/neonatalHospitalizationPolicy';

import type {
  NeonatalPlacementReview as Review,
  NeonatalPlacementResolution as Choice,
} from '../contracts/neonatalPlacementReview';

function update(
  bedId: string,
  patient: PatientData,
  source: Review['source'],
  changes: FieldChange[]
) {
  return { bedId, patient, rut: patient.rut, patientName: patient.patientName, source, changes };
}

// Release every verified attachment before adding any. This also handles swaps and chains.
function releaseCrib(current: DailyRecord, next: CensusImportDiff, review: Review) {
  const { existingBedId, episodeId, source } = review;
  if (review.existingKind !== 'mother' || !existingBedId) return;
  const parent = current.beds[existingBedId];
  const existing = parent?.clinicalCrib;
  if (!parent || existing?.clinicalEpisodeId !== episodeId)
    throw new Error('La asociación del RN cambió; vuelve a revisar.');
  const parentBed = next.moves.find(m => m.fromBedId === existingBedId)?.toBedId ?? existingBedId;
  next.updates = next.updates.flatMap(u => {
    if (u.bedId !== parentBed) return [u];
    const changes = u.changes.filter(c => c.field !== 'clinicalCrib');
    return changes.length ? [{ ...u, changes }] : [];
  });

  next.updates.push(
    update(parentBed, parent, source, [{ field: 'clinicalCrib', from: existing, to: undefined }])
  );
  next.activeClinicalCribs = next.activeClinicalCribs?.filter(
    c => c.patient.clinicalEpisodeId !== episodeId
  );
}

function maternalIdentity(
  review: Review,
  patients: PatientData[],
  mother: Review['mothers'][number] | undefined,
  previous?: NeonatalPlacementDecision
) {
  const { run } = review.source;
  const matches = isValidRut(run)
    ? patients.filter(
        p =>
          p.clinicalEpisodeId &&
          p.clinicalEpisodeId !== review.episodeId &&
          !p.isBlocked &&
          isMaternalCandidatePatient(p) &&
          isSameRut(p.rut, run)
      )
    : [];
  const unique = new Set(matches.map(p => p.clinicalEpisodeId)).size === 1;
  const selectedMother = mother
    ? patients.find(p => p.clinicalEpisodeId === mother.episodeId && isMaternalCandidatePatient(p))
    : undefined;
  const selected =
    selectedMother && isValidRut(selectedMother.rut) ? selectedMother.rut : undefined;
  const maternalRut = mother ? selected : unique ? matches[0]?.rut : previous?.maternalRut;
  // A remembered maternal document alone does not prove the incoming RUN/passport is maternal.
  const proven =
    unique ||
    Boolean(selectedMother && sharesConfirmedMaternalDocument(run, selectedMother.rut)) ||
    Boolean(
      previous?.sourceRunIsMaternal && sharesConfirmedMaternalDocument(run, previous.sourceRun)
    );
  const same = sharesConfirmedMaternalDocument(review.patient.rut, run);
  return {
    maternalRut,
    sourceRunIsMaternal: proven || (matches.length > 0 && !same),
    carriesMaternalRun: proven && same,
  };
}

const isAdoptableManualCrib = (crib: PatientData | undefined): crib is PatientData =>
  Boolean(crib?.clinicalEpisodeId?.startsWith('ep_') && !crib.rut?.trim());

function attachCrib(
  current: DailyRecord,
  next: CensusImportDiff,
  review: Review,
  mother: Review['mothers'][number],
  patient: PatientData
) {
  const { bedId, episodeId } = mother;
  const destination = current.beds[bedId];
  const movesOut = next.moves.some(
    m => m.fromBedId === bedId && m.source.encounterId === destination?.clinicalEpisodeId
  );
  if (plannedCribOccupied(next, bedId))
    throw new Error('La madre ya tiene una cuna asignada en esta sincronización.');
  const admission = next.admissions.find(
    a => a.bedId === bedId && a.patient.clinicalEpisodeId === episodeId
  );
  if (admission) {
    const vacates =
      destination?.clinicalEpisodeId &&
      (movesOut ||
        next.discharges.some(
          d => d.bedId === bedId && d.source?.encounterId === destination.clinicalEpisodeId
        ));
    if (destination?.isBlocked || (occupied(destination) && !vacates))
      throw new Error('La cama destino de la madre dejó de estar disponible; vuelve a revisar.');
    if (!isMaternalCandidatePatient(admission.patient))
      throw new Error('El episodio seleccionado no corresponde a una madre.');
    if (occupied(admission.patient.clinicalCrib))
      throw new Error('La madre ya tiene una cuna ocupada.');
    next.admissions = next.admissions.map(a =>
      a === admission ? { ...a, patient: { ...a.patient, clinicalCrib: patient } } : a
    );

    return { principalRut: admission.patient.rut, attachedPatient: patient };
  }
  const move = next.moves.find(m => m.toBedId === bedId && m.source.encounterId === episodeId);
  const parent = current.beds[move?.fromBedId ?? bedId];
  const cribReleased = next.updates.some(
    u =>
      u.bedId === bedId &&
      u.changes.some(
        c =>
          c.field === 'clinicalCrib' &&
          c.to === undefined &&
          (c.from as PatientData | undefined)?.clinicalEpisodeId ===
            parent?.clinicalCrib?.clinicalEpisodeId
      )
  );
  const adoptableManualCrib =
    !cribReleased && isAdoptableManualCrib(parent?.clinicalCrib) ? parent.clinicalCrib : undefined;
  if (destination?.isBlocked)
    throw new Error('La cama destino de la madre está bloqueada; vuelve a revisar.');
  if (
    move &&
    occupied(destination) &&
    !movesOut &&
    (destination?.clinicalEpisodeId !== episodeId ||
      (occupied(destination.clinicalCrib) &&
        destination.clinicalCrib?.clinicalEpisodeId !== review.episodeId &&
        !isAdoptableManualCrib(destination.clinicalCrib)))
  )
    throw new Error('La cama destino de la madre está ocupada; vuelve a revisar.');
  if (
    parent?.clinicalEpisodeId !== episodeId ||
    !isMaternalCandidatePatient(parent) ||
    (occupied(parent.clinicalCrib) &&
      !cribReleased &&
      !adoptableManualCrib &&
      !(
        review.existingKind === 'mother' &&
        review.existingBedId &&
        parent.clinicalCrib?.clinicalEpisodeId === review.episodeId
      )) ||
    parent.isBlocked
  )
    throw new Error('La cama de la madre cambió; vuelve a revisar.');

  const attachedPatient: PatientData = adoptableManualCrib
    ? {
        ...mergeSyncablePatient(
          adoptableManualCrib,
          resolveNeonatalNameFields(adoptableManualCrib, patient, {
            usesMaternalRun: Boolean(patient.neonatalPlacementDecision?.sourceRunIsMaternal),
            unusableSourceRun: !patient.rut && Boolean(review.source.run),
            confirmedMotherName: mother.name,
          })
        ),
        bedId,
        bedMode: 'Cuna',
        clinicalEpisodeId: patient.clinicalEpisodeId,
        identityStatus: patient.identityStatus,
        neonatalMaternalRut: patient.neonatalMaternalRut,
        neonatalPlacementDecision: patient.neonatalPlacementDecision
          ? {
              ...patient.neonatalPlacementDecision,
              adoptedManualEpisodeId: adoptableManualCrib.clinicalEpisodeId,
            }
          : undefined,
      }
    : patient;

  next.updates.push(
    update(bedId, parent, review.source, [
      { field: 'clinicalCrib', from: adoptableManualCrib, to: attachedPatient },
      { field: 'hasCompanionCrib', from: parent.hasCompanionCrib, to: false },
    ])
  );
  return { principalRut: parent.rut, attachedPatient };
}

function relocatePrincipal(
  next: CensusImportDiff,
  review: Review,
  existing: PatientData,
  patient: PatientData,
  carriesMaternalRun: boolean
) {
  const { episodeId, existingBedId: oldBed, source } = review;
  if (!oldBed) return;
  const { bedId } = patient;
  if (patient.bedMode === 'Cuna' || bedId !== oldBed)
    next.moves = next.moves.filter(m => m.source.encounterId !== episodeId);
  if (patient.bedMode === 'Cuna') {
    if (
      next.updates.some(
        u =>
          u.bedId === oldBed &&
          u.changes.length &&
          u.patient.clinicalEpisodeId !== episodeId &&
          u.source?.encounterId !== episodeId
      )
    )
      throw new Error('Hay otros cambios en la cama del RN; vuelve a revisar.');
    next.updates = next.updates.filter(u => u.bedId !== oldBed);

    next.updates.push(
      update(
        oldBed,
        existing,
        source,
        Object.keys(existing)
          .filter(k => k !== 'bedId')
          .map(k => ({
            field: k as keyof PatientData,
            from: existing[k as keyof PatientData],
            to: EMPTY_PATIENT[k as keyof typeof EMPTY_PATIENT],
          }))
      )
    );
    return;
  }
  if (bedId !== oldBed) {
    next.moves.push({
      fromBedId: oldBed,
      toBedId: bedId,
      rut: existing.rut,
      patientName: existing.patientName,
      source,
    });
    next.updates = next.updates.map(u => (u.bedId === oldBed ? { ...u, bedId } : u));
  }
  const fields: (keyof PatientData)[] = [];
  if (existing.bedMode !== patient.bedMode) fields.push('bedMode');
  if (carriesMaternalRun) fields.push('rut', 'identityStatus');
  if (patient.bedReview !== existing.bedReview) fields.push('bedReview');
  fields.push('neonatalPlacementDecision');
  next.updates.push(
    update(
      bedId,
      existing,
      source,
      fields.map(field => ({ field, from: existing[field], to: patient[field] }))
    )
  );
}

function verifyPlacement(current: DailyRecord, review: Review, choice: Choice) {
  if (
    choice.kind === 'independent' &&
    (!review.independentBeds.includes(choice.bedId) ||
      review.unavailableIndependentBeds?.includes(choice.bedId))
  )
    throw new Error('La cama independiente no está disponible; vuelve a revisar.');

  const existing = review.existingBedId ? current.beds[review.existingBedId] : undefined;
  // Nested identity was checked in the release pass.
  if (review.existingKind === 'mother' && existing) return existing.clinicalCrib;
  if (
    review.existingBedId &&
    (existing?.clinicalEpisodeId !== choice.episodeId ||
      existing.bedMode !== (review.existingKind === 'standalone-crib' ? 'Cuna' : 'Cama') ||
      existing.isBlocked ||
      occupied(existing.clinicalCrib))
  )
    throw new Error('La cama independiente del RN cambió; vuelve a revisar.');
  if (
    !existing &&
    Object.values(current.beds).some(
      p =>
        p.clinicalEpisodeId === choice.episodeId ||
        p.clinicalCrib?.clinicalEpisodeId === choice.episodeId
    )
  )
    throw new Error('El RN ya está ubicado; actualiza la revisión antes de confirmar.');

  return existing;
}

/** Applies confirmed choices and identity-proven maternal continuity against fresh CAS bases. */
export const resolveNeonatalPlacements = (
  current: DailyRecord,
  diff: CensusImportDiff,
  requestedChoices: Choice[],
  reviewedAt: string,
  reviewedBy: string
): CensusImportDiff => {
  const reviews = diff.neonatalPlacementReviews ?? [];
  const choices = includeAutomaticMaternalChoices(reviews, requestedChoices);
  if (reviews.some(r => choices.filter(c => c.episodeId === r.episodeId).length !== 1))
    throw new Error('Resuelve cada RN o indica que se revisará después.');
  if (!choices.length) return diff;
  const reviewedTime = Date.parse(reviewedAt);
  if (!Number.isFinite(reviewedTime) || !reviewedBy.trim())
    throw new Error('La confirmación del RN requiere fecha y responsable.');
  const next: CensusImportDiff = {
    ...diff,
    admissions: [...diff.admissions],
    updates: [...diff.updates],
    moves: [...diff.moves],
    conflicts: [...diff.conflicts],
  };

  const byEpisode = new Map<string, Review>();
  for (const review of reviews)
    if (!byEpisode.has(review.episodeId)) byEpisode.set(review.episodeId, review);
  for (const choice of choices) {
    const review = byEpisode.get(choice.episodeId);
    if (review && choice.kind !== 'deferred') releaseCrib(current, next, review);
  }
  const claimed = new Set<string>();
  const resolved = new Set<string>();
  const alreadyPlaced = (choice: Choice) =>
    Number(Boolean(byEpisode.get(choice.episodeId)?.existingBedId));
  for (const choice of choices.sort((a, b) => alreadyPlaced(b) - alreadyPlaced(a))) {
    const { episodeId, bedId, kind } = choice;
    const review = byEpisode.get(episodeId);
    if (!review) throw new Error('La ubicación del RN cambió; vuelve a revisar.');
    if (kind === 'deferred') continue;
    if (claimed.has(bedId)) throw new Error('Dos RN usan el mismo destino; vuelve a revisar.');
    claimed.add(bedId);
    resolved.add(episodeId);
    const existing = verifyPlacement(current, review, choice);
    const mother =
      kind === 'mother'
        ? review.mothers.find(m => m.bedId === bedId && m.episodeId === choice.parentEpisodeId)
        : undefined;
    if (kind === 'mother' && !mother)
      throw new Error('La madre seleccionada ya no está disponible.');
    const { source } = review;
    const effectiveAt = kind === 'independent' ? choice.effectiveAt : reviewedAt;
    const effectiveTime = Date.parse(effectiveAt ?? '');
    if (!effectiveAt || !Number.isFinite(effectiveTime) || effectiveTime > reviewedTime)
      throw new Error('Confirma desde cuándo el RN está hospitalizado en cama independiente.');
    const admissionAt = Date.parse(source.admissionDatetime || '');
    if (kind === 'independent' && (!Number.isFinite(admissionAt) || effectiveTime < admissionAt))
      throw new Error(
        'La hospitalización independiente no puede comenzar antes del ingreso del RN.'
      );

    const { maternalRut, sourceRunIsMaternal, carriesMaternalRun } = maternalIdentity(
      review,
      [...Object.values(current.beds), ...next.admissions.map(a => a.patient)],
      mother,
      existing?.neonatalPlacementDecision
    );
    const maternalName = mother?.name?.trim() || existing?.neonatalPlacementDecision?.maternalName;
    const decision: NeonatalPlacementDecision = {
      clinicalEpisodeId: episodeId,
      kind,
      bedId,
      ...(mother ? { parentEpisodeId: mother.episodeId } : {}),
      effectiveAt,
      reviewedAt,
      reviewedBy,
      sourcePlacementKey: neonatalSourcePlacementKey(source),
      sourceService: source.service,
      sourceRun: source.run,
      sourceRunIsMaternal,
      ...(maternalRut ? { maternalRut } : {}),
      ...(maternalName ? { maternalName } : {}),
    };
    const namedReviewPatient =
      mother && isNeonatalPlaceholderName(review.patient.patientName)
        ? { ...review.patient, ...formatRnOfMotherName(mother.name) }
        : review.patient;
    const rawSourcePlacement = mapRayenBed(source);
    const sourceAlreadyAmqiBed = Boolean(
      rawSourcePlacement.bedId &&
      CLINICAL_CRIB_PARENT_BEDS.has(rawSourcePlacement.bedId) &&
      !rawSourcePlacement.isClinicalCrib &&
      !rawSourcePlacement.isCma &&
      isEloisaMedicoQuirurgicoService(source.service)
    );
    const shouldSetBedReminder = kind === 'independent' && !sourceAlreadyAmqiBed;
    const basePatient: PatientData = {
      ...namedReviewPatient,
      neonatalMaternalRut: mother
        ? decision.maternalRut
        : (decision.maternalRut ?? review.patient.neonatalMaternalRut),
      ...(carriesMaternalRun
        ? { rut: '', documentType: 'RUT' as const, identityStatus: 'provisional' as const }
        : {}),
      bedId,
      bedMode: kind === 'mother' ? 'Cuna' : 'Cama',
      clinicalCrib: undefined,
      neonatalPlacementDecision: decision,
    };
    const neonatalBedReview = shouldSetBedReminder
      ? {
          day: current.date,
          validThrough: current.date,
          at: reviewedAt,
          by: reviewedBy,
          actorId: reviewedBy,
          episode: episodeId,
          ownerKey: buildRayenReviewOwnerKey(basePatient),
          evidence: NEONATAL_HOSPITALIZATION_BED_REVIEW_EVIDENCE,
          runId: current.rayenSync?.runId || 'neonatal-placement-review',
          confirmedBedId: bedId,
          fromBedId: review.existingBedId
            ? `C-${review.existingBedId}`
            : rawSourcePlacement.bedId
              ? `C-${rawSourcePlacement.bedId}`
              : `C-${bedId}`,
          summary: `RN hospitalizado en ${bedId} · avisar cambio de cama a Médico Quirúrgica en Gestión de Camas`,
        }
      : existing?.bedReview;
    const patient: PatientData = {
      ...basePatient,
      ...(neonatalBedReview ? { bedReview: neonatalBedReview } : {}),
    };

    const principal = existing && review.existingKind !== 'mother';
    if (principal) relocatePrincipal(next, review, existing, patient, carriesMaternalRun);
    if (mother) {
      const { principalRut, attachedPatient } = attachCrib(current, next, review, mother, patient);
      next.activeClinicalCribs = [
        ...(next.activeClinicalCribs ?? []),
        { parentBedId: bedId, principalRut, patient: attachedPatient, source },
      ];
    } else if (!principal) {
      if (
        occupied(current.beds[bedId]) ||
        next.admissions.some(a => a.bedId === bedId) ||
        next.moves.some(m => m.toBedId === bedId)
      )
        throw new Error('La cama independiente dejó de estar disponible.');
      next.admissions.push({ bedId, patient, isCma: false, source });
    }
  }
  next.conflicts = next.conflicts.filter(
    f => !(f.neonatalAssociationReview === true && f.source && resolved.has(f.source.encounterId))
  );
  next.neonatalPlacementReviews = diff.neonatalPlacementReviews?.filter(
    r => !resolved.has(r.episodeId)
  );
  next.summary = {
    ...next.summary,
    admissions: next.admissions.length,
    updates: next.updates.length,
    moves: next.moves.length,
    conflicts: next.conflicts.length,
  };
  return next;
};
