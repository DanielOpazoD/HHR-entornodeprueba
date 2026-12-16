import type { RayenEncounter } from '../contracts/rayenSnapshot';
import { resolveClinicalDayForDateTime } from '@/utils/clinicalDayAdmissionUtils';
import { encounterWallClockInRapaNui } from '../mapping/encounterWallClock';
import { resolveClinicalDayBounds } from '@/utils/clinicalDayScheduleUtils';

/** Last second before the 08:00/09:00 nursing handoff, on the Rapa Nui wall clock. */
export const censusNightCloseTimestamp = (censusDay: string): string => {
  const { nextDay, nightEnd } = resolveClinicalDayBounds(censusDay);
  const close = new Date(`${nextDay}T${nightEnd}:00Z`).getTime();
  return new Date(close - 1000).toISOString().slice(0, 19);
};

/** Parse the literal date prefix. Report cells and census labels differ on leading spaces. */
export const toIsoDay = (value: string): string => {
  const iso = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dmy = value.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
  const [, day, month, year] = dmy ?? [];
  return day && month && year ? `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}` : '';
};

export const toIsoCensusDay = (raw: string | undefined): string => toIsoDay((raw ?? '').trim());

/** Clinical nursing day that owns the encounter admission in the Rapa Nui wall clock. */
export const clinicalAdmissionDay = (encounter: RayenEncounter): string => {
  const admission = encounterWallClockInRapaNui(encounter.admissionDatetime);
  if (!admission) return '';
  const day = admission.slice(0, 10);
  const time = admission.slice(11, 16);
  return resolveClinicalDayForDateTime(day, time) ?? day;
};

/**
 * A late synchronization must not add a patient before their clinical nursing day.
 * Admissions during the next calendar day's madrugada still belong to the preceding night shift.
 */
export const admittedAfterCensusDay = (encounter: RayenEncounter, censusDay: string): boolean => {
  if (!censusDay) return false;
  const admissionDay = clinicalAdmissionDay(encounter);
  return admissionDay !== '' && admissionDay > censusDay;
};
