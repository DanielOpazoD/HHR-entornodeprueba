import type { PatientData } from '@/types/domain/patient';
import type { DischargeEntry } from './censusImportDiff';
import type { RayenEncounter } from './rayenSnapshot';

export type MaternalDischargeCribAction =
  'hospitalize-rn' | 'await-joint-discharge' | 'both-discharged' | 'defer';

/**
 * Explicit clinical review emitted when Gestión de Camas reports a maternal discharge (`alta`)
 * while her nested newborn crib is still active (either active in Eloísa or a local HHR crib).
 * Prevents silent maternal discharge + silent healthy-crib promotion without human confirmation.
 */
export interface MaternalDischargeWithActiveCribReview {
  /** Stable identifier for this review (`${motherBedId}:${motherEpisodeId}`). */
  reviewId: string;
  motherBedId: string;
  motherEpisodeId: string;
  motherName: string;
  motherRut: string;
  /** Complete administrative discharge entry held back pending clinician decision. */
  maternalDischarge: DischargeEntry;
  /** Merged active newborn patient preserving local HHR clinical notes, CUDYR and devices. */
  newborn: PatientData;
  newbornEpisodeId: string;
  newbornName: string;
  /** Original Eloísa newborn encounter when available (supplies `sourceService` for CUDYR). */
  newbornSource?: RayenEncounter;
  /** Suggested regular inpatient bed if the clinician chooses `hospitalize-rn` (usually the mother's bed). */
  suggestedTargetBedId: string;
  /** Regular beds available for `hospitalize-rn` (includes `motherBedId` because it vacates atomically). */
  availableBeds: string[];
  newbornHasMedicalEpicrisis: boolean;
  newbornHasNursingEpicrisis: boolean;
  /** True when the crib only exists locally (`ep_` / `legacy_ep_`) and is absent from Eloísa's snapshot. */
  isLocalOnlyCrib?: boolean;
  /** Number of unchanged aggregate entries (mother + unchanged crib) superseded once resolved. */
  unchangedCountDelta?: number;
}

export interface MaternalDischargeWithActiveCribResolution {
  reviewId: string;
  action: MaternalDischargeCribAction;
  /** Target regular bed for `hospitalize-rn` (defaults to `suggestedTargetBedId`). */
  targetBedId?: string;
  /** Clinical wall-clock ISO instant (Rapa Nui) for `hospitalize-rn` CUDYR eligibility. */
  effectiveAt?: string;
}
