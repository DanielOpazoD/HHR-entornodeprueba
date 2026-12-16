import { toIsoDay } from './censusDayPolicy';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { CensusImportDiff } from '../contracts/censusImportDiff';
import type { EgresoReportRow } from '../contracts/egresoReport';
import { normalizedName } from './previousCensusEgresoCandidates';
import {
  isValidRut,
  isSameDocument,
  isSameDocumentBeforeLetterRule,
  normalizeRut,
} from '@/utils/rutUtils';
import { calendarDateForMovement } from '@/utils/movementCalendarDate';
import { recordedOutcomeEpisodeId } from './censusDischargeHistory';
import {
  resolveReportedOccupant,
  reportRowStamp,
  episodeLessReportConflict,
  findOccupiedClinicalCrib,
  findPlannedPatientByEpisode,
  hasRecordedMovement,
  indexReportOccupancy,
  reportPredatesAdmission,
  resolveActiveEpisode,
  type ReportEgresoStamp,
} from './egresoReportPolicy';
import { withCensusConflicts } from './censusImportDiffFactory';
import { reportClocks } from './egresoReportStamps';
import { pushUniqueConflict } from './egresoReportConflicts';
import { resolveReportBedId, resolveReportCribParentBedId } from '../mapping/resolveReportBed';

export type PromotionCandidate = {
  principalRut?: string;
  patient: NonNullable<DailyRecord['beds'][string]>;
  source?: CensusImportDiff['admissions'][number]['source'];
};

/**
 * Links an episode-less report row to the current local occupant only for an explicit bed
 * turnover: the administrative row identifies that occupant by RUN and physical bed, its stamp
 * follows the stored admission, and exactly one different patient is waiting for that same bed.
 * The later apply still verifies the full stored occupant fingerprint before clearing the bed.
 */
const resolveLocalBedTurnoverEgreso = (
  diff: CensusImportDiff,
  { row, current, reportedBedId, reportedEpisode }: RowContext,
  stamp: ReportEgresoStamp,
  rowsSharingRun: number,
  cribOccupied: boolean
): EgresoReportRow | null => {
  if (
    !current?.clinicalEpisodeId?.trim() ||
    Boolean(resolveReportCribParentBedId(row.bedLabel)) ||
    cribOccupied ||
    rowsSharingRun !== 1 ||
    (reportedEpisode && reportedEpisode !== current.clinicalEpisodeId) ||
    !isSameDocumentBeforeLetterRule(row.run, current.rut) ||
    reportedBedId !== current.bedId ||
    reportPredatesAdmission(stamp, current)
  ) {
    return null;
  }

  const hasDepartureSignal = diff.pendingAdministrativeDischarges.some(pending => {
    if (pending.bedId !== current.bedId) return false;
    const pendingEpisode = String(pending.encounterId ?? pending.source?.encounterId ?? '').trim();
    return Boolean(pendingEpisode && pendingEpisode === current.clinicalEpisodeId);
  });
  if (!hasDepartureSignal) return null;

  const replacements = diff.conflicts.filter(
    conflict =>
      conflict.code === 'occupied-local-bed' &&
      conflict.bedId === current.bedId &&
      Boolean(conflict.blockedAdmission)
  );
  if (replacements.length !== 1) return null;
  const incomingDocument = replacements[0]?.blockedAdmission?.patient.rut;
  if (
    !normalizeRut(incomingDocument) ||
    !normalizeRut(current.rut) ||
    isSameDocumentBeforeLetterRule(incomingDocument, current.rut)
  )
    return null;

  return {
    ...row,
    encounterId: current.clinicalEpisodeId,
    exactEpisodeVerification: 'local-bed-turnover',
  };
};

const CLOCK_STAMP = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/;

const reportMovements = (record: DailyRecord, recordDay: string) => {
  // Discharges and transfers already share the same fields. Only CMA stores a discharge clock.
  return [
    ...(record.discharges ?? []),
    ...(record.transfers ?? []),
    ...(record.cma ?? []).map(movement => ({
      ...movement,
      bedId: movement.originalBedId ?? '',
      movementDate:
        recordDay && movement.dischargeTime
          ? calendarDateForMovement(recordDay, movement.dischargeTime)
          : undefined,
      time: movement.dischargeTime,
      isNested: false,
    })),
  ];
};

interface ActiveEpisodeEvidence {
  bedId: string;
  clinicalEpisodeId?: string;
  admissionDate?: string;
  admissionTime?: string;
  isNested: boolean;
}

/**
 * Bulk cells may mix clock conventions, so the row counts under its printed clock or the converted
 * one (including mainland/Rapa Nui midnight rollovers). The order against the admission uses only
 * the stored times, which are exact evidence. Covers discharges, transfers and CMA outcomes.
 */
const isAppliedDischargeOfEarlierEpisode = (
  movements: () => ReturnType<typeof reportMovements>,
  context: RowContext
): boolean => {
  const { row, corrected } = context;
  const activeSubject = resolveActiveEpisodeEvidence(context);
  if (!activeSubject?.bedId) return false;
  const activeEpisode = activeSubject.clinicalEpisodeId?.trim();
  const admission = `${toIsoDay(activeSubject.admissionDate ?? '')}T${activeSubject.admissionTime ?? ''}`;
  if (!activeEpisode || !CLOCK_STAMP.test(admission)) return false;
  const { printed, converted } = reportClocks(row, corrected);
  if (!printed) return false;
  return movements().some(movement => {
    const episode = recordedOutcomeEpisodeId(movement)?.trim();
    const applied = `${movement.movementDate}T${movement.time}`;
    return (
      !movement.deletedAt &&
      (movement.isNested === true) === activeSubject.isNested &&
      isSameDocumentBeforeLetterRule(movement.rut, row.run) &&
      movement.bedId === activeSubject.bedId &&
      Boolean(episode) &&
      episode !== activeEpisode &&
      CLOCK_STAMP.test(applied) &&
      (applied === printed || applied === converted) &&
      applied < admission
    );
  });
};

const resolveRowContext = (
  row: EgresoReportRow,
  diff: CensusImportDiff,
  { occupied, occupiedCribs }: ReturnType<typeof indexReportOccupancy>
) => {
  const run = normalizeRut(row.run);
  const reportedEpisode = String(row.encounterId ?? '').trim();
  const reportedBedId = resolveReportBedId(row.bedLabel);
  const unverifiedWithoutEpisode =
    row.exactEpisodeVerification === 'unverified' && !reportedEpisode;
  // This only scopes an unverified row's review. It never authorizes a discharge;
  // the later exact-episode lookup must still confirm that bed's occupant.
  const current = unverifiedWithoutEpisode
    ? reportedBedId
      ? [...occupied.values()].find(
          patient => patient.bedId === reportedBedId && isSameDocument(patient.rut, row.run)
        )
      : undefined
    : resolveReportedOccupant(occupied, occupiedCribs, row.run, reportedEpisode);
  const currentCrib = unverifiedWithoutEpisode
    ? [...occupiedCribs.values()].find(
        crib =>
          crib.parentBedId === reportedBedId &&
          Boolean(run) &&
          isSameDocument(crib.patient.rut, row.run)
      )
    : findOccupiedClinicalCrib(occupiedCribs, row.run, reportedEpisode);
  const corrected = reportRowStamp(row);
  const { correctedDay: iso, correctedTime: hhmm, correctedCalendarDay: calendarIso } = corrected;
  const stamp = iso && hhmm ? { iso, hhmm, calendarIso } : null;
  const matches = (entry: PromotionCandidate) =>
    (Boolean(reportedEpisode) && entry.source?.encounterId === reportedEpisode) ||
    (Boolean(run) && isSameDocumentBeforeLetterRule(entry.patient.rut, row.run));
  const activeCrib = diff.activeClinicalCribs?.find(matches);
  const provisional = diff.admissions.find(matches);
  return {
    row,
    run,
    reportedEpisode,
    reportedBedId,
    unverifiedWithoutEpisode,
    current,
    currentCrib,
    stamp,
    corrected,
    activeCrib,
    provisional,
  };
};

type RowContext = ReturnType<typeof resolveRowContext>;

const resolveActiveEpisodeEvidence = ({
  row,
  current,
  currentCrib,
  provisional,
  activeCrib,
  reportedBedId,
}: RowContext): ActiveEpisodeEvidence | undefined => {
  // A mother and newborn may share a document. Only a unique name selects one of them.
  let useCrib = Boolean(currentCrib);
  if (current && currentCrib) {
    const name = normalizedName(row.patientName);
    if (!name) return undefined;
    useCrib = normalizedName(currentCrib.patient.patientName) === name;
    if (useCrib === (normalizedName(current.patientName) === name)) return undefined;
  }
  if (currentCrib && useCrib) {
    const { clinicalEpisodeId, admissionDate, admissionTime } = currentCrib.patient;
    return {
      bedId: currentCrib.parentBedId,
      clinicalEpisodeId,
      admissionDate,
      admissionTime,
      isNested: true,
    };
  }
  if (current) return { ...current, isNested: false };

  const planned = provisional ?? activeCrib;
  if (!reportedBedId || !planned) return undefined;
  const { patient, source } = planned;
  return {
    bedId: reportedBedId,
    clinicalEpisodeId: source?.encounterId ?? patient.clinicalEpisodeId,
    admissionDate: patient.admissionDate,
    admissionTime: patient.admissionTime,
    isNested: !provisional,
  };
};

const collectReportRows = (
  diff: CensusImportDiff,
  reportRows: EgresoReportRow[],
  record: DailyRecord,
  recordDay: string
) => {
  let history: ReturnType<typeof reportMovements> | undefined;
  const movements = () => (history ??= reportMovements(record, recordDay));
  const exactEpisodes = new Set<string>();
  const occupancy = indexReportOccupancy(record);
  // Count only usable events. Preserve source order, including invalid rows that need review.
  const stampedRowsByRun = new Map<string, number>();
  const stampedRowsByBed = new Map<string, number>();
  const runsWithUnknownBed = new Set<string>();
  const candidates: RowContext[] = [];
  for (const row of reportRows) {
    const context = resolveRowContext(row, diff, occupancy);
    const { run, reportedEpisode, stamp, reportedBedId } = context;
    if (!run && !reportedEpisode) continue;
    if (stamp) {
      if (!recordDay || stamp.iso > recordDay) continue;
      if (reportedEpisode) exactEpisodes.add(reportedEpisode);
      else if (isAppliedDischargeOfEarlierEpisode(movements, context)) continue;
    }
    candidates.push(context);
    if (!stamp || !run) continue;
    stampedRowsByRun.set(run, (stampedRowsByRun.get(run) ?? 0) + 1);
    if (reportedBedId && record.beds[reportedBedId]) {
      const key = `${run}|${reportedBedId}`;
      stampedRowsByBed.set(key, (stampedRowsByBed.get(key) ?? 0) + 1);
    } else runsWithUnknownBed.add(run);
  }

  return {
    occupancy,
    candidates,
    stampedRowsByRun,
    stampedRowsByBed,
    runsWithUnknownBed,
    exactEpisodes,
  };
};

/**
 * Filters report rows that have enough episode and temporal evidence to affect the census.
 * Invalid or ambiguous rows stay visible as review conflicts instead of vacating a bed.
 */
export const selectEligibleEgresoRows = (
  diff: CensusImportDiff,
  reportRows: EgresoReportRow[],
  record: DailyRecord
) => {
  const recordDay = toIsoDay(record.date);
  const report = collectReportRows(diff, reportRows, record, recordDay);
  const rows: EgresoReportRow[] = [];
  const sourceDocuments = new Map<EgresoReportRow, string>();
  const conflicts = [...diff.conflicts];
  // Repeated diagnoses can share a recorded crib exit only for the same event.
  const explainedCribMovements = new Map<number, string>();
  const alreadyRecorded = (context: RowContext, stamp: ReportEgresoStamp) => {
    const { row, run, reportedEpisode, reportedBedId, unverifiedWithoutEpisode } = context;
    if (unverifiedWithoutEpisode && stamp.iso < recordDay) return true;
    if (reportedEpisode) return hasRecordedMovement(record, '', reportedEpisode);
    const name = isValidRut(row.run) ? '' : normalizedName(row.patientName);
    if (name) {
      const event = `${row.run}|${row.fechaEgreso}|${row.bedLabel ?? ''}`;
      const day = calendarDateForMovement(stamp.iso, stamp.hhmm);
      const index = (record.discharges ?? []).findIndex(
        (movement, i) =>
          (explainedCribMovements.get(i) ?? event) === event &&
          !movement.deletedAt &&
          movement.isNested &&
          movement.bedId === reportedBedId &&
          !movement.rut?.trim() &&
          ((stamp.calendarIso && movement.movementDate === stamp.calendarIso) ||
            movement.movementDate === day) &&
          movement.time === stamp.hhmm &&
          normalizedName(movement.patientName) === name
      );
      if (index >= 0) {
        explainedCribMovements.set(index, event);
        return true;
      }
    }
    return Boolean(run) && hasRecordedMovement(record, row.run);
  };

  const exactPatient = ({ reportedEpisode: episode, current, currentCrib }: RowContext) => {
    if (!episode) return;
    return (
      diff.activeClinicalCribs?.find(crib => crib.source.encounterId === episode)?.patient ??
      findPlannedPatientByEpisode(diff, record, episode) ??
      (current?.clinicalEpisodeId === episode ? record.beds[current.bedId] : undefined) ??
      (currentCrib?.patient.clinicalEpisodeId === episode ? currentCrib.patient : undefined)
    );
  };

  for (const context of report.candidates) {
    const { row, run, reportedEpisode, reportedBedId, current, currentCrib, stamp } = context;
    const occupant = current ?? currentCrib?.patient;
    const occupantName = current?.patientName ?? currentCrib?.patient.patientName;
    const patientName = occupantName ?? row.patientName;
    const occupiedBedId = current?.bedId ?? currentCrib?.parentBedId;
    if (!stamp) {
      // Con cama conocida el conflicto se aísla a esa cama; sin cama ni episodio, la
      // convergencia clínica bloquea todo el censo a propósito (no puede aislarse).
      pushUniqueConflict(conflicts, {
        bedId: occupiedBedId ?? null,
        patientName,
        rut: row.run,
        reason: `El informe de Gestión de Camas contiene una fecha/hora de egreso inválida para el RUN ${run}; no se aplicó.`,
      });
      continue;
    }
    // Never hide a readmission behind an earlier exit for the same RUN.
    const planned = context.activeCrib ?? context.provisional;
    if (!occupant && !planned && alreadyRecorded(context, stamp)) continue;
    // A later exact lookup may clear a redundant conflict only if this bed can
    // explain every row for that RUN, including newborns sharing a maternal RUN.
    const bedId =
      occupiedBedId ??
      (context.unverifiedWithoutEpisode && reportedBedId && record.beds[reportedBedId]
        ? reportedBedId
        : null);
    const cribOccupied = Boolean(bedId && record.beds[bedId]?.clinicalCrib?.patientName?.trim());
    const rowsSharingRun = report.stampedRowsByRun.get(run) ?? 1;
    const knownBed =
      bedId && reportedBedId === bedId && record.beds[bedId] && !report.runsWithUnknownBed.has(run);
    const explainedByBed = Number(Boolean(current)) + Number(cribOccupied);
    const redundancyCandidate =
      knownBed &&
      (report.stampedRowsByBed.get(`${run}|${bedId}`) ?? rowsSharingRun) <= explainedByBed;
    const diagnostic = {
      source: 'gestion-camas/egresos',
      sourceTimestamp: row.fechaEgreso.slice(0, 100),
      sourceClinicalDay: stamp.iso,
      sourceClinicalTime: stamp.hhmm,
      bedId: (row.bedLabel ?? '').slice(0, 80),
    };
    if (row.exactEpisodeVerification === 'unverified') {
      const locallyLinked = resolveLocalBedTurnoverEgreso(
        diff,
        context,
        stamp,
        rowsSharingRun,
        cribOccupied
      );
      if (locallyLinked) {
        rows.push(locallyLinked);
        continue;
      }
      pushUniqueConflict(conflicts, {
        bedId,
        ...(redundancyCandidate ? { code: 'unverified-report-row' as const } : {}),
        diagnostic,
        rut: row.run,
        patientName,
        reason: `El alta administrativa de ${patientName} quedó sin vincular a un episodio clínico exacto; no se aplicó.`,
      });
      continue;
    }
    const exactEvidence = exactPatient(context);
    const admissionEvidence = exactEvidence ?? occupant ?? planned?.patient;
    if (admissionEvidence && reportPredatesAdmission(stamp, admissionEvidence)) {
      const activeEpisode = resolveActiveEpisode(
        diff,
        row.run,
        admissionEvidence.clinicalEpisodeId
      );
      // An episode-less discharge from before a known readmission cannot refer to the
      // active hospitalization. Keep the active bed and ignore the historical evidence.
      if (!reportedEpisode && activeEpisode) continue;
      // An exact earlier episode can still be filed as history, without releasing the current bed.
      if (!activeEpisode || reportedEpisode === activeEpisode) {
        pushUniqueConflict(conflicts, {
          bedId,
          diagnostic,
          ...(redundancyCandidate ? { code: 'report-predates-admission' as const } : {}),
          rut: row.run,
          patientName: occupantName,
          reason: `El egreso informado para ${patientName} es anterior a su ingreso activo; no se desocupó la cama.`,
        });
        continue;
      }
    }

    const activeEpisode = current?.clinicalEpisodeId ?? currentCrib?.patient.clinicalEpisodeId;
    const exactSibling =
      !reportedEpisode && Boolean(activeEpisode && report.exactEpisodes.has(activeEpisode));
    const episodeConflict = exactSibling
      ? null
      : episodeLessReportConflict(diff, record, row, current, currentCrib);
    if (episodeConflict) {
      pushUniqueConflict(conflicts, {
        ...episodeConflict,
        diagnostic,
        ...(redundancyCandidate ? { code: 'episode-less-report-row' as const } : {}),
      });
      continue;
    }
    const verifiedRun = reportedEpisode
      ? exactEvidence?.rut
      : current
        ? record.beds[current.bedId]?.rut
        : currentCrib?.patient.rut;
    const eligibleRow = verifiedRun ? { ...row, run: verifiedRun } : row;
    sourceDocuments.set(eligibleRow, row.run);
    rows.push(eligibleRow);
  }

  return {
    diff: conflicts.length === diff.conflicts.length ? diff : withCensusConflicts(diff, conflicts),
    rows,
    sourceDocuments,
    ...report.occupancy,
  };
};
