import type { PatientData } from '@/types/domain/patient';

/**
 * Persists the clinical closures Eloísa already verified — medical and nursing discharge — on the
 * beds that stay occupied, so the census can remind the pending administrative egreso in Gestión de
 * Camas. Only confirmed closures are written; an inconclusive observation never erases a previous
 * confirmation.
 */

import { matchesDischargeEpisode } from './dischargeSubjectIdentity';

import type { PendingAdministrativeDischargeEntry } from '../contracts/censusImportDiff';
import { isOccupiedCensusPatient } from './censusReconciliationPredicates';

type ClosureState = 'confirmed' | 'not-detected' | 'unknown';

type StoredVerification = NonNullable<PatientData['dischargeVerification']>;

/**
 * Resolves one dimension across every observation of the same patient. A confirmation always wins
 * (conflicting captures are rare and the reminder is the safe side to keep); an explicit
 * `not-detected` erases it; `unknown` or an absent observation preserves what was already stored.
 */
const resolveClosureState = (
  entries: PendingAdministrativeDischargeEntry[],
  read: (entry: PendingAdministrativeDischargeEntry) => ClosureState,
  previous?: ClosureState
): ClosureState => {
  if (entries.some(entry => read(entry) === 'confirmed')) return 'confirmed';
  if (entries.some(entry => read(entry) === 'not-detected')) return 'not-detected';
  return previous ?? 'unknown';
};

const clearVerification = (
  beds: Record<string, PatientData>,
  bedId: string,
  patient: PatientData
): void => {
  if (!patient.dischargeVerification) return;
  const { dischargeVerification: _clearedVerification, ...patientWithoutVerification } = patient;
  beds[bedId] = patientWithoutVerification as PatientData;
};

// Solo se modifica la copia de trabajo del censo. La confirmación administrativa
// se procesa por separado y nunca se deduce de las epicrisis.
export const applyRayenDischargeVerification = (
  beds: Record<string, PatientData>,
  pendingAdministrativeDischarges: PendingAdministrativeDischargeEntry[]
): void => {
  const entriesByBed = new Map<string, PendingAdministrativeDischargeEntry[]>();
  for (const entry of pendingAdministrativeDischarges) {
    const entries = entriesByBed.get(entry.bedId);
    if (entries) entries.push(entry);
    else entriesByBed.set(entry.bedId, [entry]);
  }

  for (const [bedId, entries] of entriesByBed) {
    const patient = beds[bedId];
    if (!isOccupiedCensusPatient(patient)) continue;
    const ownEntries = entries.filter(entry => matchesDischargeEpisode(patient, entry));
    if (ownEntries.length === 0) continue;

    const stored = patient.dischargeVerification;
    const previous = stored?.encounterId === patient.clinicalEpisodeId ? stored : undefined;
    const nursingEpicrisis = resolveClosureState(
      ownEntries,
      entry => entry.verification.nursingEpicrisis,
      previous?.nursingEpicrisis
    );

    // En este episodio el egreso de enfermería exige el alta médica previa.
    const medicalEpicrisis =
      nursingEpicrisis === 'confirmed'
        ? 'confirmed'
        : resolveClosureState(
            ownEntries,
            entry => entry.verification.medicalEpicrisis,
            previous?.medicalEpicrisis
          );
    if (medicalEpicrisis !== 'confirmed') {
      clearVerification(beds, bedId, patient);
      continue;
    }

    const medicalEntry = ownEntries.find(
      entry => entry.verification.medicalEpicrisis === 'confirmed'
    );
    const encounterId = patient.clinicalEpisodeId;
    // La fecha que informa Eloísa corresponde al alta médica, no al cierre de enfermería.
    const registeredAt =
      medicalEntry?.source?.dischargeDatetime ?? previous?.registeredAt ?? undefined;

    const dischargeVerification: StoredVerification = {
      medicalEpicrisis,
      nursingEpicrisis,
      ...(encounterId ? { encounterId } : {}),
      ...(registeredAt ? { registeredAt } : {}),
    };

    beds[bedId] = { ...patient, dischargeVerification };
  }
};
