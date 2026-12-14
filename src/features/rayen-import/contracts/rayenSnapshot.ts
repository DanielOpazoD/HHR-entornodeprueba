/**
 * Input contract for the Rayen → HHR census import.
 *
 * A `RayenCensusSnapshot` is what the browser extension produces after reading
 * Rayen (fichamedico) and normalizing it. This module only depends on this shape,
 * never on Rayen's raw API, so the extension and the app stay decoupled.
 *
 * See `Eloisa Hospitalizados/PLAN-SINCRONIZACION.md` for the field-level mapping.
 */

/** One admitted encounter read from Rayen, already normalized by the extension. */
export interface RayenEncounter {
  /** Rayen `encId` — stable episode id. Maps to `PatientData.clinicalEpisodeId`. */
  encounterId: string;
  /** Patient RUN or passport. May arrive raw ("100001314") or formatted ("10.000.131-4"). */
  run: string;
  /** Explicit identifier kind when the source reports it (e.g., Pasaporte vs RUT). */
  documentType?: 'RUT' | 'Pasaporte';
  /** Given name(s) — Rayen `firstGivenName`. */
  firstGivenName: string;
  /** Additional given names — Rayen `nextGivenNames`. */
  nextGivenNames?: string;
  /** First family name — Rayen `firstFamilyName`. */
  firstFamilyName: string;
  /** Second family name — Rayen `secondFamilyName`. */
  secondFamilyName?: string;
  /**
   * Set on encounters rebuilt from an HHR record whose split Eloísa never confirmed: their name
   * parts are HHR's, so the mapped patient is not marked as carrying Eloísa's split.
   */
  namePartsFromHhr?: boolean;
  /** ISO birth date — Rayen `birthDate`. */
  birthDate?: string;
  /** Administrative sex text: "Mujer" | "Hombre" — Rayen `adseName`. */
  administrativeSex?: string;
  /** Gender text: "Femenina" | "Masculino" — Rayen `genero`/`gendName`. */
  gender?: string;
  /** Service / department short name — Rayen `hospitalDepartmentShortName` or area name. Used to detect CMA. */
  service?: string;
  /** Room short name — Rayen `roomShortName` (e.g. "H1", "Recuperacion 1", "CMA R1"). */
  room?: string;
  /** Bed short name — Rayen `bedShortName` (e.g. "C2", "R1", "CMAR1"). */
  bed?: string;
  /**
   * HHR parent bed for an occupied physical crib, verified against Gestion de Camas `/beds`.
   * The newborn is represented as `beds[parent].clinicalCrib`, never as an independent HHR bed.
   */
  clinicalCribParentBedId?: string;
  /** Admission datetime — Rayen `encStartPeriod` (ISO). */
  admissionDatetime?: string;
  /** Admission diagnosis text — Rayen `haoDiagName` / `diagnosisName`. */
  diagnosis?: string;
  /** CIE-10 code of the latest active diagnosis in Ficha Medico. */
  diagnosisCode?: string;
  /** Display name paired with `diagnosisCode`. */
  diagnosisDescription?: string;
  /** True if the encounter has a medical discharge (alta médica) in Rayen. */
  hasMedicalDischarge?: boolean;
  /** True if the nurse completed the clinical closure in Rayen; never an administrative egreso authority. */
  hasNurseDischarge?: boolean;
  /** Discharge datetime if discharged (ISO). */
  dischargeDatetime?: string;
  /** True if the patient is deceased. */
  isDead?: boolean;
  /** True if the patient is in isolation. */
  isIsolated?: boolean;
  /** Isolation precaution label exposed by Ficha Médico, when available. */
  isolationType?: string;
  /** Microorganism associated with the active isolation, when available. */
  isolationMicroorganism?: string;
  /** True if the patient is GES. */
  isGes?: boolean;
  /** Stable Rayen practitioner id assigned as treating physician for this episode. */
  treatingPhysicianId?: string;
  /** Display name resolved from Rayen's facility physician catalog. */
  treatingPhysicianName?: string;
  /** HHR-only catalog enrichment used while planning an import; never supplied by Rayen. */
  treatingPhysicianSpecialty?: string;
  /**
   * Physical placement proven by the matching Ficha/report evidence, an exact statistical-
   * discharge interval, or the already-persisted historical HHR census for the same episode.
   * It is never persisted as a clinical document.
   */
  verifiedBedPlacement?: {
    source:
      | 'patient-flow-report'
      | 'ficha-admission-location'
      | 'statistical-discharge-interval'
      | 'local-census-history';
    /** HHR bed id resolved from the latest row in the report. */
    bedId: string;
    /** Evidence timestamp or historical-record revision (ISO-like local timestamp). */
    changedAt: string;
  };
}

/** A physician available in the current Rayen facility. */
export interface RayenTreatingPhysician {
  practitionerId: string;
  displayName: string;
}

/** Current physical occupancy proven by Gestión de Camas, without duplicating patient identity. */
export interface RayenActiveBedAssignment {
  encounterId: string;
  bedId: string;
}

/** Aggregate evidence that every per-patient clinical read finished successfully. */
export interface RayenClinicalCoverage {
  total: number;
  completed: number;
  errors: number;
  headerErrors: number;
  diagnosisErrors: number;
  isolationErrors: number;
}

/** A census snapshot captured from Rayen at a point in time. */
export interface RayenCensusSnapshot {
  /** ISO timestamp when the snapshot was captured by the extension. */
  capturedAt: string;
  /** Rayen facility id (1342 for HHR). */
  facilityId: number;
  /** All admitted encounters (real service + CMA virtual service). */
  encounters: RayenEncounter[];
  /** Facility physician catalog captured once per synchronization (no per-patient requests). */
  physicians?: RayenTreatingPhysician[];
  /** Episode-first fallback when Ficha Médico omits an active episode after a service/bed change. */
  activeBedAssignments?: RayenActiveBedAssignment[];
  /** Per-patient read coverage. Legacy snapshots without it are accepted only as partial captures. */
  clinicalCoverage?: RayenClinicalCoverage;
  /**
   * True ONLY when this snapshot is the FULL active census (every service/ward) and every
   * required per-patient clinical read succeeded.
   * A patient present in the HHR census but absent here can be inferred as discharged
   * only when this is `true`. Omitted / `false` is treated conservatively (partial):
   * absent patients are left untouched, never auto-discharged. The extension MUST set
   * this to `true` only after assembling the complete census.
   * HHR requires matching, error-free `clinicalCoverage` before accepting `true` at the bridge.
   */
  isComplete?: boolean;
}

/** Optional aggregate diagnostics; durations overlap and contain no clinical values. */
export interface RayenCaptureTimings {
  captureHealthBefore?: number;
  captureFichaMedico?: number;
  fichaContext?: number;
  fichaListsAndCatalog?: number;
  fichaPatientReads?: number;
  fichaDiagnosisCoding?: number;
  captureGestionCamas?: number;
  captureHealthAfter?: number;
}

/**
 * Evidence that Ficha Medico and Gestion de Camas were captured as one guarded synchronization.
 * The extension only emits this bundle after both sources pass readiness checks before and after
 * capture, the facilities match and the source timestamps remain within the accepted skew.
 */
export interface RayenSyncBundle {
  id: string;
  startedAt: string;
  completedAt: string;
  facilityId: number;
  dateStart: string;
  dateEnd: string;
  fichaMedicoCapturedAt: string;
  gestionCamasCapturedAt: string;
  sourceSkewMs: number;
  captureTimingsMs?: RayenCaptureTimings;
  /** Optional aggregate count from extensions supporting bounded capture recovery. */
  captureRetries?: number;
  egresoRows: import('./egresoReport').EgresoReportRow[];
}

export const matchesCensusCapture = (
  snapshot: RayenCensusSnapshot,
  bundle: RayenSyncBundle,
  range: Pick<RayenSyncBundle, 'dateStart' | 'dateEnd'>
): boolean =>
  bundle.facilityId === snapshot.facilityId &&
  bundle.fichaMedicoCapturedAt === snapshot.capturedAt &&
  bundle.dateStart === range.dateStart &&
  bundle.dateEnd === range.dateEnd;
