import type { PatientData } from '@/types/domain/patient';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { CensusImportDiff } from '../contracts/censusImportDiff';
import type { EgresoReportRow } from '../contracts/egresoReport';
import { isSameDocument, isSameDocumentBeforeLetterRule, normalizeRut } from '@/utils/rutUtils';
import { reportRowStamp, isLaterEgresoRow } from './egresoReportStamps';
import {
  hasRecordedDifferentEpisode,
  type OccupiedBedEvidence,
  type OccupiedClinicalCrib,
} from './egresoReportOccupancy';

export {
  correctedStamp,
  reportRowStamp,
  isLaterEgresoRow,
  parsePrintedReportStamp,
  reportEgresoFromRow,
  reportPredatesAdmission,
  resolveReportDischarge,
  toIsoDay,
  type CmaOriginEvidence,
  type ReportEgresoStamp,
} from './egresoReportStamps';
export {
  collectRecordedMovementRuns,
  findOccupiedBed,
  findOccupiedClinicalCrib,
  hasRecordedDifferentEpisode,
  hasRecordedMovement,
  indexPrincipalBeds,
  occupiedBedsByRun,
  occupiedClinicalCribsByRun,
  unchangedClinicalCribEpisodes,
  type OccupiedBedEvidence,
  type OccupiedClinicalCrib,
} from './egresoReportOccupancy';

export const firstKnownEpisode = (...episodes: (string | undefined)[]): string => {
  for (const value of episodes) {
    const episode = String(value ?? '').trim();
    if (episode) return episode;
  }
  return '';
};

/** Prefers episode evidence observed during this reconciliation over a legacy stored value. */
export const resolveActiveEpisode = (
  diff: CensusImportDiff,
  document: string,
  storedEpisode?: string
): string => {
  if (!normalizeRut(document)) return String(storedEpisode ?? '').trim();
  const sameDocument = (rut?: string) => isSameDocumentBeforeLetterRule(rut, document);
  const admission = diff.admissions.find(entry => sameDocument(entry.patient.rut));
  const move = diff.moves.find(entry => sameDocument(entry.rut));
  const update = diff.updates.find(entry => sameDocument(entry.rut));
  const pending = diff.pendingAdministrativeDischarges.find(entry => sameDocument(entry.rut));
  return firstKnownEpisode(
    admission?.source?.encounterId,
    admission?.patient.clinicalEpisodeId,
    move?.source.encounterId,
    update?.source?.encounterId,
    pending?.encounterId,
    pending?.source?.encounterId,
    storedEpisode
  );
};

export const createReportEpisodeMatcher = (rows: ReadonlyMap<string, EgresoReportRow>) => {
  const episodes = new Set<string>();
  const documents: string[] = [];
  for (const row of rows.values()) {
    if (row.encounterId) episodes.add(row.encounterId);
    else documents.push(row.run);
  }
  // Only a row without an episode can match by document alone.
  return (rut?: string, episodeId?: string): boolean =>
    episodes.has(String(episodeId ?? '').trim()) ||
    documents.some(document => isSameDocumentBeforeLetterRule(document, rut));
};

export const selectReportRowsByEpisode = (
  rows: EgresoReportRow[],
  activeEpisodeForRun: (document: string) => string,
  sourceDocuments: ReadonlyMap<EgresoReportRow, string> = new Map()
): Map<string, EgresoReportRow> => {
  const byIdentity = new Map<string, EgresoReportRow>();
  for (const row of rows) {
    const run = normalizeRut(row.run);
    const episode = String(row.encounterId ?? '').trim();
    const documentKey = !episode
      ? [...byIdentity].find(
          ([, candidate]) =>
            !candidate.encounterId &&
            isSameDocument(
              sourceDocuments.get(candidate) ?? candidate.run,
              sourceDocuments.get(row) ?? row.run
            )
        )?.[0]
      : undefined;
    const key = episode
      ? `episode:${episode}`
      : (documentKey ?? `${run}|document:${byIdentity.size}`);
    const previous = byIdentity.get(key);
    if (previous) {
      const stamp = reportRowStamp(row);
      const prior = reportRowStamp(previous);
      if (
        !isLaterEgresoRow(
          `${stamp.correctedDay}T${stamp.correctedTime}`,
          stamp.correctedCalendarDay,
          `${prior.correctedDay}T${prior.correctedTime}`,
          prior.correctedCalendarDay
        )
      )
        continue;
    }
    byIdentity.set(key, row);
  }
  const exactActiveDocuments = [...byIdentity.values()]
    .filter(
      row =>
        Boolean(normalizeRut(row.run)) &&
        Boolean(row.encounterId) &&
        row.encounterId === activeEpisodeForRun(row.run)
    )
    .map(row => row.run);
  for (const [key, row] of byIdentity) {
    const episode = String(row.encounterId ?? '').trim();
    if (
      !episode &&
      normalizeRut(row.run) &&
      exactActiveDocuments.some(document => isSameDocumentBeforeLetterRule(document, row.run))
    )
      byIdentity.delete(key);
  }
  return byIdentity;
};

export const hasPlannedPatientIdentity = (
  diff: CensusImportDiff,
  run: string,
  episodeId: string
): boolean => {
  const hasRun = Boolean(normalizeRut(run));
  const matches = (rut?: string, episode?: string) =>
    (Boolean(episodeId) && episode === episodeId) ||
    (hasRun && isSameDocumentBeforeLetterRule(rut, run));
  return (
    diff.admissions.some(entry => matches(entry.patient.rut, entry.source?.encounterId)) ||
    diff.updates.some(entry => matches(entry.rut, entry.source?.encounterId)) ||
    diff.moves.some(entry => matches(entry.rut, entry.source?.encounterId)) ||
    diff.pendingAdministrativeDischarges.some(
      entry =>
        matches(entry.rut, entry.source?.encounterId) ||
        (Boolean(episodeId) && entry.encounterId === episodeId)
    ) ||
    diff.conflicts.some(entry => matches(entry.rut, entry.source?.encounterId))
  );
};

export const findPlannedPatientByEpisode = (
  diff: CensusImportDiff,
  record: DailyRecord,
  episodeId: string
): PatientData | undefined => {
  const admission = diff.admissions.find(entry => entry.source?.encounterId === episodeId);
  if (admission) return admission.patient;
  const update = diff.updates.find(entry => entry.source?.encounterId === episodeId);
  if (update) return update.patient;
  const move = diff.moves.find(entry => entry.source.encounterId === episodeId);
  if (move) return record.beds[move.fromBedId] ?? record.beds[move.toBedId];
  const pending = diff.pendingAdministrativeDischarges.find(
    entry => entry.encounterId === episodeId || entry.source?.encounterId === episodeId
  );
  return pending ? record.beds[pending.bedId] : undefined;
};

export const findPlannedBedByEpisode = (
  diff: CensusImportDiff,
  episodeId?: string
): string | undefined =>
  diff.admissions.find(entry => entry.source?.encounterId === episodeId)?.bedId ??
  diff.moves.find(entry => entry.source.encounterId === episodeId)?.toBedId;

export const episodeLessReportConflict = (
  diff: CensusImportDiff,
  record: DailyRecord,
  row: EgresoReportRow,
  current?: OccupiedBedEvidence,
  currentCrib?: OccupiedClinicalCrib
): CensusImportDiff['conflicts'][number] | null => {
  if (row.encounterId) return null;
  const activeCrib = diff.activeClinicalCribs?.find(crib =>
    isSameDocumentBeforeLetterRule(crib.patient.rut, row.run)
  );
  const storedEpisode = String(
    current?.clinicalEpisodeId ??
      activeCrib?.source.encounterId ??
      activeCrib?.patient.clinicalEpisodeId ??
      currentCrib?.patient.clinicalEpisodeId ??
      ''
  ).trim();
  const activeEpisode = resolveActiveEpisode(diff, row.run, storedEpisode);
  if (!hasRecordedDifferentEpisode(record, row.run, activeEpisode)) return null;
  const patientName = current?.patientName ?? currentCrib?.patient.patientName;
  return {
    bedId: current?.bedId ?? currentCrib?.parentBedId ?? null,
    rut: row.run,
    patientName,
    reason: `El informe de Gestión de Camas no identifica el episodio activo de ${patientName ?? row.patientName}; se requiere revisión antes de egresar.`,
  };
};
