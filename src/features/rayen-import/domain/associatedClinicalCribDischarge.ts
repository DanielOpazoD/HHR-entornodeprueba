import { clinicalCribConflictBeds } from './clinicalCribConflictBeds';

import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { CensusImportDiff, DischargeEntry } from '../contracts/censusImportDiff';
import { hasRecordedMovement } from './egresoReportPolicy';
import type { OccupiedClinicalCrib } from './egresoReportPolicy';
import type { PromotionCandidate } from './egresoReportEligibility';
import { isSameDocumentBeforeLetterRule, normalizeRut } from '@/utils/rutUtils';
import type { DischargeData } from '@/types/domain/movements';
import { recordedOutcomeEpisodeId } from './censusDischargeHistory';

const episodeIdOf = (value: unknown): string => String(value ?? '').trim();

/** Manual or legacy HHR episode IDs never come from Eloísa and cannot be discharged by snapshot absence. */
export const isLocalSyntheticEpisodeId = (value: unknown): boolean => {
  const id = episodeIdOf(value);
  return id.startsWith('ep_') || id.startsWith('legacy_ep_') || id.startsWith('rn_');
};

/** An already recorded maternal alta can be completed, never duplicated or re-timed. */
export const recordedMaternalDischarge = (record: DailyRecord, entry: DischargeEntry) => {
  const episode = episodeIdOf(entry.encounterId ?? entry.source?.encounterId);
  if (
    !episode ||
    entry.kind !== 'alta' ||
    entry.status !== 'Vivo' ||
    entry.reason !== 'administrative-discharge' ||
    (entry.correctedDay && entry.correctedDay !== record.date.slice(0, 10))
  )
    return undefined;
  const matches = record.discharges.filter(
    row =>
      !row.deletedAt &&
      !row.isNested &&
      row.status === 'Vivo' &&
      episodeIdOf(recordedOutcomeEpisodeId(row)) === episode
  );
  return matches.length === 1 ? matches[0] : undefined;
};

/** Keep a recorded maternal stamp and a single undo snapshot for the associated RN. */
export const appendAssociatedClinicalCribDischarge = (
  discharges: DischargeData[],
  recordedMother: DischargeData | undefined,
  associated: DischargeData
): void => {
  discharges.push(
    recordedMother
      ? {
          ...associated,
          time: recordedMother.time,
          movementDate: recordedMother.movementDate,
          movementDateSource: recordedMother.movementDateSource,
        }
      : associated
  );
  const snapshot = recordedMother?.originalData;
  if (
    !recordedMother ||
    !snapshot?.clinicalCrib ||
    !associated.clinicalEpisodeId ||
    snapshot.clinicalCrib.clinicalEpisodeId !== associated.clinicalEpisodeId
  )
    return;
  const index = discharges.findIndex(row => row.id === recordedMother.id);
  if (index >= 0) {
    discharges[index] = {
      ...recordedMother,
      originalData: { ...snapshot, clinicalCrib: undefined },
    };
  }
};

const samePrincipal = (
  patient: { clinicalEpisodeId?: string; rut?: string } | undefined,
  entry: DischargeEntry
): boolean => {
  if (!patient) return false;
  const entryEpisode = episodeIdOf(entry.encounterId ?? entry.source?.encounterId);
  const patientEpisode = episodeIdOf(patient.clinicalEpisodeId);
  if (entryEpisode && patientEpisode) return entryEpisode === patientEpisode;
  return Boolean(normalizeRut(entry.rut)) && isSameDocumentBeforeLetterRule(entry.rut, patient.rut);
};

const parentBedCandidates = (
  diff: CensusImportDiff,
  entry: DischargeEntry,
  record: DailyRecord
): string[] => {
  const candidates = [entry.bedId];
  for (const move of diff.moves) {
    if (move.toBedId !== entry.bedId || !samePrincipal(record.beds[move.fromBedId], entry))
      continue;
    candidates.push(move.fromBedId);
  }
  return [...new Set(candidates)];
};

const activeClinicalEpisodes = (diff: CensusImportDiff): Set<string> =>
  new Set(
    [
      ...(diff.activeClinicalEpisodeIds ?? []),
      ...(diff.activeClinicalCribs ?? []).flatMap(entry => [
        entry.source.encounterId,
        entry.patient.clinicalEpisodeId,
      ]),
    ]
      .map(episodeIdOf)
      .filter(Boolean)
  );

export const buildClinicalCribPromotionCandidates = (
  diff: CensusImportDiff,
  occupiedCribs: ReadonlyMap<string, OccupiedClinicalCrib>
): Map<string, PromotionCandidate> => {
  const candidates = new Map<string, PromotionCandidate>();
  for (const crib of diff.activeClinicalCribs ?? []) candidates.set(crib.parentBedId, crib);

  const activeEpisodes = activeClinicalEpisodes(diff);
  for (const crib of occupiedCribs.values()) {
    if (!crib.parent?.rut) continue;
    const cribEpisode = episodeIdOf(crib.patient.clinicalEpisodeId);
    // A complete snapshot is authoritative for Eloísa episodes, but local manual/legacy cribs
    // (`ep_` / `legacy_ep_`) are never in Eloísa and must stay visible for explicit maternal review.
    if (
      diff.snapshotComplete === true &&
      !activeEpisodes.has(cribEpisode) &&
      !isLocalSyntheticEpisodeId(cribEpisode)
    )
      continue;
    const parentMove = diff.moves.find(
      entry =>
        entry.fromBedId === crib.parentBedId &&
        isSameDocumentBeforeLetterRule(entry.rut, crib.parent.rut)
    );
    const parentBedId = parentMove?.toBedId ?? crib.parentBedId;
    if (!candidates.has(parentBedId)) {
      candidates.set(parentBedId, {
        principalRut: crib.parent.rut,
        patient: crib.patient,
      });
    }
  }
  return candidates;
};

/**
 * Attaches a traceable, non-statistical newborn departure to a confirmed maternal discharge.
 * Absence is used only with a complete Ficha snapshot and an exact Eloisa episode id. If any crib
 * placement is ambiguous, the existing conflict remains authoritative and no inference is made.
 */
export const attachAssociatedClinicalCribDischarges = (
  diff: CensusImportDiff,
  discharges: DischargeEntry[],
  record: DailyRecord
): DischargeEntry[] => {
  // An explicit newborn outcome on or before this census day (including an independent historical
  // egreso filed to an earlier day) takes precedence so a newborn never receives a duplicate copy.
  const reportedEpisodes = new Map<string, string | undefined>();
  for (const report of diff.reportEgresos ?? []) {
    if (report.correctedDay && report.correctedDay > record.date) continue;
    const id = episodeIdOf(report.encounterId);
    if (id && !reportedEpisodes.has(id)) reportedEpisodes.set(id, report.correctedDay);
  }
  const withIndependentOutcome = (
    entry: DischargeEntry,
    clinicalEpisodeId: string
  ): DischargeEntry => {
    const isHistorical = Boolean(entry.correctedDay && entry.correctedDay < record.date);
    if (!isHistorical) return entry;
    const correctedDay = reportedEpisodes.get(clinicalEpisodeId);
    return {
      ...entry,
      independentClinicalCribOutcome: {
        clinicalEpisodeId,
        ...(correctedDay ? { correctedDay } : {}),
      },
    };
  };
  const independentDischarges = discharges.map(entry => {
    const associatedId = episodeIdOf(entry.associatedClinicalCrib?.clinicalEpisodeId);
    if (associatedId && reportedEpisodes.has(associatedId)) {
      return withIndependentOutcome({ ...entry, associatedClinicalCrib: undefined }, associatedId);
    }
    if (
      entry.correctedDay &&
      entry.correctedDay < record.date &&
      !entry.independentClinicalCribOutcome
    ) {
      const candidateBeds = parentBedCandidates(diff, entry, record);
      const parentBedId = candidateBeds.find(bedId => samePrincipal(record.beds[bedId], entry));
      const crib = parentBedId ? record.beds[parentBedId]?.clinicalCrib : undefined;
      const cribEpisodeId = episodeIdOf(crib?.clinicalEpisodeId);
      if (crib?.patientName?.trim() && cribEpisodeId && reportedEpisodes.has(cribEpisodeId)) {
        return withIndependentOutcome(entry, cribEpisodeId);
      }
    }
    return entry;
  });
  if (diff.snapshotComplete !== true) return independentDischarges;

  const activeEpisodes = activeClinicalEpisodes(diff);
  const conflictedParentBeds = clinicalCribConflictBeds(diff, record);

  return independentDischarges.map(entry => {
    const candidateBeds = parentBedCandidates(diff, entry, record);
    if (
      entry.kind !== 'alta' ||
      entry.status !== 'Vivo' ||
      candidateBeds.some(bedId => conflictedParentBeds.has(bedId))
    ) {
      return entry;
    }

    const parentBedId = candidateBeds.find(bedId => samePrincipal(record.beds[bedId], entry));
    const crib = parentBedId ? record.beds[parentBedId]?.clinicalCrib : undefined;
    const clinicalEpisodeId = episodeIdOf(crib?.clinicalEpisodeId);
    if (
      !crib?.patientName?.trim() ||
      !clinicalEpisodeId ||
      isLocalSyntheticEpisodeId(clinicalEpisodeId) ||
      activeEpisodes.has(clinicalEpisodeId) ||
      reportedEpisodes.has(clinicalEpisodeId)
    ) {
      return entry;
    }
    if (hasRecordedMovement(record, crib.rut, clinicalEpisodeId)) return entry;

    return {
      ...entry,
      associatedClinicalCrib: {
        clinicalEpisodeId,
        patientName: crib.patientName,
        rut: crib.rut,
      },
    };
  });
};
