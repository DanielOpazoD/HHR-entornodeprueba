import { isValidRut, normalizeRut } from '@/utils/rutUtils';
import { parseCalendarDateUtcNoon } from '@/utils/clinicalDateUtils';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { RayenEncounter } from '../contracts/rayenSnapshot';
import { ageFromBirthDate } from '../mapping/rayenToPatientData';
import { isMaternalCandidatePatient } from './clinicalCribMaternalAssociation';
import { mapRayenBed } from '../mapping/bedMapping';

// Keep each episode once per valid RUN. Local spellings take precedence over source spellings.
const indexMothers = (current: DailyRecord, sources: RayenEncounter[]) => {
  const byRun = new Map<string, Map<string, string>>();
  const add = (episode: string, rut: string) => {
    if (!isValidRut(rut)) return;
    const run = normalizeRut(rut);
    const episodes = byRun.get(run) ?? new Map<string, string>();
    if (!episodes.has(episode)) episodes.set(episode, rut);
    byRun.set(run, episodes);
  };
  const principal = new Set<string>();
  const neonatal = new Set<string>();
  for (const patient of Object.values(current.beds)) {
    const episode = patient.clinicalEpisodeId;
    const crib = patient.clinicalCrib?.clinicalEpisodeId;
    if (crib) neonatal.add(crib);
    if (!episode) continue;
    principal.add(episode);
    if (patient.neonatalPlacementDecision) neonatal.add(episode);
    if (isMaternalCandidatePatient(patient)) add(episode, patient.rut);
  }
  // Noon UTC falls on the census day in Rapa Nui, whatever the computer's zone.
  const day = new Date(parseCalendarDateUtcNoon(current.date) ?? Number.NaN);
  for (const s of sources) {
    if (
      neonatal.has(s.encounterId) ||
      ((s.hasMedicalDischarge || s.hasNurseDischarge) && !principal.has(s.encounterId)) ||
      /^(?:Hombre|Masculino|Male)$/i.test(s.administrativeSex || '') ||
      /^RN\s+de\b/i.test([s.firstGivenName, s.nextGivenNames, s.firstFamilyName].join(' ')) ||
      /^\d+d$/.test(ageFromBirthDate(s.birthDate, day))
    )
      continue;
    const { bedId, isClinicalCrib } = mapRayenBed(s);
    if (!isClinicalCrib && !current.beds[bedId ?? '']?.isBlocked) add(s.encounterId, s.run);
  }
  return byRun;
};

/** Ambiguous parental matches protect the RN document but cannot identify a mother. */
export const createMaternalLookup = (current: DailyRecord, sources: RayenEncounter[]) => {
  let mothers: ReturnType<typeof indexMothers> | undefined;
  return (episode: string, run: string) => {
    if (!isValidRut(run)) return;
    mothers ??= indexMothers(current, sources);
    const candidates = mothers.get(normalizeRut(run));
    if (!candidates) return;
    let rut: string | undefined;
    for (const [id, value] of candidates) {
      if (id === episode) continue;
      if (rut) return { rut: undefined };
      rut = value;
    }
    return rut ? { rut } : undefined;
  };
};

export const neonatalMaternalLookupRut = (
  current: DailyRecord,
  sources: RayenEncounter[],
  episode: string,
  sourceRun: string
) => createMaternalLookup(current, sources)(episode, sourceRun)?.rut;
