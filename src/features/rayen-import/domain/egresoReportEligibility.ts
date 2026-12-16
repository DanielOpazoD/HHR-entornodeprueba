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
  reportRowStamp,
  episodeLessReportConflict,
  findOccupiedClinicalCrib,
  findPlannedPatientByEpisode,
  hasRecordedMovement,
  occupiedBedsByRun,
  occupiedClinicalCribsByRun,
  parsePrintedReportStamp,
  reportPredatesAdmission,
  resolveActiveEpisode,
  toIsoDay,
  type OccupiedBedEvidence,
  type OccupiedClinicalCrib,
  type ReportEgresoStamp,
} from './egresoReportPolicy';
import { appendReportConflict } from './egresoReportConflicts';
import { resolveReportedOccupant } from './reportedOccupant';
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
const resolveLocalBedTurnoverEgreso = ({
  diff,
  row,
  current,
  stamp,
  rowsSharingRun,
  cribOccupied,
}: {
  diff: CensusImportDiff;
  row: EgresoReportRow;
  current?: OccupiedBedEvidence;
  stamp: ReportEgresoStamp;
  rowsSharingRun: number;
  cribOccupied: boolean;
}): EgresoReportRow | null => {
  if (
    !current?.clinicalEpisodeId?.trim() ||
    Boolean(resolveReportCribParentBedId(row.bedLabel)) ||
    cribOccupied ||
    rowsSharingRun !== 1 ||
    (row.encounterId?.trim() && row.encounterId.trim() !== current.clinicalEpisodeId) ||
    !isSameDocumentBeforeLetterRule(row.run, current.rut) ||
    resolveReportBedId(row.bedLabel) !== current.bedId ||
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
  record: DailyRecord,
  row: EgresoReportRow,
  stamp: ReportEgresoStamp,
  activeSubject?: ActiveEpisodeEvidence
): boolean => {
  const activeEpisode = activeSubject?.clinicalEpisodeId?.trim();
  const admission = `${toIsoDay(activeSubject?.admissionDate ?? '')}T${activeSubject?.admissionTime ?? ''}`;
  const printed = parsePrintedReportStamp(row.fechaEgreso);
  if (!activeSubject?.bedId || !activeEpisode || !CLOCK_STAMP.test(admission) || !printed) {
    return false;
  }
  const recordDay = toIsoDay(record.date);
  const convertedDay = stamp.calendarIso ?? calendarDateForMovement(stamp.iso, stamp.hhmm);
  // Discharges and transfers already share the same fields. Only CMA stores a discharge clock.
  const recordedMovements = [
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

  return recordedMovements.some(movement => {
    const episode = recordedOutcomeEpisodeId(movement)?.trim();
    const applied = `${movement.movementDate}T${movement.time}`;
    const matchesPrintedClock =
      movement.movementDate === printed.day && movement.time === printed.time;
    const matchesConvertedClock =
      movement.movementDate === convertedDay && movement.time === stamp.hhmm;
    return (
      !movement.deletedAt &&
      (movement.isNested === true) === activeSubject.isNested &&
      isSameDocumentBeforeLetterRule(movement.rut, row.run) &&
      movement.bedId === activeSubject.bedId &&
      Boolean(episode) &&
      episode !== activeEpisode &&
      CLOCK_STAMP.test(applied) &&
      (matchesPrintedClock || matchesConvertedClock) &&
      applied < admission
    );
  });
};

const resolveActiveEpisodeEvidence = ({
  row,
  current,
  currentCrib,
  provisional,
  activeCrib,
  reportedBedId,
}: {
  row: EgresoReportRow;
  current?: OccupiedBedEvidence;
  currentCrib?: OccupiedClinicalCrib;
  provisional?: CensusImportDiff['admissions'][number];
  activeCrib?: NonNullable<CensusImportDiff['activeClinicalCribs']>[number];
  reportedBedId?: string;
}): ActiveEpisodeEvidence | undefined => {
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
  const exactEpisodes = new Set<string>();
  const occupied = occupiedBedsByRun(record);
  const occupiedCribs = occupiedClinicalCribsByRun(record);
  const rows: EgresoReportRow[] = [];
  const sourceDocuments = new Map<EgresoReportRow, string>();
  let nextDiff = diff;
  // Recorded crib discharge -> the administrative event it explains. Jasper repeats one event per
  // principal diagnosis, so its repeated rows share the movement; another event never does.
  const explainedCribMovements = new Map<number, string>();
  const resolveRowContext = (row: EgresoReportRow) => {
    const run = normalizeRut(row.run);
    const reportedEpisode = String(row.encounterId ?? '').trim();
    const reportedBedId = resolveReportBedId(row.bedLabel);
    const unverifiedWithoutEpisode =
      row.exactEpisodeVerification === 'unverified' && !reportedEpisode;
    // This only scopes an unverified row's review. It never authorizes a discharge;
    // the later exact-episode lookup must still confirm that bed's occupant.
    const reviewOccupant =
      unverifiedWithoutEpisode && reportedBedId
        ? [...occupied.values()].find(
            patient => patient.bedId === reportedBedId && isSameDocument(patient.rut, row.run)
          )
        : undefined;
    const current = unverifiedWithoutEpisode
      ? reviewOccupant
      : resolveReportedOccupant(occupied, occupiedCribs, row.run, reportedEpisode);
    const currentCrib = unverifiedWithoutEpisode
      ? [...occupiedCribs.values()].find(
          crib =>
            crib.parentBedId === reportedBedId &&
            Boolean(run) &&
            isSameDocument(crib.patient.rut, row.run)
        )
      : findOccupiedClinicalCrib(occupiedCribs, row.run, reportedEpisode);
    const normalized = reportRowStamp(row);
    const stamp: ReportEgresoStamp | null =
      normalized.correctedDay && normalized.correctedTime
        ? {
            iso: normalized.correctedDay,
            hhmm: normalized.correctedTime,
            calendarIso: normalized.correctedCalendarDay,
          }
        : null;
    const activeCrib = diff.activeClinicalCribs?.find(
      crib =>
        (Boolean(reportedEpisode) && crib.source.encounterId === reportedEpisode) ||
        (Boolean(run) && isSameDocumentBeforeLetterRule(crib.patient.rut, row.run))
    );
    const provisional = diff.admissions.find(
      entry =>
        (Boolean(reportedEpisode) && entry.source?.encounterId === reportedEpisode) ||
        (Boolean(run) && isSameDocumentBeforeLetterRule(entry.patient.rut, row.run))
    );
    return {
      row,
      run,
      reportedEpisode,
      reportedBedId,
      unverifiedWithoutEpisode,
      current,
      currentCrib,
      stamp,
      activeCrib,
      provisional,
    };
  };

  // Count only usable events. Preserve source order, including invalid rows that need review.
  const stampedRowsByRun = new Map<string, number>();
  const stampedRowsByBed = new Map<string, number>();
  const runsWithUnknownBed = new Set<string>();
  const candidates = [];
  for (const row of reportRows) {
    const context = resolveRowContext(row);
    const { run, reportedEpisode, stamp } = context;
    if (!run && !reportedEpisode) continue;
    if (stamp) {
      if (!recordDay || stamp.iso > recordDay) continue;
      if (reportedEpisode) exactEpisodes.add(reportedEpisode);
      else if (
        isAppliedDischargeOfEarlierEpisode(
          record,
          row,
          stamp,
          resolveActiveEpisodeEvidence(context)
        )
      )
        continue;
    }
    candidates.push(context);
    if (!stamp || !run) continue;
    stampedRowsByRun.set(run, (stampedRowsByRun.get(run) ?? 0) + 1);
    if (context.reportedBedId && record.beds[context.reportedBedId]) {
      const key = `${context.run}|${context.reportedBedId}`;
      stampedRowsByBed.set(key, (stampedRowsByBed.get(key) ?? 0) + 1);
    } else runsWithUnknownBed.add(context.run);
  }

  for (const {
    row,
    run,
    reportedEpisode,
    reportedBedId,
    unverifiedWithoutEpisode,
    current,
    currentCrib,
    stamp,
    activeCrib,
    provisional,
  } of candidates) {
    const occupantName = current?.patientName ?? currentCrib?.patient.patientName;
    const patientName = occupantName ?? row.patientName;
    if (!stamp) {
      // Con cama conocida el conflicto se aísla a esa cama; sin cama ni episodio, la
      // convergencia clínica bloquea todo el censo a propósito (no puede aislarse).
      nextDiff = appendReportConflict(nextDiff, {
        bedId: current?.bedId ?? currentCrib?.parentBedId ?? null,
        patientName,
        rut: row.run,
        reason: `El informe de Gestión de Camas contiene una fecha/hora de egreso inválida para el RUN ${run}; no se aplicó.`,
      });
      continue;
    }
    // A current or pending readmission must never be hidden by a previous exit for the same RUN.
    if (!current && !currentCrib && !activeCrib && !provisional) {
      if (unverifiedWithoutEpisode && stamp.iso < recordDay) continue;
      // One document-less crib movement can explain repeated diagnoses for the same event only.
      const administrativeEvent = `${row.run}|${row.fechaEgreso}|${row.bedLabel ?? ''}`;
      const recordedCribIndex =
        !reportedEpisode && !isValidRut(row.run) && normalizedName(row.patientName)
          ? (record.discharges ?? []).findIndex(
              (movement, index) =>
                (explainedCribMovements.get(index) ?? administrativeEvent) ===
                  administrativeEvent &&
                !movement.deletedAt &&
                movement.isNested &&
                movement.bedId === reportedBedId &&
                !movement.rut?.trim() &&
                // Stored under the calendar day of the event; a dawn discharge falls on the next one.
                // Movements filed before the official day was carried hold the reconstructed date.
                ((Boolean(stamp.calendarIso) && movement.movementDate === stamp.calendarIso) ||
                  movement.movementDate === calendarDateForMovement(stamp.iso, stamp.hhmm)) &&
                movement.time === stamp.hhmm &&
                normalizedName(movement.patientName) === normalizedName(row.patientName)
            )
          : -1;
      const alreadyRecorded = reportedEpisode
        ? hasRecordedMovement(record, '', reportedEpisode)
        : (Boolean(run) && hasRecordedMovement(record, row.run)) || recordedCribIndex >= 0;

      if (alreadyRecorded) {
        if (recordedCribIndex >= 0)
          explainedCribMovements.set(recordedCribIndex, administrativeEvent);
        continue;
      }
    }
    // Etiqueta estable de los conflictos de FILA: applyEgresoReport descarta esa
    // revisión si el pipeline termina construyendo el egreso de esa cama/RUN por
    // el lookup exacto (visto en vivo el 02-09: RN bajo el RUN de la madre → dos
    // filas, vinculación ambigua, alta aplicada y conflicto falso). Con más filas
    // de las que la cama explica (gemelos) la revisión se conserva sin etiqueta.
    // Nota: una fila 'unverified' nunca trae episodio con el productor actual
    // (enrichReportOnlyDischarges deja sin estado a las filas con episodio); si
    // algún día lo trajera, la fila del RN resolvería solo la cuna (explained 1)
    // y su conflicto quedaría sin etiqueta frente al de la madre (explained 2).
    const bedId =
      current?.bedId ??
      currentCrib?.parentBedId ??
      (unverifiedWithoutEpisode && reportedBedId && record.beds[reportedBedId]
        ? reportedBedId
        : null);
    const cribOccupied = Boolean(bedId && record.beds[bedId]?.clinicalCrib?.patientName?.trim());
    const rowsSharingRun = run ? (stampedRowsByRun.get(run) ?? 1) : 1;
    const knownBed =
      bedId && reportedBedId === bedId && record.beds[bedId] && !runsWithUnknownBed.has(run);
    const explainedByBed = Number(Boolean(current)) + Number(cribOccupied);
    const redundancyCandidate =
      knownBed && (stampedRowsByBed.get(`${run}|${bedId}`) ?? rowsSharingRun) <= explainedByBed;
    const diagnostic = {
      source: 'gestion-camas/egresos',
      sourceTimestamp: row.fechaEgreso.slice(0, 100),
      sourceClinicalDay: stamp.iso,
      sourceClinicalTime: stamp.hhmm,
      bedId: (row.bedLabel ?? '').slice(0, 80),
    };
    if (row.exactEpisodeVerification === 'unverified') {
      const locallyLinked = resolveLocalBedTurnoverEgreso({
        diff,
        row,
        current,
        stamp,
        rowsSharingRun,
        cribOccupied,
      });
      if (locallyLinked) {
        rows.push(locallyLinked);
        continue;
      }
      nextDiff = appendReportConflict(nextDiff, {
        bedId,
        ...(redundancyCandidate ? { code: 'unverified-report-row' as const } : {}),
        diagnostic,
        rut: row.run,
        patientName,
        reason: `El alta administrativa de ${patientName} quedó sin vincular a un episodio clínico exacto; no se aplicó.`,
      });
      continue;
    }
    const exactEvidence = reportedEpisode
      ? (diff.activeClinicalCribs?.find(crib => crib.source.encounterId === reportedEpisode)
          ?.patient ??
        findPlannedPatientByEpisode(diff, record, reportedEpisode) ??
        (current?.clinicalEpisodeId === reportedEpisode ? record.beds[current.bedId] : undefined) ??
        (currentCrib?.patient.clinicalEpisodeId === reportedEpisode
          ? currentCrib.patient
          : undefined))
      : undefined;
    const admissionEvidence =
      exactEvidence ??
      current ??
      currentCrib?.patient ??
      activeCrib?.patient ??
      provisional?.patient;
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
        nextDiff = appendReportConflict(nextDiff, {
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
      !reportedEpisode && Boolean(activeEpisode && exactEpisodes.has(activeEpisode));
    const episodeConflict = exactSibling
      ? null
      : episodeLessReportConflict(diff, record, row, current, currentCrib);
    if (episodeConflict) {
      nextDiff = appendReportConflict(nextDiff, {
        ...episodeConflict,
        diagnostic,
        ...(redundancyCandidate ? { code: 'episode-less-report-row' as const } : {}),
      });
      continue;
    }
    const verifiedRun =
      exactEvidence?.rut ??
      (!reportedEpisode
        ? current
          ? record.beds[current.bedId]?.rut
          : currentCrib?.patient.rut
        : undefined);
    const eligibleRow = verifiedRun ? { ...row, run: verifiedRun } : row;
    sourceDocuments.set(eligibleRow, row.run);
    rows.push(eligibleRow);
  }

  return { diff: nextDiff, rows, sourceDocuments, occupied, occupiedCribs };
};
