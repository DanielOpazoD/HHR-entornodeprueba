import { reviewedBedChoices } from './bedOccupancyCollisionPolicy';
import {
  isOccupiedCensusPatient as isOccupied,
  isUnavailableForAdmission as hasBedState,
} from './censusReconciliationPredicates';
import type { PatientData } from '@/types/domain/patient';

import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { CensusImportDiff } from '../contracts/censusImportDiff';
import { resolveDailyRecordConflict } from '@/services/repositories/conflictResolutionMatrix';
import { mergePatientData } from '@/services/repositories/conflictResolutionMergeUtils';
import { adoptStoredClinicalDerivedState } from '@/domain/clinical-derived/clinicalDerivedWriteHygiene';
import type { DailyRecordQueuedWriteState } from '@/services/storage/syncQueueTypes';
import { arePatchValuesDeepEqual } from '@/utils/patchValueEquality';

/**
 * Deterministic JSON-like key for structural comparisons in the Rayen import: object keys sorted,
 * undefined object entries omitted, and undefined values (top level or inside arrays) written as null.
 * Not a fingerprint: `canonicalizeClinicalValue` keeps its own encoding for stored clinical identities.
 */
export const stableStringify = (value: unknown): string => {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => left.localeCompare(right));
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`).join(',')}}`;
};

const normalizeStableIdentifier = (value?: string): string =>
  String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase();

const matchesAuthoritativeOccupant = (
  localPatient: PatientData | undefined,
  authoritativePatient: PatientData | undefined
): boolean => {
  if (!hasBedState(localPatient) || !hasBedState(authoritativePatient)) return false;
  if (localPatient.isBlocked || authoritativePatient.isBlocked) {
    return Boolean(localPatient.isBlocked && authoritativePatient.isBlocked);
  }
  const localEpisode = localPatient.clinicalEpisodeId?.trim();
  const authoritativeEpisode = authoritativePatient.clinicalEpisodeId?.trim();
  if (localEpisode && authoritativeEpisode) return localEpisode === authoritativeEpisode;

  const localIdentifier = normalizeStableIdentifier(localPatient.rut);
  const authoritativeIdentifier = normalizeStableIdentifier(authoritativePatient.rut);
  const sameIdentifier = Boolean(localIdentifier && localIdentifier === authoritativeIdentifier);
  const sameAdmissionDay = Boolean(
    localPatient.admissionDate && localPatient.admissionDate === authoritativePatient.admissionDate
  );
  const localAdmissionTime = localPatient.admissionTime?.trim();
  const authoritativeAdmissionTime = authoritativePatient.admissionTime?.trim();
  const sameAdmissionTime = Boolean(
    localAdmissionTime &&
    authoritativeAdmissionTime &&
    localAdmissionTime === authoritativeAdmissionTime
  );
  return sameIdentifier && sameAdmissionDay && sameAdmissionTime;
};

const haveSamePatientContent = (left: PatientData, right: PatientData): boolean => {
  const { bedId: _leftBedId, ...leftContent } = left;
  const { bedId: _rightBedId, ...rightContent } = right;
  return arePatchValuesDeepEqual(leftContent, rightContent);
};

const haveSameMovements = (
  local: Array<{ id?: string }>,
  authoritative: Array<{ id?: string }>
): boolean => {
  if (local.length !== authoritative.length) return false;
  const localMovements = local.map(stableStringify).sort();
  const authoritativeMovements = authoritative.map(stableStringify).sort();
  return localMovements.every((movement, index) => movement === authoritativeMovements[index]);
};

const assertNoPendingLocalStructure = (authoritative: DailyRecord, local: DailyRecord): void => {
  const hasPendingMovement =
    !haveSameMovements(local.discharges, authoritative.discharges) ||
    !haveSameMovements(local.transfers, authoritative.transfers) ||
    !haveSameMovements(local.cma, authoritative.cma);
  const localExtraBeds = [...local.activeExtraBeds].sort();
  const authoritativeExtraBeds = [...authoritative.activeExtraBeds].sort();
  const hasPendingExtraBed =
    localExtraBeds.length !== authoritativeExtraBeds.length ||
    localExtraBeds.some((bedId, index) => bedId !== authoritativeExtraBeds[index]);
  if (hasPendingMovement || hasPendingExtraBed) {
    throw new Error(
      'Hay movimientos locales sin confirmar. Actualiza el censo antes de continuar.'
    );
  }
};

const indexAuthoritativeEpisodes = (authoritative: DailyRecord): Map<string, string> => {
  const episodes = new Map<string, string>();
  Object.entries(authoritative.beds).forEach(([bedId, patient]) => {
    if (!isOccupied(patient) || !patient.clinicalEpisodeId) return;
    const previousBed = episodes.get(patient.clinicalEpisodeId);
    if (previousBed && previousBed !== bedId) {
      throw new Error(
        `El censo autoritativo contiene el episodio ${patient.clinicalEpisodeId} en ${previousBed} y ${bedId}.`
      );
    }
    episodes.set(patient.clinicalEpisodeId, bedId);
  });
  return episodes;
};

/**
 * Retains pending local notes/clinical fields while keeping the remote episode-to-bed placement.
 *
 * The ordinary repository read intentionally unions local and remote state. That is useful for
 * offline editing, but it can temporarily expose one episode in its old and new bed. Structural
 * Rayen persistence must instead use the remote placement as its single base, then carry local
 * content by clinicalEpisodeId before applying the reviewed admissions/moves/egresos.
 */
export const buildRayenStructuralPersistenceBase = (
  authoritative: DailyRecord,
  local: DailyRecord | null,
  diff: CensusImportDiff,
  options: { localWriteState?: DailyRecordQueuedWriteState } = {}
): DailyRecord => {
  const authoritativeEpisodes = indexAuthoritativeEpisodes(authoritative);
  if (!local) return authoritative;

  if (options.localWriteState === 'failed' || options.localWriteState === 'conflict') {
    // A held local edit needs review. It must not trigger a stale-version retry.
    throw Object.assign(
      new Error(
        'Hay cambios locales que no pudieron guardarse. Abre «Recuperar ediciones» en la conexión de Eloísa y vuelve a sincronizar.'
      ),
      {
        code:
          options.localWriteState === 'conflict' ? 'local_write_conflict' : 'local_write_failed',
      }
    );
  }

  const localUpdatedAt = Date.parse(local.lastUpdated);
  const authoritativeUpdatedAt = Date.parse(authoritative.lastUpdated);
  if (!Number.isFinite(localUpdatedAt) || !Number.isFinite(authoritativeUpdatedAt)) {
    if (options.localWriteState === 'active') {
      throw new Error(
        'La versión local pendiente quedó por verificar. Actualiza el censo antes de continuar.'
      );
    }
    return authoritative;
  }

  // A timestamp alone does not prove that this local version is still pending. Only an active
  // exact outbox version may contribute app-managed fields to the structural Rayen commit.
  if (options.localWriteState !== 'active') return authoritative;
  const preferLocalContent = localUpdatedAt >= authoritativeUpdatedAt;

  // An exact active outbox version is unconfirmed regardless of timestamp ordering. Its
  // app-managed fields may be retained, but any structural difference must first be part of the
  // reviewed Rayen plan; otherwise the pending write could later restore stale beds or movements.
  assertNoPendingLocalStructure(authoritative, local);
  const merged = resolveDailyRecordConflict(authoritative, local);
  // The reviewed diff was planned against the authoritative layout. Never carry a local-only
  // occupant into that commit: it was not shown to the user and could also block an approved move.
  const beds: Record<string, PatientData> = { ...authoritative.beds };
  const localByEpisode = new Map<string, PatientData[]>();

  Object.values(local.beds).forEach(patient => {
    if (!isOccupied(patient) || !patient.clinicalEpisodeId) return;
    const candidates = localByEpisode.get(patient.clinicalEpisodeId) ?? [];
    candidates.push(patient);
    localByEpisode.set(patient.clinicalEpisodeId, candidates);
  });

  const collisionTargets = new Map<string, string>();
  const removals = new Set<string>();
  for (const { selected, other, bedId, target, resolution } of reviewedBedChoices(diff)) {
    collisionTargets.set(selected.clinicalEpisodeId, bedId);
    if (target) collisionTargets.set(other.clinicalEpisodeId, target);
    else if (resolution.otherDisposition.kind === 'remove') removals.add(other.clinicalEpisodeId);
  }

  const isReviewedLocalMove = (
    episodeId: string,
    authoritativeBedId: string,
    expectedLocalBedId?: string
  ): boolean => {
    const isLocalTarget = (bed: string) => {
      const patient = local.beds[bed];
      return (
        (!expectedLocalBedId || bed === expectedLocalBedId) &&
        isOccupied(patient) &&
        patient.clinicalEpisodeId === episodeId
      );
    };
    const target = collisionTargets.get(episodeId);
    return (
      (target !== undefined && isLocalTarget(target)) ||
      diff.moves.some(
        move =>
          move.source.encounterId === episodeId &&
          move.fromBedId === authoritativeBedId &&
          isLocalTarget(move.toBedId)
      )
    );
  };

  const isReviewedLocalRemoval = (episodeId: string): boolean => {
    return (
      removals.has(episodeId) &&
      !Object.values(local.beds).some(
        patient => isOccupied(patient) && patient.clinicalEpisodeId?.trim() === episodeId
      )
    );
  };

  const unmatchedLocalBeds = Object.entries(local.beds)
    .filter(([, patient]) => hasBedState(patient))
    .filter(([bedId, patient]) => {
      const episodeId = patient.clinicalEpisodeId?.trim();
      const authoritativeBedId = episodeId ? authoritativeEpisodes.get(episodeId) : undefined;
      if (episodeId && authoritativeBedId) {
        if (bedId === authoritativeBedId) return false;
        return !isReviewedLocalMove(episodeId, authoritativeBedId, bedId);
      }
      return !matchesAuthoritativeOccupant(patient, authoritative.beds[bedId]);
    })
    .map(([bedId]) => bedId);
  const unmatchedAuthoritativeBeds = Object.entries(authoritative.beds)
    .filter(([, patient]) => hasBedState(patient))
    .filter(([bedId, patient]) => {
      if (matchesAuthoritativeOccupant(local.beds[bedId], patient)) return false;
      const episodeId = patient.clinicalEpisodeId?.trim();
      return !(
        episodeId &&
        (isReviewedLocalMove(episodeId, bedId) || isReviewedLocalRemoval(episodeId))
      );
    })
    .map(([bedId]) => bedId);
  const unmatchedBeds = [...new Set([...unmatchedLocalBeds, ...unmatchedAuthoritativeBeds])];
  if (unmatchedBeds.length > 0) {
    throw new Error(
      `Hay cambios locales de cama sin confirmar en ${unmatchedBeds.join(', ')}. Actualiza el censo antes de continuar.`
    );
  }

  if (!preferLocalContent) {
    for (const [episodeId, bedId] of authoritativeEpisodes) {
      const authoritativePatient = authoritative.beds[bedId];
      if (!authoritativePatient) continue;
      const concurrentLocalEdit = (localByEpisode.get(episodeId) ?? []).some(
        localPatient => !haveSamePatientContent(authoritativePatient, localPatient)
      );
      if (concurrentLocalEdit) {
        throw new Error(
          'El censo remoto cambió mientras había datos locales pendientes. Actualiza el censo antes de continuar.'
        );
      }
    }
  }

  Object.entries(authoritative.beds).forEach(([bedId, authoritativePatient]) => {
    const localPatient = local.beds[bedId];
    if (
      !hasBedState(authoritativePatient) ||
      !hasBedState(localPatient) ||
      !matchesAuthoritativeOccupant(localPatient, authoritativePatient)
    ) {
      return;
    }
    if (authoritativePatient.isBlocked && localPatient.isBlocked) {
      beds[bedId] = {
        ...(preferLocalContent ? authoritativePatient : localPatient),
        ...(preferLocalContent ? localPatient : authoritativePatient),
        bedId,
      };
      return;
    }
    beds[bedId] = {
      ...mergePatientData(
        authoritativePatient,
        localPatient,
        preferLocalContent,
        undefined,
        `beds.${bedId}`
      ),
      bedId,
    };
  });

  authoritativeEpisodes.forEach((bedId, episodeId) => {
    let patient = beds[bedId];
    if (!patient) return;
    for (const localPatient of localByEpisode.get(episodeId) ?? []) {
      if (localPatient === local.beds[bedId]) continue;
      patient = mergePatientData(
        patient,
        localPatient,
        preferLocalContent,
        undefined,
        `beds.${bedId}`
      );
    }

    beds[bedId] = { ...patient, bedId, clinicalEpisodeId: episodeId };
  });

  // The beds above are merged again, so on a split day the moved clinical fields are taken from the
  // authoritative day once more (D9); the same record on unmarked days.
  return adoptStoredClinicalDerivedState(
    {
      ...merged,
      date: authoritative.date,
      beds,
      discharges: authoritative.discharges,
      transfers: authoritative.transfers,
      cma: authoritative.cma,
      activeExtraBeds: authoritative.activeExtraBeds,
      // The structural save still compares against the exact remote revision.
      lastUpdated: authoritative.lastUpdated,
    },
    authoritative
  );
};
