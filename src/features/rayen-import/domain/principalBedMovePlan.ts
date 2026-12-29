import {
  isOccupiedCensusPatient as isOccupied,
  isUnavailableForAdmission,
} from './censusReconciliationPredicates';
import type { PatientData } from '@/types/domain/patient';

import type {
  AdmissionEntry,
  ConflictEntry,
  MoveEntry,
  UpdateEntry,
} from '../contracts/censusImportDiff';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { RayenEncounter } from '../contracts/rayenSnapshot';
import type { ActivePrincipalPlacement } from './bedOccupancyCollisionPolicy';
import {
  hasCompatibleSourceDocumentType,
  normalizePatientRut,
  hasUnverifiedCmaAliasIdentity,
  type CurrentPatientRef,
} from './censusPatientIdentityIndex';

export interface PrincipalBedPlacementIntent {
  sourceBedId?: string;
  targetBedId: string;
}

/** Placements already filtered for the requested census day and recorded outcomes. */
export const activePrincipalBedPlacementIntents = (
  placements: ActivePrincipalPlacement[],
  findCurrent: (encounter: RayenEncounter) => CurrentPatientRef | undefined
): PrincipalBedPlacementIntent[] =>
  placements.flatMap(({ encounter, mapped }) => {
    const match = findCurrent(encounter);
    if (!mapped.bedId || hasUnverifiedCmaAliasIdentity(match, mapped.bedId, mapped.patient))
      return [];
    return [{ sourceBedId: match?.bedId, targetBedId: mapped.bedId }];
  });

/**
 * Resolves which source beds are guaranteed to be vacated by a batch of principal-patient moves.
 * Chains and swaps are valid; a chain ending in an occupant that does not move is rejected from
 * the tail backwards. Duplicate source or destination claims are never considered feasible.
 */
export const feasiblePrincipalMoveSourceBedIds = (
  intents: PrincipalBedPlacementIntent[],
  beds: DailyRecord['beds']
): ReadonlySet<string> => {
  if (!intents.length) return new Set();
  const targetCounts = new Map<string, number>();
  const sourceCounts = new Map<string, number>();
  for (const { sourceBedId, targetBedId } of intents) {
    targetCounts.set(targetBedId, (targetCounts.get(targetBedId) ?? 0) + 1);
    if (sourceBedId) sourceCounts.set(sourceBedId, (sourceCounts.get(sourceBedId) ?? 0) + 1);
  }
  const destinations = new Map<string, string>();
  for (const { sourceBedId, targetBedId } of intents) {
    if (
      sourceBedId &&
      sourceBedId !== targetBedId &&
      sourceCounts.get(sourceBedId) === 1 &&
      targetCounts.get(targetBedId) === 1
    ) {
      destinations.set(sourceBedId, targetBedId);
    }
  }
  let size: number;
  do {
    size = destinations.size;
    for (const [from, to] of destinations) {
      if (beds[to]?.isBlocked || (isUnavailableForAdmission(beds[to]) && !destinations.has(to)))
        destinations.delete(from);
    }
  } while (size !== destinations.size);
  return new Set(destinations.keys());
};

export const matchesBedMoveSource = (patient: PatientData, move: MoveEntry): boolean => {
  if (patient.clinicalEpisodeId) return patient.clinicalEpisodeId === move.source.encounterId;
  const rut = normalizePatientRut(patient.rut);
  return (
    !!rut &&
    rut === normalizePatientRut(move.rut) &&
    hasCompatibleSourceDocumentType(patient, move.source)
  );
};

export const unverifiedCmaAliasConflict = (
  bedId: string,
  patient: PatientData,
  source: RayenEncounter
): ConflictEntry => ({
  bedId,
  patientName: patient.patientName,
  source,
  code: 'principal-bed-collision',
  reason: 'Falta confirmar el episodio o el sello de ingreso antes de separar la ubicación CMA.',
});

export const occupiedLocalBedConflict = (
  current: DailyRecord,
  bedId: string,
  patient: Pick<PatientData, 'rut' | 'patientName'>,
  source: RayenEncounter
): ConflictEntry | null => {
  const occupant = current.beds[bedId];
  const orphanCrib = occupant?.clinicalCrib;
  if (occupant?.isBlocked)
    return {
      bedId,
      rut: patient.rut,
      patientName: patient.patientName,
      source,
      code: 'unconfirmed-principal-bed',
      reason: `La cama ${bedId} está bloqueada. Revisa su disponibilidad en el censo.`,
    };
  if (isOccupied(occupant)) {
    return {
      bedId,
      rut: patient.rut,
      patientName: patient.patientName,
      source,
      code: 'occupied-local-bed',
      reason: `La cama ${bedId} ya está ocupada por ${occupant.patientName} en el censo local.`,
    };
  }
  return isOccupied(orphanCrib)
    ? {
        bedId,
        rut: patient.rut,
        patientName: patient.patientName,
        source,
        code: 'occupied-local-bed',
        reason: `La cama ${bedId} tiene una cuna RN activa (${orphanCrib.patientName}) en el censo local.`,
      }
    : null;
};

export const blockedPrincipalMoveConflict = (
  current: DailyRecord,
  sourceBedId: string,
  targetBedId: string,
  patient: PatientData,
  source: RayenEncounter,
  blockedMoveUpdate?: UpdateEntry
): ConflictEntry => {
  const blockedMove: MoveEntry = {
    fromBedId: sourceBedId,
    toBedId: targetBedId,
    rut: patient.rut,
    patientName: patient.patientName,
    source,
  };
  const occupiedConflict = occupiedLocalBedConflict(current, targetBedId, patient, source);
  if (occupiedConflict) {
    return {
      ...occupiedConflict,
      blockedMove,
      ...(blockedMoveUpdate ? { blockedMoveUpdate } : {}),
    };
  }
  return {
    bedId: targetBedId,
    rut: patient.rut,
    patientName: patient.patientName,
    code: 'principal-bed-collision',
    reason: `El movimiento a ${targetBedId} no es único en Rayen y requiere revisión.`,
    source,
    blockedMove,
    ...(blockedMoveUpdate ? { blockedMoveUpdate } : {}),
  };
};

/**
 * Keeps admissions into a currently occupied bed only when an accepted move actually vacates it.
 * The earlier graph calculation proves feasibility; this final pass proves that reconciliation
 * emitted the corresponding move after target claims and other clinical guards were applied.
 */
export const finalizeAdmissionsAgainstAcceptedMoves = (
  current: DailyRecord,
  admissions: AdmissionEntry[],
  moves: MoveEntry[]
): { admissions: AdmissionEntry[]; conflicts: ConflictEntry[] } => {
  const acceptedMoveSources = new Set(moves.map(move => move.fromBedId));
  const conflicts: ConflictEntry[] = [];
  const safeAdmissions = admissions.filter(admission => {
    const conflict = admission.source
      ? occupiedLocalBedConflict(current, admission.bedId, admission.patient, admission.source)
      : null;
    if (!conflict || acceptedMoveSources.has(admission.bedId)) return true;
    conflicts.push({ ...conflict, blockedAdmission: admission });
    return false;
  });
  return { admissions: safeAdmissions, conflicts };
};
