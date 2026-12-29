import { toIsoDay } from './censusDayPolicy';
import type { EgresoReportRow, ReportEgreso } from '../contracts/egresoReport';
import { isCmaBedLabel, isCmaLocation } from '../mapping/bedMapping';
import { mapDestinoDeAlta } from '../mapping/mapDestinoDeAlta';
import { toTitleCaseName } from '../mapping/rayenToPatientData';
import type { CorrectedEgresoFields } from '../mapping/reportEgresoDateTime';
import { officialCalendarDay, parseStatisticalEgresoStamp } from '../mapping/reportEgresoDateTime';
import { resolveReportBedId } from '../mapping/resolveReportBed';
import { calendarDateForMovement } from '@/utils/movementCalendarDate';

interface CmaOriginEvidence {
  bedId?: string;
  admissionDate?: string;
  admissionTime?: string;
  location?: string;
}

/** A report stamp: its census day, time and, when the source supplied it, its calendar day. */
export interface ReportEgresoStamp {
  iso: string;
  hhmm: string;
  calendarIso?: string;
}

/**
 * Two rows of one egreso keep their existing order (`key`: later wins, the first stays on a tie).
 * Only on that tie does a valid official calendar day decide: Friday and Saturday 08:30 share the
 * Friday census and time, and the stored date must not depend on which row arrived first.
 */
export const isLaterEgresoRow = (
  key: string,
  calendarDay: string | undefined,
  priorKey: string,
  priorCalendarDay: string | undefined
): boolean =>
  key > priorKey || (key === priorKey && (calendarDay ?? '') > (priorCalendarDay ?? ''));

export const correctedStamp = (
  fechaEgreso: string,
  correctedDay?: string,
  correctedTime?: string,
  correctedCalendarDay?: string
): CorrectedEgresoFields => {
  const dayMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(correctedDay || '');
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(correctedTime || '');
  const date =
    dayMatch &&
    new Date(Date.UTC(Number(dayMatch[1]), Number(dayMatch[2]) - 1, Number(dayMatch[3])));
  const isValidDay = Boolean(
    dayMatch &&
    date &&
    date.getUTCFullYear() === Number(dayMatch[1]) &&
    date.getUTCMonth() === Number(dayMatch[2]) - 1 &&
    date.getUTCDate() === Number(dayMatch[3])
  );
  const isValidTime = Boolean(
    timeMatch && Number(timeMatch[1]) <= 23 && Number(timeMatch[2]) <= 59
  );
  if (isValidDay && isValidTime) {
    const calendarDay = officialCalendarDay(correctedDay, correctedTime, correctedCalendarDay);
    return {
      correctedDay,
      correctedTime,
      ...(calendarDay && { correctedCalendarDay: calendarDay }),
    };
  }
  const stamp = parseStatisticalEgresoStamp(fechaEgreso);
  return stamp
    ? {
        correctedDay: stamp.iso,
        correctedTime: stamp.hhmm,
        correctedCalendarDay: stamp.calendarIso,
      }
    : { correctedDay: undefined, correctedTime: undefined };
};

export const reportRowStamp = (row: EgresoReportRow): CorrectedEgresoFields =>
  correctedStamp(row.fechaEgreso, row.correctedDay, row.correctedTime, row.correctedCalendarDay);

/** Reads the unzoned calendar day and HH:MM literally printed in a Gestión de Camas cell. */
const printedReportClock = (raw: string): string | undefined => {
  const dmy = raw.match(/^\s*(\d{2})[-/](\d{2})[-/](\d{4})[\sT]+(\d{2}:\d{2})/);
  if (dmy) {
    return `${dmy[3]}-${dmy[2]}-${dmy[1]}T${dmy[4]}`;
  }
  // clinical-clock-allow raw-offset-clock: Unzoned bulk report cell compared strictly against stored hospital wall clocks.
  const iso = raw.match(/^\s*(\d{4})-(\d{2})-(\d{2})[\sT]+(\d{2}:\d{2})/);
  return iso ? `${iso[1]}-${iso[2]}-${iso[3]}T${iso[4]}` : undefined;
};

// A bulk row can use either the printed or island clock. Keep the calendar
// day with the time so two exits around midnight cannot be mistaken for one.
export const correctedReportClock = ({
  correctedCalendarDay,
  correctedDay,
  correctedTime,
}: CorrectedEgresoFields) => {
  if (!correctedTime) return;
  const day =
    correctedCalendarDay ?? (correctedDay && calendarDateForMovement(correctedDay, correctedTime));
  return day ? `${day}T${correctedTime}` : undefined;
};

export const reportClocks = (row: EgresoReportRow, corrected = reportRowStamp(row)) => ({
  printed: printedReportClock(row.fechaEgreso),
  converted: correctedReportClock(corrected),
});

const timeFrom = (raw?: string): string | undefined => {
  // clinical-clock-allow raw-offset-clock: Report scale and discharge clocks are already unzoned hospital-local evidence.
  const match = (raw ?? '').match(/(?:^|[T\s])(\d{1,2}):(\d{2})/);
  if (!match) return undefined;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return undefined;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
};

export const reportPredatesAdmission = (
  stamp: ReportEgresoStamp,
  evidence: CmaOriginEvidence
): boolean => {
  const admissionDay = toIsoDay(evidence.admissionDate ?? '');
  if (!admissionDay) return false;
  // The report stamp owns a census shift; admissionDate is a calendar date.
  const dischargeCalendarDay = stamp.calendarIso ?? calendarDateForMovement(stamp.iso, stamp.hhmm);
  if (dischargeCalendarDay !== admissionDay) return dischargeCalendarDay < admissionDay;
  const admissionTime = timeFrom(evidence.admissionTime) ?? timeFrom(evidence.admissionDate);
  return admissionTime ? stamp.hhmm < admissionTime : false;
};

export const resolveReportDischarge = (row: EgresoReportRow, evidence: CmaOriginEvidence = {}) => {
  const mapped = mapDestinoDeAlta(row.destino, row.motivo);
  mapped.status = row.dischargeStatus ?? mapped.status;
  const stamp = reportRowStamp(row);
  // Compare admission calendar day against discharge calendar day (never the clinical shift day),
  // so a CMA patient who stayed overnight and discharged early next morning (e.g. 05:00) is
  // classified as an inpatient hospital discharge instead of same-day CMA.
  const dischargeCalendarDay =
    stamp.correctedCalendarDay ??
    (stamp.correctedDay && stamp.correctedTime
      ? calendarDateForMovement(stamp.correctedDay, stamp.correctedTime)
      : stamp.correctedDay);
  const convertedToRegularWard =
    Boolean(evidence.bedId && !evidence.bedId.startsWith('CMA_')) &&
    Boolean(evidence.location) &&
    !isCmaLocation(evidence.location);
  const isSameDayCma =
    mapped.kind === 'alta' &&
    mapped.status === 'Vivo' &&
    !convertedToRegularWard &&
    (isCmaLocation(evidence.location) || isCmaBedLabel(row.bedLabel)) &&
    Boolean(evidence.admissionDate) &&
    toIsoDay(evidence.admissionDate ?? '') === dischargeCalendarDay;
  return isSameDayCma ? { ...mapped, kind: 'cma' as const } : mapped;
};

export const reportEgresoFromRow = (row: EgresoReportRow): ReportEgreso => {
  const { kind, status } = resolveReportDischarge(row);
  return {
    run: row.run,
    encounterId: row.encounterId,
    patientName: toTitleCaseName(row.patientName.replace(/\s+/g, ' ')),
    bedLabel: resolveReportBedId(row.bedLabel),
    destino: row.destino,
    fechaEgreso: row.fechaEgreso,
    kind,
    status,
    edad: row.edad,
    servicio: row.servicio,
    diagnostico: row.diagnostico,
    admissionDay: row.admissionDay,
    admissionTime: row.admissionTime,
    ...reportRowStamp(row),
  };
};
