import type { DischargeData, TransferData } from '@/types/domain/movements';
import type { MasterPatient } from '@/types/domain/patientMaster';
import { formatRut, isValidRut } from '@/utils/rutUtils';

export interface PatientAnalysisPatientContract {
  clinicalEpisodeId?: string;
  rut?: string;
  patientName?: string;
  admissionDate?: string;
  birthDate?: string;
  insurance?: string;
  biologicalSex?: string;
  pathology?: string;
}

export interface Conflict {
  rut: string;
  description: string;
  options: string[];
  records: { date: string; bedId: string; name: string; episode?: string }[];
}

interface ActivePatientEvent {
  lastSeen: string;
  bedId: string;
  diagnosis: string;
}

interface AnalysisAccumulator {
  patientsMap: Map<string, MasterPatient>;
  namesByRut: Map<string, Conflict>;
  activeEvents: Map<string, ActivePatientEvent>;
}

/** A present patient with required rut and name (narrowed from optional contract). */
type PatientAnalysisPresentPatient = PatientAnalysisPatientContract & {
  rut: string;
  patientName: string;
};

export type PatientAnalysisOccupiedBedEntry = [string, PatientAnalysisPresentPatient];

/* ------------------------------------------------------------------ */
/*  Pure utilities                                                     */
/* ------------------------------------------------------------------ */

export const normalizeAnalysisRut = (rut: string): string => formatRut(rut).toUpperCase();

export const isPatientAnalysisOccupiedBedEntry = (
  entry: [string, PatientAnalysisPatientContract | undefined]
): entry is PatientAnalysisOccupiedBedEntry => {
  const patient = entry[1];
  return Boolean(patient?.rut && isValidRut(patient.rut) && patient.patientName?.trim());
};

export const createAnalysisAccumulator = (): AnalysisAccumulator => ({
  patientsMap: new Map<string, MasterPatient>(),
  namesByRut: new Map(),
  activeEvents: new Map<string, ActivePatientEvent>(),
});

/* ------------------------------------------------------------------ */
/*  Processing functions                                               */
/* ------------------------------------------------------------------ */

const createMasterPatient = (
  accumulator: AnalysisAccumulator,
  normalizedRut: string,
  patient: PatientAnalysisPresentPatient,
  date: string,
  now: number
): MasterPatient => {
  const created: MasterPatient = {
    rut: normalizedRut,
    fullName: patient.patientName,
    birthDate: patient.birthDate,
    forecast: patient.insurance,
    gender: patient.biologicalSex,
    hospitalizations: [],
    vitalStatus: 'Vivo',
    lastAdmission: patient.admissionDate || date,
    createdAt: now,
    updatedAt: now,
  };
  accumulator.patientsMap.set(normalizedRut, created);
  return created;
};

/** Process a patient admission presence in a census bed. */
export const registerAdmissionPresence = ({
  accumulator,
  date,
  bedId,
  patient,
  now,
}: {
  accumulator: AnalysisAccumulator;
  date: string;
  bedId: string;
  patient: PatientAnalysisPresentPatient;
  now: number;
}) => {
  const normalizedRut = normalizeAnalysisRut(patient.rut);
  const master =
    accumulator.patientsMap.get(normalizedRut) ??
    createMasterPatient(accumulator, normalizedRut, patient, date, now);

  const name = patient.patientName;
  // The first name can also be the one that needs correction.
  let history = accumulator.namesByRut.get(normalizedRut);
  if (!history) {
    history = {
      rut: normalizedRut,
      description: 'Diferencia de nombres detectada',
      options: [master.fullName],
      records: [],
    };
    accumulator.namesByRut.set(normalizedRut, history);
  }
  const key = name.trim().toLowerCase();
  if (!history.options.some(option => option.trim().toLowerCase() === key))
    history.options.push(name);
  history.records.push({ date, bedId, name, episode: patient.clinicalEpisodeId });

  const active = accumulator.activeEvents.get(normalizedRut);
  if (!active) {
    accumulator.activeEvents.set(normalizedRut, {
      lastSeen: date,
      bedId,
      diagnosis: patient.pathology || 'Ingreso detected by presence',
    });
    master.hospitalizations?.push({
      id: `${date}-ingreso-auto`,
      type: 'Ingreso',
      date: patient.admissionDate || date,
      diagnosis: patient.pathology || 'Ingreso detectado',
      bedName: bedId,
    });
    master.lastAdmission = patient.admissionDate || date;
    return normalizedRut;
  }

  active.lastSeen = date;
  return normalizedRut;
};

export const registerExitEvent = (
  accumulator: AnalysisAccumulator,
  date: string,
  {
    kind,
    item,
  }: { kind: 'egreso'; item: DischargeData } | { kind: 'traslado'; item: TransferData },
  now: number
) => {
  if (!item.rut || !isValidRut(item.rut)) return;
  const rut = normalizeAnalysisRut(item.rut);
  let master = accumulator.patientsMap.get(rut);

  // A same-day exit can be the only record of an admission.
  if (!master) {
    const admissionDate = item.admissionDate || date;
    master = createMasterPatient(
      accumulator,
      rut,
      {
        rut: item.rut,
        patientName: item.patientName,
        admissionDate,
        insurance: kind === 'egreso' ? item.insurance : undefined,
      },
      date,
      now
    );
    master.hospitalizations?.push({
      id: `${admissionDate}-ingreso-auto`,
      type: 'Ingreso',
      date: admissionDate,
      diagnosis: item.diagnosis || `Ingreso detectado desde ${kind}`,
      bedName: item.bedName,
    });
  }
  master.hospitalizations?.push({
    id: `${date}-${kind}`,
    type: kind === 'egreso' ? 'Egreso' : 'Traslado',
    date,
    diagnosis: item.diagnosis || 'S/D',
    bedName: item.bedName,
    ...(kind === 'traslado' ? { receivingCenter: item.receivingCenter } : {}),
  });
  if (kind === 'egreso') {
    master.lastDischarge = date;
    if (item.status === 'Fallecido') {
      master.vitalStatus = 'Fallecido';
      master.hospitalizations?.push({
        id: `${date}-defuncion`,
        type: 'Fallecimiento',
        date,
        diagnosis: item.diagnosis,
      });
    }
  }
  accumulator.activeEvents.delete(rut);
};

/** Auto-discharge patients not found in today's census. */
export const closePatientsMissingFromCensus = (
  accumulator: AnalysisAccumulator,
  rutsInCensusToday: Set<string>
) => {
  for (const [rut, active] of accumulator.activeEvents) {
    if (rutsInCensusToday.has(rut)) continue;

    const master = accumulator.patientsMap.get(rut);
    if (master) {
      master.hospitalizations?.push({
        id: `${active.lastSeen}-egreso-auto`,
        type: 'Egreso',
        date: active.lastSeen,
        diagnosis: active.diagnosis || 'Salida automática (no detectado en censo)',
        bedName: active.bedId,
      });
      master.lastDischarge = active.lastSeen;
    }

    accumulator.activeEvents.delete(rut);
  }
};
