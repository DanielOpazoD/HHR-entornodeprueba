import { isUnavailableForAdmission } from '../domain/censusReconciliationPredicates';
import type { PatientData } from '@/types/domain/patient';

import type { DailyRecord } from '@/types/domain/dailyRecord';
import type {
  AdmissionEntry,
  CensusImportDiff,
  PreviousDayEdit,
} from '../contracts/censusImportDiff';
import { clinicalAdmissionDay } from '../domain/censusDayPolicy';
import { mapRayenBed } from '../mapping/bedMapping';
import { encounterWallClockInRapaNui } from '../mapping/encounterWallClock';
import { resolveClinicalDayForDateTime } from '@/utils/clinicalDayAdmissionUtils';
import { missingHistoricalDiagnosis } from './historicalAdmissionPatch';
import { isSameDocumentBeforeLetterRule, normalizeRut } from '@/utils/rutUtils';
export type HistoricalAdmissionSubject = {
  day: string;
  kind: 'principal' | 'clinical-crib';
  bedId: string;
  patient: PatientData;
  principal: PatientData;
};
// The principal and newborn can belong to different nursing days.
export const previousNightAdmissionDays = (admission: AdmissionEntry, censusDay: string) => {
  const { source, patient } = admission;
  const wallClock = encounterWallClockInRapaNui(source?.admissionDatetime);
  const principalDay =
    source && wallClock?.slice(0, 10) === censusDay ? clinicalAdmissionDay(source) : '';
  const crib = patient.clinicalCrib;
  const time = crib?.admissionTime?.trim().slice(0, 5);
  const cribDay =
    time && crib?.admissionDate?.trim() === censusDay
      ? (resolveClinicalDayForDateTime(censusDay, time) ?? censusDay)
      : '';
  return {
    principalDay: principalDay < censusDay ? principalDay : '',
    cribDay: cribDay < censusDay ? cribDay : '',
  };
};

const historicalSubjects = (diff: CensusImportDiff, censusDay: string) => {
  const subjects: HistoricalAdmissionSubject[] = [];
  for (const admission of [...diff.admissions, ...(diff.previousDayAdmissionCandidates ?? [])]) {
    const bedId = admission.source?.verifiedBedPlacement?.bedId;
    if (admission.isCma || !bedId) continue;
    const { principalDay, cribDay } = previousNightAdmissionDays(admission, censusDay);
    const principal = admission.patient;
    if (principalDay)
      subjects.push({ day: principalDay, kind: 'principal', bedId, patient: principal, principal });
    if (
      cribDay &&
      principal.clinicalCrib &&
      mapRayenBed({ clinicalCribParentBedId: bedId }).isClinicalCrib
    ) {
      subjects.push({
        day: cribDay,
        kind: 'clinical-crib',
        bedId,
        patient: principal.clinicalCrib,
        principal,
      });
    }
  }
  return subjects;
};

const samePatient = (candidate: PatientData | undefined, expected: PatientData): boolean => {
  if (!candidate) return false;
  const episodeId = expected.clinicalEpisodeId?.trim();
  if (episodeId && candidate.clinicalEpisodeId) {
    return candidate.clinicalEpisodeId === episodeId;
  }
  return (
    !!normalizeRut(expected.rut) && isSameDocumentBeforeLetterRule(candidate.rut, expected.rut)
  );
};

const findSubject = (
  beds: DailyRecord['beds'] | undefined,
  subject: HistoricalAdmissionSubject
) => {
  for (const [id, bed] of Object.entries(beds ?? {})) {
    const patient = subject.kind === 'principal' ? bed : bed.clinicalCrib;
    if (patient && samePatient(patient, subject.patient)) return { id, bed, patient };
  }
  return undefined;
};

const subjectKey = (
  day: string,
  kind: HistoricalAdmissionSubject['kind'],
  bedId: string,
  patient: { clinicalEpisodeId?: string; rut?: string }
) => [day, kind, bedId, patient.clinicalEpisodeId?.trim() || normalizeRut(patient.rut)].join(':');

export const previousDayAdmissionDays = (diff: CensusImportDiff, censusDay: string): string[] =>
  historicalSubjects(diff, censusDay).map(subject => subject.day);

export const planPreviousDayAdmissionEdits = (
  diff: CensusImportDiff,
  censusDay: string,
  records: ReadonlyMap<string, DailyRecord | null>,
  isAdmin: boolean,
  canWrite: (day: string, isAdmin: boolean) => boolean
): PreviousDayEdit[] => {
  const subjectsByDay = new Map<string, HistoricalAdmissionSubject[]>();
  for (const subject of historicalSubjects(diff, censusDay)) {
    const existing = findSubject(records.get(subject.day)?.beds, subject);
    if (
      existing &&
      !Object.keys(missingHistoricalDiagnosis(existing.patient, subject.patient)).length
    )
      continue;
    const subjects = subjectsByDay.get(subject.day) ?? [];
    subjects.push(subject);
    subjectsByDay.set(subject.day, subjects);
  }
  const edits: PreviousDayEdit[] = [];
  for (const day of [...subjectsByDay.keys()].sort()) {
    const candidates = subjectsByDay.get(day) ?? [];
    const record = records.get(day);
    // La MISMA aplicación (pura) que usará la escritura decide qué sujetos son
    // aplicables y cuáles se omiten con motivo — así una cuna cuya madre llega
    // en esta misma corrección no queda bloqueada por evaluar el registro sin
    // simular el orden.
    const simulation = record ? applyHistoricalAdmissions(record, candidates) : null;
    const subjects = simulation
      ? candidates.filter(subject => findSubject(simulation.record.beds, subject))
      : candidates;
    const omitted = simulation?.omitted ?? [];
    // Un día donde TODO quedó omitido no es una edición: confirmar no escribiría
    // nada, y mostrarlo con casilla de aceptación era ruido en cada corrida.
    if (subjects.length === 0) continue;
    const isSigned = Boolean(record?.medicalSignature);
    const withinEditingWindow = canWrite(day, isAdmin);
    edits.push({
      day,
      reason: 'admission-night-shift-correction',
      patientNames: subjects.map(subject => subject.patient.patientName),
      recordExists: !!record,
      withinEditingWindow,
      isSigned,
      ...(record && !isSigned && withinEditingWindow
        ? { automaticNightAdmission: true as const }
        : {}),
      admissionSubjects: subjects.map(subject => ({
        kind: subject.kind,
        bedId: subject.bedId,
        clinicalEpisodeId: subject.patient.clinicalEpisodeId,
        rut: subject.patient.rut,
      })),
      ...(omitted.length > 0 ? { omittedAdmissions: omitted } : {}),
    });
  }
  return edits;
};

export interface OmittedHistoricalAdmission {
  patientName: string;
  reason: string;
}

// Simulate and commit with the same rules. A changed bed omits only the affected
// admission. Process principals first so a crib can follow its mother in this batch.
export const applyHistoricalAdmissions = (
  record: DailyRecord,
  subjects: HistoricalAdmissionSubject[]
): { record: DailyRecord; applied: number; omitted: OmittedHistoricalAdmission[] } => {
  const beds = { ...record.beds };
  let applied = 0;
  const omitted: OmittedHistoricalAdmission[] = [];
  const ordered = [...subjects].sort((left, right) =>
    left.kind === right.kind ? 0 : left.kind === 'principal' ? -1 : 1
  );
  for (const subject of ordered) {
    const existing = findSubject(beds, subject);
    if (existing) {
      const { id, bed, patient } = existing;
      const missing = missingHistoricalDiagnosis(patient, subject.patient);
      if (!Object.keys(missing).length) continue;
      const updated = { ...patient, ...missing };
      beds[id] = subject.kind === 'principal' ? updated : { ...bed, clinicalCrib: updated };
      applied += 1;
      continue;
    }
    const patientName = subject.patient.patientName;
    if (subject.kind === 'principal') {
      const occupant = beds[subject.bedId];
      if (isUnavailableForAdmission(occupant)) {
        omitted.push({
          patientName,
          reason: occupant.isBlocked
            ? `${subject.bedId} está bloqueada ese día`
            : `${subject.bedId} está ocupada ese día por ${occupant.patientName}`,
        });
        continue;
      }
      beds[subject.bedId] = {
        ...subject.patient,
        bedId: subject.bedId,
        clinicalCrib: undefined,
      };
      applied += 1;
      continue;
    }
    const principalBed = Object.entries(beds).find(([, patient]) =>
      samePatient(patient, subject.principal)
    );
    if (!principalBed) {
      omitted.push({
        patientName,
        reason: 'la madre no está en el censo de ese día',
      });
      continue;
    }
    const [bedId, principal] = principalBed;
    if (principal.isBlocked || !mapRayenBed({ clinicalCribParentBedId: bedId }).isClinicalCrib) {
      omitted.push({ patientName, reason: `${bedId} no admite una cuna RN` });
      continue;
    }
    if (principal.clinicalCrib) {
      omitted.push({ patientName, reason: `${bedId} ya conserva otro recién nacido` });
      continue;
    }
    beds[bedId] = {
      ...principal,
      clinicalCrib: { ...subject.patient, bedId },
    };
    applied += 1;
  }
  return {
    record: applied > 0 ? { ...record, beds, lastUpdated: new Date().toISOString() } : record,
    applied,
    omitted,
  };
};

export const confirmedPreviousDayAdmissionsByDay = (
  diff: CensusImportDiff,
  censusDay: string,
  isAdmin: boolean,
  canWrite: (day: string, isAdmin: boolean) => boolean
): Map<string, HistoricalAdmissionSubject[]> => {
  const confirmedKeys = new Set(
    (diff.previousDayEdits ?? [])
      .filter(
        edit =>
          edit.reason === 'admission-night-shift-correction' &&
          edit.recordExists &&
          edit.withinEditingWindow &&
          !edit.isSigned
      )
      .flatMap(edit =>
        (edit.admissionSubjects ?? []).map(subject =>
          subjectKey(edit.day, subject.kind, subject.bedId, subject)
        )
      )
  );
  const byDay = new Map<string, HistoricalAdmissionSubject[]>();
  for (const subject of historicalSubjects(diff, censusDay)) {
    const { day, kind, bedId, patient } = subject;
    if (!canWrite(day, isAdmin) || !confirmedKeys.has(subjectKey(day, kind, bedId, patient)))
      continue;
    const list = byDay.get(day) ?? [];
    list.push(subject);
    byDay.set(day, list);
  }
  return byDay;
};
