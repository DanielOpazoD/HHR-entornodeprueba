import { isDischargedEncounter } from './censusReconciliationPredicates';
import { REGULAR_BEDS } from '@/constants/beds';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import type { CensusImportDiff } from '../contracts/censusImportDiff';
import {
  withClinicalCribDefaults,
  type MappedClinicalEncounter,
} from './clinicalCribPlacementPolicy';
import { mergeSyncablePatient } from './patientSyncPolicy';
import type {
  NeonatalPlacementReview,
  NeonatalPlacementResolution,
} from '../contracts/neonatalPlacementReview';
import { isMaternalCandidatePatient } from './clinicalCribMaternalAssociation';

export const occupied = (patient: PatientData | undefined) =>
  Boolean(patient?.patientName?.trim() || patient?.clinicalEpisodeId || patient?.isBlocked);

export const plannedCribOccupied = (diff: CensusImportDiff, bedId: string): boolean =>
  Boolean(
    diff.admissions.some(a => a.bedId === bedId && occupied(a.patient.clinicalCrib)) ||
    diff.activeClinicalCribs?.some(c => c.parentBedId === bedId && occupied(c.patient)) ||
    diff.updates.some(
      u =>
        u.bedId === bedId &&
        u.changes.some(c => c.field === 'clinicalCrib' && occupied(c.to as PatientData | undefined))
    )
  );

const bedIds = REGULAR_BEDS.map(b => b.id);

export const prepareNeonatalPlacementReviews = (
  current: DailyRecord,
  diff: CensusImportDiff,
  candidates: MappedClinicalEncounter[]
): NeonatalPlacementReview[] => {
  const beds = Object.entries(current.beds);
  const known = new Set(
    beds.flatMap(([, p]) =>
      [p.clinicalEpisodeId, p.clinicalCrib?.clinicalEpisodeId].filter(Boolean)
    )
  );
  const principals = candidates.filter(
    c =>
      !c.mapped.isClinicalCrib &&
      c.mapped.bedId &&
      (!isDischargedEncounter(c.encounter) ||
        beds.some(([, p]) => p.clinicalEpisodeId === c.encounter.encounterId))
  );
  const reserved = new Set([
    ...principals.map(c => c.mapped.bedId),
    ...diff.admissions.map(a => a.bedId),
    ...diff.moves.map(m => m.toBedId),
  ]);
  const mothers = principals
    .filter(
      c =>
        !c.originatedAsClinicalCrib &&
        isMaternalCandidatePatient(c.mapped.patient) &&
        !diff.conflicts.some(f => f.bedId === c.mapped.bedId && f.scope !== 'clinical-crib')
    )
    .map(c => {
      const bedId = c.mapped.bedId!;
      const existingCrib = current.beds[bedId]?.clinicalCrib;
      const occupiedByEpisodeId = existingCrib?.clinicalEpisodeId;
      const occupiedByManualCrib =
        occupiedByEpisodeId?.startsWith('ep_') && !existingCrib?.rut?.trim()
          ? {
              episodeId: occupiedByEpisodeId,
              patientName: existingCrib?.patientName?.trim() || 'Cuna manual',
            }
          : undefined;
      return {
        bedId,
        episodeId: c.encounter.encounterId,
        name: c.mapped.patient.patientName,
        ...(occupiedByEpisodeId ? { occupiedByEpisodeId } : {}),
        ...(occupiedByManualCrib ? { occupiedByManualCrib } : {}),
      };
    });
  const reviews: NeonatalPlacementReview[] = [];
  const needsReview = (episodeId: string) =>
    diff.conflicts.some(f => f.neonatalAssociationReview && f.source?.encounterId === episodeId);
  const unavailable = (except?: string) =>
    bedIds.filter(id => id !== except && (occupied(current.beds[id]) || reserved.has(id)));

  candidates.forEach(candidate => {
    const { encounter, mapped } = candidate;
    const episodeId = encounter.encounterId;
    const match = beds.find(
      ([, p]) => p.clinicalEpisodeId === episodeId && (p.bedMode === 'Cama' || p.bedMode === 'Cuna')
    );
    if (!match) return;
    const [bedId, patient] = match;
    const misplaced =
      patient.bedMode === 'Cuna' && candidate.maternalAssociationConflict === 'location-mismatch';
    if (misplaced && !needsReview(episodeId))
      diff.conflicts.push({
        bedId,
        rut: patient.rut,
        patientName: patient.patientName,
        scope: 'clinical-crib',
        neonatalAssociationReview: true,
        source: encounter,
        reason: `Eloísa: cuna C-${bedId}. Madre: cama ${candidate.maternalAssociationBedId}. Confirma si el RN debe acompañar a su madre y actualiza Gestión de Camas.`,
      });
    const independent = !mapped.isClinicalCrib && patient.bedMode === 'Cama';
    if (!candidate.originatedAsClinicalCrib || !(independent || misplaced)) return;
    if (patient.neonatalPlacementDecision && !needsReview(episodeId)) return;
    reviews.push({
      episodeId,
      existingBedId: bedId,
      existingKind: misplaced ? 'standalone-crib' : 'independent',
      patient: mergeSyncablePatient(patient, withClinicalCribDefaults(mapped.patient)),
      source: encounter,
      mothers,
      independentBeds: [...bedIds],
      unavailableIndependentBeds: unavailable(bedId),
    });
  });

  candidates.forEach(({ encounter, mapped, maternalAssociationConflict }) => {
    const episodeId = encounter.encounterId;
    const parent = beds.find(([, p]) => p.clinicalCrib?.clinicalEpisodeId === episodeId);
    if (!parent) return;
    const disputed = maternalAssociationConflict || needsReview(episodeId);
    if (!disputed && (mapped.isClinicalCrib || mapped.patient.bedMode === 'Cuna')) return;
    const [bedId, patient] = parent;
    const parentId = patient.clinicalEpisodeId;
    const options = disputed ? mothers.filter(m => m.episodeId !== parentId) : [];
    if (disputed && parentId && isMaternalCandidatePatient(patient)) {
      const move = diff.moves.find(m => m.fromBedId === bedId && m.source.encounterId === parentId);
      options.push({
        bedId: move?.toBedId || bedId,
        episodeId: parentId,
        name: patient.patientName,
      });
    }
    // A principal source assignment cannot create a second copy of an already nested RN.
    diff.admissions = diff.admissions.filter(a => a.source?.encounterId !== episodeId);
    reviews.push({
      episodeId,
      existingBedId: bedId,
      existingKind: 'mother',
      patient: mergeSyncablePatient(
        patient.clinicalCrib!,
        withClinicalCribDefaults(mapped.patient)
      ),
      source: encounter,
      mothers: options,
      independentBeds: [...bedIds],
      unavailableIndependentBeds: bedIds.filter(
        id =>
          occupied(current.beds[id]) ||
          diff.admissions.some(a => a.bedId === id) ||
          diff.moves.some(m => m.toBedId === id)
      ),
    });
  });

  for (const { encounter, mapped } of candidates) {
    const episodeId = encounter.encounterId;
    if (known.has(episodeId) || !needsReview(episodeId)) continue;
    reviews.push({
      episodeId,
      patient: mapped.patient,
      source: encounter,
      mothers,
      independentBeds: [...bedIds],
      unavailableIndependentBeds: unavailable(),
    });
  }
  const automatic = new Set<string>();
  reviews.forEach(review => {
    const candidate = candidates.find(c => c.encounter.encounterId === review.episodeId);
    if (
      candidate?.maternalAssociationConflict !== 'location-mismatch' ||
      !candidate.mapped.isClinicalCrib ||
      review.patient.bedMode !== 'Cuna' ||
      review.existingKind === 'independent'
    )
      return;
    const [mother, alternative] = review.mothers.filter(
      m =>
        Boolean(m.episodeId.trim()) &&
        m.bedId === candidate.maternalAssociationBedId &&
        (!m.occupiedByEpisodeId || m.occupiedByEpisodeId === review.episodeId)
    );
    if (!mother || alternative) return;
    const { bedId, episodeId } = mother;
    const cribs = candidates.filter(
      c => c.originatedAsClinicalCrib && c.maternalAssociationBedId === bedId
    );
    if (cribs.length !== 1) return;
    review.automaticMother = { bedId, episodeId };
    automatic.add(review.episodeId);
  });
  diff.conflicts = diff.conflicts.filter(
    c => !(c.neonatalAssociationReview && c.source && automatic.has(c.source.encounterId))
  );
  diff.neonatalSourceChanges = diff.neonatalSourceChanges?.filter(c => !automatic.has(c.episodeId));
  return reviews;
};

/** The proven crib rule supersedes old form choices; confirmation still validates identity/CAS. */
export const includeAutomaticMaternalChoices = (
  reviews: NeonatalPlacementReview[],
  choices: NeonatalPlacementResolution[]
): NeonatalPlacementResolution[] => {
  const result = choices.filter(
    c => !reviews.some(r => r.episodeId === c.episodeId && r.automaticMother)
  );
  for (const { episodeId, automaticMother } of reviews) {
    if (automaticMother)
      result.push({
        episodeId,
        kind: 'mother',
        bedId: automaticMother.bedId,
        parentEpisodeId: automaticMother.episodeId,
      });
  }
  return result;
};
