import type { PatientData } from '@/types/domain/patient';
import { Specialty } from '@/types/domain/patientClassification';
import type { NeonatalPlacementDecision } from '@/types/domain/neonatalPlacementDecision';
import type { RayenManualReview } from '@/types/domain/rayenSync';
import { calendarStampInClinicalTimeZone, readClinicalTimestamp } from '@/utils/clinicalTimeZone';

export const NEONATAL_HOSPITALIZATION_BED_REVIEW_EVIDENCE = 'rn-clinical-hospitalization';
export const MATERNAL_AWAITING_JOINT_DISCHARGE_EVIDENCE = 'maternal-awaiting-joint-rn-discharge';
export const NEONATAL_STAY_REVIEW_THRESHOLD_HOURS = 48;

/** Active discrepancy flag when Gestión de Camas discharged the mother while mother + healthy RN wait for joint exit. */
export const isMaternalAwaitingJointDischargeActive = (
  patient?: {
    patientName?: string;
    clinicalCrib?: { patientName?: string };
    dischargeReview?: { evidence?: string };
  } | null
): boolean =>
  Boolean(
    patient?.patientName?.trim() &&
    patient.clinicalCrib?.patientName?.trim() &&
    patient.dischargeReview?.evidence === MATERNAL_AWAITING_JOINT_DISCHARGE_EVIDENCE
  );

const normalizeServiceText = (value?: string | null): string =>
  (value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * True when an Eloísa service name corresponds to the hospital inpatient Médico-Quirúrgico area
 * (not healthy newborn cribs "Área médica indiferenciada" / "Cunas RN" and not virtual CMA).
 */
export const isEloisaMedicoQuirurgicoService = (service?: string | null): boolean => {
  const norm = normalizeServiceText(service);
  if (!norm) return false;
  if (norm.includes('CUNA')) return false;
  if (norm.includes('CMA')) return false;
  if (norm === 'AMQI') return true;
  if (norm.includes('MEDICO') && norm.includes('QUIRURGIC')) return true;
  if (norm === 'HOSPITALIZADOS') return true;
  return false;
};

/**
 * Resolves a hospital wall-clock date+time (`YYYY-MM-DD`, `HH:mm`) in the clinical time zone to ISO
 * candidates (usually 1; 2 on DST fall-back repeated hour; 0 on invalid/skipped DST hour).
 */
export const resolveClinicalWallClockInstants = (localDateTime: string): string[] => {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(localDateTime)) return [];
  return ['-05:00', '-06:00']
    .map(offset => `${localDateTime}:00${offset}`)
    .filter(iso => {
      const stamp = readClinicalTimestamp(iso);
      return Boolean(stamp && `${stamp.iso}T${stamp.hhmm}` === localDateTime);
    });
};

/** Formats a Date as hospital wall-clock `YYYY-MM-DDTHH:mm` for `<input type="datetime-local">`. */
export const formatClinicalLocalDateTime = (now: Date = new Date()): string => {
  const { iso, hhmm } = calendarStampInClinicalTimeZone(now);
  return `${iso}T${hhmm}`;
};

/** Formats a Date as an unambiguous ISO instant with the exact clinical time zone offset. */
export const formatClinicalInstantISO = (now: Date = new Date()): string => {
  const local = formatClinicalLocalDateTime(now);
  const candidates = resolveClinicalWallClockInstants(local);
  if (candidates.length === 1) return candidates[0]!;
  if (candidates.length > 1) {
    const targetMs = now.getTime();
    return [...candidates].sort(
      (a, b) => Math.abs(Date.parse(a) - targetMs) - Math.abs(Date.parse(b) - targetMs)
    )[0]!;
  }
  return now.toISOString();
};

const parseStartInstantMs = (dateISO?: string | null, timeHHMM?: string | null): number | null => {
  const date = (dateISO ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const rawTime = (timeHHMM ?? '').trim();
  const time = /^\d{2}:\d{2}$/.test(rawTime) ? rawTime : '00:00';
  const instants = resolveClinicalWallClockInstants(`${date}T${time}`);
  if (instants.length > 0) {
    const ms = Date.parse(instants[0]!);
    return Number.isFinite(ms) ? ms : null;
  }
  // Fallback for a spring-forward skipped wall-clock minute: anchor at standard -06:00.
  const fallback = Date.parse(`${date}T${time}:00-06:00`);
  return Number.isFinite(fallback) ? fallback : null;
};

/**
 * Real elapsed stay hours in the clinical time zone counted from the newborn's admission date/time
 * (falling back to birthDate at 00:00 only when admissionDate is missing).
 */
export const calculateNeonatalStayHours = (
  patient: Pick<PatientData, 'admissionDate' | 'admissionTime' | 'birthDate'>,
  now: Date = new Date()
): number | null => {
  const startMs =
    parseStartInstantMs(patient.admissionDate, patient.admissionTime) ??
    parseStartInstantMs(patient.birthDate, '00:00');
  if (startMs === null) return null;
  const elapsedMs = now.getTime() - startMs;
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0) return 0;
  return elapsedMs / 3_600_000;
};

export interface NeonatalHospitalizationAlert {
  reason: 'stay-over-48h' | 'clinical-status';
  hours?: number;
  status?: 'De cuidado' | 'Grave';
  shortLabel: string;
  title: string;
}

/**
 * Non-blocking clinical prompt for a healthy-crib newborn whose stay strictly exceeds 48 real
 * hours or whose clinical status escalated to De cuidado / Grave. Never auto-converts.
 */
export const resolveNeonatalHospitalizationAlert = (
  patient:
    | Pick<
        PatientData,
        | 'patientName'
        | 'isBlocked'
        | 'bedMode'
        | 'status'
        | 'admissionDate'
        | 'admissionTime'
        | 'birthDate'
      >
    | null
    | undefined,
  now: Date = new Date(),
  options: { isSubRow?: boolean; censusDate?: string } = {}
): NeonatalHospitalizationAlert | null => {
  if (!patient || patient.isBlocked || !patient.patientName?.trim()) return null;
  const isCrib = options.isSubRow === true || patient.bedMode === 'Cuna';
  if (!isCrib) return null;

  if (patient.status === 'Grave' || patient.status === 'De cuidado') {
    return {
      reason: 'clinical-status',
      status: patient.status,
      shortLabel: 'Revisar RN',
      title: `RN en estado "${patient.status}": revisar hospitalización en cama médico-quirúrgica`,
    };
  }

  let reference = now;
  const censusDate = options.censusDate?.trim();
  if (censusDate && /^\d{4}-\d{2}-\d{2}$/.test(censusDate)) {
    const todayIso = calendarStampInClinicalTimeZone(now).iso;
    if (censusDate > todayIso) return null;
    if (censusDate < todayIso) {
      const endOfCensusDay = resolveClinicalWallClockInstants(`${censusDate}T23:59`);
      const lastCandidate = endOfCensusDay[endOfCensusDay.length - 1];
      if (!lastCandidate) return null;
      reference = new Date(lastCandidate);
    }
  }

  const hours = calculateNeonatalStayHours(patient, reference);
  if (hours !== null && hours > NEONATAL_STAY_REVIEW_THRESHOLD_HOURS) {
    const wholeHours = Math.floor(hours);
    return {
      reason: 'stay-over-48h',
      hours,
      shortLabel: 'RN >48 h',
      title: `RN en cuna con ${wholeHours} h de estadía (>48 h): revisar hospitalización en cama médico-quirúrgica`,
    };
  }

  return null;
};

/** Active reminder on a regular inpatient bed converted from a newborn crib pending Gestión de Camas update. */
export const isNeonatalHospitalizationReminderActive = (
  bedId: string,
  patient?: {
    patientName?: string;
    isBlocked?: boolean;
    bedMode?: 'Cama' | 'Cuna';
    bedReview?: { evidence?: string };
  } | null
): boolean =>
  Boolean(
    patient &&
    !patient.isBlocked &&
    patient.patientName?.trim() &&
    !bedId.startsWith('CMA_') &&
    patient.bedMode === 'Cama' &&
    patient.bedReview?.evidence === NEONATAL_HOSPITALIZATION_BED_REVIEW_EVIDENCE
  );

export interface BuildNeonatalHospitalizationPatchInput {
  patient: PatientData;
  targetBedId: string;
  sourceBedId: string;
  censusDate: string;
  effectiveAt: string;
  reviewedAt: string;
  reviewedBy: string;
  actorId: string;
  ownerKey: string;
  runId?: string;
  sourceService?: string;
  maternalName?: string;
  parentEpisodeId?: string;
  /** Set false when Eloísa already confirmed an inpatient AMQI bed so no Gestão de Camas reminder is needed. */
  needsBedChangeReminder?: boolean;
}

/** Extracts Eloísa's service prefix from `patient.location` ("<service> / <room> / <bed>"). */
export const extractEloisaSourceService = (location?: string): string | undefined => {
  const raw = location?.trim();
  if (!raw || !raw.includes(' / ')) return undefined;
  const [service] = raw.split(' / ');
  return service?.trim() || undefined;
};

/**
 * Single domain operation that converts a newborn crib (nested or standalone) into an
 * independent Médico-Quirúrgico inpatient bed (`bedMode: 'Cama'`), preserving all clinical data,
 * recording CUDYR-aligned `NeonatalPlacementDecision`, and activating the Gestión de Camas reminder.
 */
export const buildNeonatalHospitalizedPatient = ({
  patient,
  targetBedId,
  sourceBedId,
  censusDate,
  effectiveAt,
  reviewedAt,
  reviewedBy,
  actorId,
  ownerKey,
  runId,
  sourceService,
  maternalName,
  parentEpisodeId,
  needsBedChangeReminder = true,
}: BuildNeonatalHospitalizationPatchInput): PatientData => {
  const prevDecision = patient.neonatalPlacementDecision;
  const episodeId =
    patient.clinicalEpisodeId || prevDecision?.clinicalEpisodeId || `rn_${targetBedId}`;
  const resolvedMaternalRut = prevDecision?.maternalRut ?? patient.neonatalMaternalRut;
  const resolvedMaternalName = maternalName?.trim() || prevDecision?.maternalName;
  const resolvedParentEpisodeId = parentEpisodeId || prevDecision?.parentEpisodeId;
  const resolvedSourceService =
    sourceService?.trim() ||
    prevDecision?.sourceService?.trim() ||
    extractEloisaSourceService(patient.location);

  const decision: NeonatalPlacementDecision = {
    clinicalEpisodeId: episodeId,
    kind: 'independent',
    bedId: targetBedId,
    effectiveAt,
    reviewedAt,
    reviewedBy,
    sourcePlacementKey: prevDecision?.sourcePlacementKey ?? `${sourceBedId}:cuna`,
    ...(resolvedSourceService ? { sourceService: resolvedSourceService } : {}),
    ...(prevDecision?.sourceRun ? { sourceRun: prevDecision.sourceRun } : {}),
    ...(prevDecision?.sourceRunIsMaternal !== undefined
      ? { sourceRunIsMaternal: prevDecision.sourceRunIsMaternal }
      : {}),
    ...(resolvedMaternalRut ? { maternalRut: resolvedMaternalRut } : {}),
    ...(resolvedMaternalName ? { maternalName: resolvedMaternalName } : {}),
    ...(resolvedParentEpisodeId ? { parentEpisodeId: resolvedParentEpisodeId } : {}),
  };

  const bedReview: RayenManualReview & { confirmedBedId?: string; fromBedId?: string } = {
    day: censusDate,
    validThrough: censusDate,
    at: reviewedAt,
    by: reviewedBy,
    actorId,
    episode: episodeId,
    ownerKey,
    evidence: NEONATAL_HOSPITALIZATION_BED_REVIEW_EVIDENCE,
    runId: runId || 'rn-hospitalization',
    confirmedBedId: targetBedId,
    fromBedId: sourceBedId.startsWith('C-') ? sourceBedId : `C-${sourceBedId}`,
    summary: `RN hospitalizado en ${targetBedId} · avisar cambio de cama a Médico Quirúrgica en Gestión de Camas`,
  };

  const nextPatient: PatientData = {
    ...patient,
    bedId: targetBedId,
    bedMode: 'Cama',
    specialty: patient.specialty || Specialty.PEDIATRIA,
    clinicalCrib: undefined,
    hasCompanionCrib: false,
    neonatalPlacementDecision: decision,
    ...(needsBedChangeReminder ? { bedReview } : {}),
  };

  return nextPatient;
};
