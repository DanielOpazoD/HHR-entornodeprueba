import { getNextDay, getPreviousDay, normalizeDateOnly } from '@/utils/clinicalDayUtils';
import { calendarDateForMovement } from '@/utils/movementCalendarDate';

export interface AdmissionDatePolicyInput {
  recordDate: string;
  admissionDate?: string;
  admissionTime?: string;
  firstSeenDate?: string;
}

export interface AdmissionDateAuditResolution {
  baseDate: string;
  candidateDates: string[];
  suggestedAdmissionDate: string;
  isSuspicious: boolean;
  message?: string;
}

interface AdmissionDateValidationPatient {
  patientName: string;
  rut: string;
  admissionDate?: string;
  admissionTime?: string;
  firstSeenDate?: string;
}

export interface AdmissionDatePersistenceViolation {
  path: string;
  patientName: string;
  rut: string;
  message: string;
  currentAdmissionDate?: string;
  attemptedAdmissionDate?: string;
  firstSeenDate?: string;
}

export class AdmissionDatePolicyViolationError extends Error {
  readonly violations: AdmissionDatePersistenceViolation[];

  constructor(message: string, violations: AdmissionDatePersistenceViolation[]) {
    super(message);
    this.name = 'AdmissionDatePolicyViolationError';
    this.violations = violations;
  }
}

export const resolveAllowedAdmissionDates = (recordDate: string): string[] => {
  const day = normalizeDateOnly(recordDate);
  return day ? [getPreviousDay(day), day, getNextDay(day)] : [];
};

export const resolveAdmissionDateAudit = ({
  recordDate,
  admissionDate,
  admissionTime,
  firstSeenDate,
}: AdmissionDatePolicyInput): AdmissionDateAuditResolution => {
  const baseDate = normalizeDateOnly(firstSeenDate) ?? normalizeDateOnly(recordDate) ?? '';
  if (!baseDate) {
    return {
      baseDate: '',
      candidateDates: [],
      suggestedAdmissionDate: '',
      isSuspicious: false,
    };
  }

  const candidateDates = resolveAllowedAdmissionDates(baseDate);
  const suggestedAdmissionDate = calendarDateForMovement(baseDate, admissionTime);
  const normalizedAdmissionDate = normalizeDateOnly(admissionDate);
  const isSuspicious =
    normalizedAdmissionDate !== undefined && !candidateDates.includes(normalizedAdmissionDate);

  const result = { baseDate, candidateDates, suggestedAdmissionDate, isSuspicious };
  if (!isSuspicious) return result;
  const allowedDatesLabel = candidateDates.join(' / ');
  const message = firstSeenDate
    ? `La fecha no coincide con la primera aparición observada. Revisa ${allowedDatesLabel}.`
    : `La fecha no coincide con la ventana esperada para ingreso nuevo (${allowedDatesLabel}).`;
  return { ...result, message };
};

// The first observed day checks the date window. Later days protect the stored admission.
export const resolveAdmissionDateViolation = (
  recordDay: string,
  { path, patient }: { path: string; patient: AdmissionDateValidationPatient },
  previous?: AdmissionDateValidationPatient
): AdmissionDatePersistenceViolation | null => {
  const firstSeenDate = normalizeDateOnly(patient.firstSeenDate || previous?.firstSeenDate);
  if (!firstSeenDate) return null;
  const attemptedAdmissionDate = normalizeDateOnly(patient.admissionDate);
  const previousDate = normalizeDateOnly(previous?.admissionDate);
  const isFirstDay = recordDay === firstSeenDate;
  let message: string;

  if (isFirstDay) {
    // An unchanged, previously saved date must not block unrelated edits.
    if (
      !patient.firstSeenDate ||
      (previousDate === attemptedAdmissionDate &&
        normalizeDateOnly(previous?.firstSeenDate) === firstSeenDate)
    )
      return null;
    const audit = resolveAdmissionDateAudit({
      recordDate: recordDay,
      admissionDate: patient.admissionDate,
      admissionTime: patient.admissionTime,
      firstSeenDate,
    });
    if (!audit.isSuspicious) return null;
    message = audit.message || 'La fecha de ingreso no coincide con la ventana permitida.';
  } else {
    if (!previousDate || !attemptedAdmissionDate || previousDate === attemptedAdmissionDate)
      return null;
    message =
      'La fecha de ingreso solo puede modificarse durante el primer día observado del episodio.';
  }

  return {
    path,
    patientName: patient.patientName.trim(),
    rut: patient.rut.trim(),
    message,
    currentAdmissionDate: isFirstDay ? attemptedAdmissionDate : previousDate,
    attemptedAdmissionDate,
    firstSeenDate,
  };
};
