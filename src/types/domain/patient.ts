import type { RayenManualReview } from './rayenSync';
import type { PatientClinicalAlert } from './clinicalAlerts';
import type { NeonatalPlacementDecision } from './neonatalPlacementDecision';
import type { Specialty, PatientStatus } from './patientClassification';
import type { CudyrScore } from './cudyr';
import type { DeviceInstance, DeviceDetails } from './devices';
import type { PatientEvaluationScores } from './evaluationScores';
import type { PatientVitalSigns } from './vitalSigns';
import type { ClinicalSyncCheckpoint } from './clinicalSync';
import type { UpcChecklistRecord } from '@/domain/upc/upcContracts';
import type { EloisaManualImportAudit } from '@/shared/contracts/eloisaManualImport';
import type { TransferPaperworkDraft } from './movements';
import type { SpecialtyDecisionMeta } from './specialtyDecision';

/** Original clinical evidence copied into a new day; never a new measurement or sync receipt. */
export interface ClinicalCarryover {
  sourceDate: string;
  clinicalEpisodeId: string;
  vitalsPending: boolean;
  devicesPending: boolean;
}

export type AdmissionOrigin = 'CAE' | 'APS' | 'Urgencias' | 'Pabellón' | 'Otro';

export interface MedicalHandoffAuditActor {
  uid: string;
  displayName: string;
  email: string;
  role?: string;
}

export interface MedicalHandoffAudit {
  lastSpecialistUpdateAt?: string;
  lastSpecialistUpdateBy?: MedicalHandoffAuditActor;
  lastSpecialistUpdateSpecialty?: Specialty | string;
  originalNoteAt?: string;
  originalNoteBy?: MedicalHandoffAuditActor;
  currentStatus?: 'updated_by_specialist' | 'confirmed_current';
  currentStatusDate?: string;
  currentStatusAt?: string;
  currentStatusBy?: MedicalHandoffAuditActor;
  currentStatusSpecialty?: Specialty | string;
}

export interface MedicalHandoffEntry {
  id: string;
  specialty: Specialty | string;
  note: string;
  originalNoteAt?: string;
  originalNoteBy?: MedicalHandoffAuditActor;
  updatedAt?: string;
  updatedBy?: MedicalHandoffAuditActor;
  currentStatus?: 'updated_by_specialist' | 'confirmed_current';
  currentStatusDate?: string;
  currentStatusAt?: string;
  currentStatusBy?: MedicalHandoffAuditActor;
}

export type GinecobstetriciaType = 'Obstétrica' | 'Ginecológica';
export type DeliveryRoute = 'Vaginal' | 'Cesárea';
export type CesareanLabor = 'Sin TdP' | 'Con TdP';

/** Eloísa diagnosis present when a manual override started, used to detect newer Eloísa updates. */
export interface DiagnosisManualOverrideBase {
  pathology: string;
  cie10Code?: string;
}

export interface PatientData {
  bedId: string;
  isBlocked: boolean;
  blockedReason?: string;
  bedName?: string;

  // Dynamic Furniture Configuration
  bedMode: 'Cama' | 'Cuna'; // Defines if the physical spot is set up as a Bed or a Crib (Census relevant)
  /** @deprecated Legacy RN-sano flag. Kept only to read older records; new RNs use clinicalCrib. */
  hasCompanionCrib: boolean;

  // Nested Patient Data for Clinical Crib (Sick Newborn sharing room with Mother)
  clinicalCrib?: PatientData;
  /** Proven parental identity for source PDF validation, never the RN personal document. */
  neonatalMaternalRut?: string;
  neonatalPlacementDecision?: NeonatalPlacementDecision;

  /** Drafts awaiting transfer, bound to this hospitalization and the receiving hospital. */
  transferPaperwork?: Record<string, { subject: string; draft: TransferPaperworkDraft }>;

  patientName: string;
  firstName?: string;
  lastName?: string;
  secondLastName?: string;
  /** Absent when the split was typed in HHR or guessed from `patientName`. */
  namePartsSource?: PatientNamePartsSource;
  identityStatus?: PatientIdentityStatus;
  rut: string;
  documentType?: 'RUT' | 'Pasaporte'; // Switcher
  /** Local document edit. A valid RUN correction for the same episode can replace a local RUN. */
  documentManualOverride?: boolean;
  age: string;
  birthDate?: string;
  biologicalSex?: 'Masculino' | 'Femenino' | 'Indeterminado';
  insurance?: 'Fonasa' | 'Isapre' | 'Particular';

  // Demographics Update
  admissionOrigin?: AdmissionOrigin;
  admissionOriginDetails?: string; // For 'Otro'
  origin?: 'Residente' | 'Turista Nacional' | 'Turista Extranjero'; // Now labeled "Condición de permanencia"

  isRapanui?: boolean;
  pathology: string;
  /** A deliberate local diagnosis edit survives subsequent Eloísa imports until Eloísa records a newer diagnosis or it is unlocked. */
  diagnosisManualOverride?: boolean;
  /** Eloísa diagnosis present when the manual edit started; a different Eloísa diagnosis re-enables sync review. */
  diagnosisManualOverrideBase?: DiagnosisManualOverrideBase;
  snomedCode?: string; // Standardized SNOMED CT code
  cie10Code?: string; // Standardized CIE-10 code
  cie10Description?: string; // Official CIE-10 description recorded at selection
  diagnosisComments?: string; // New field for sub-diagnosis details (e.g. surgical dates)
  /** Stable Rayen practitioner id for the treating physician, when assigned. */
  treatingPhysicianId?: string;
  /** Treating physician display name for census presentation and manual fallback. */
  treatingPhysicianName?: string;
  /** Clinician dismissed for this episode; a different Rayen assignment remains eligible. */
  dismissedTreatingPhysician?: {
    episodeId: string;
    practitionerId?: string;
    name?: string;
    displayName?: string;
  };
  specialty: Specialty | string;
  /** Server-confirmed decision for this clinical episode; never authored by census/import clients. */
  specialtyAssignment?: SpecialtyDecisionMeta;
  ginecobstetriciaType?: GinecobstetriciaType;
  /** Optional secondary specialty for co-managed patients. Not used for statistics. */
  secondarySpecialty?: Specialty | string;
  status: PatientStatus;
  admissionDate: string;
  admissionTime?: string;
  hasWristband: boolean;
  devices: string[];
  deviceDetails?: DeviceDetails; // Dates/notas for tracked devices (CUP, CVC, VMI, VVP)
  surgicalComplication: boolean;
  isUPC: boolean;
  /** True when the patient is under isolation precautions (synced from Ficha Médico). */
  isIsolated?: boolean;
  /** Isolation precaution label supplied by Ficha Médico, when available. */
  isolationType?: string;
  /** Microorganism associated with the active isolation, when supplied by Ficha Médico. */
  isolationMicroorganism?: string;
  /**
   * Cierre clínico verificado en Eloísa mientras la cama sigue ocupada, recalculado en cada
   * conciliación del censo. `confirmed` en `medicalEpicrisis` significa que el alta médica ya está
   * registrada; `nursingEpicrisis` refleja el alta de enfermería. En ambos casos lo que falta es
   * el egreso administrativo en Gestión de Camas.
   */
  dischargeVerification?: {
    medicalEpicrisis: 'confirmed' | 'not-detected' | 'unknown';
    nursingEpicrisis: 'confirmed' | 'not-detected' | 'unknown';
    /** `encId` del episodio que respalda la verificación. */
    encounterId?: string;
    /** ISO del alta médica informada por Eloísa, cuando la trae. */
    registeredAt?: string;
  };
  /** Structured UPC checklist with UCI/UTI criteria and derived classification. */
  upcChecklist?: UpcChecklistRecord;
  location?: string;
  /** Optional first day the patient was observed in census; used for admission audits. */
  firstSeenDate?: string;
  /** Stable episode identifier. Optional during legacy tuple-to-ID migration. */
  clinicalEpisodeId?: string;

  /** Technical/audit-only metadata. It is not rendered in the clinical census. */
  eloisaManualImportAudit?: EloisaManualImportAudit;

  // CUDYR Data
  cudyr?: CudyrScore;

  // Handoff / Nursing Evolution (Shift-based)
  handoffNote?: string; // Legacy/fallback
  handoffNoteDayShift?: string; // Turno Largo (8:00-20:00)
  handoffNoteNightShift?: string; // Turno Noche (20:00-08:00)

  // Medical Handoff
  medicalHandoffNote?: string;
  medicalHandoffAudit?: MedicalHandoffAudit;
  medicalHandoffEntries?: MedicalHandoffEntry[];

  // Clinical Events (procedures, surgeries, cultures, etc.)
  clinicalEvents?: ClinicalEvent[];

  /**
   * Detailed history of individual device instances.
   * Allows tracking multiple same-type devices (e.g., 2+ VVPs) with separate timelines.
   */
  deviceInstanceHistory?: DeviceInstance[];

  /**
   * Nursing evaluation scales (Braden UPP + Downton falls) synced from Ficha Médico.
   * Risk level / planned care / reapplication due-date are derived at display time from the total
   * and the patient's age (see `bradenRisk` in `features/census/domain`).
   */
  evaluationScores?: PatientEvaluationScores;

  /** Latest vital signs (PA, FC, SatO₂, T°, FR, EVA) synced from Ficha Médico. */
  vitalSigns?: PatientVitalSigns;
  deviceReview?: RayenManualReview & {
    /** Explicitly empty is a confirmed absence. Legacy receipts lack this field. */
    active?: { type: string; installationDate: string; installationTime?: string }[];
    sourceEvidence?: string;
  };
  identityReview?: RayenManualReview & {
    localDocument: string;
    sourceDocument: string;
    sourceName: string;
  };
  bedReview?: RayenManualReview & { confirmedBedId?: string; fromBedId?: string };
  dischargeReview?: RayenManualReview & { answer?: 'hospitalized' };

  /**
   * Vital-signs history synced from Ficha Médico (most-recent-first, on or before the census day),
   * so the census can show several days of measurements. Bounded to the most recent readings.
   */
  vitalSignsHistory?: PatientVitalSigns[];

  /** Versioned, privacy-safe cursors for incremental Eloisa clinical enrichment. */
  clinicalSyncCheckpoint?: ClinicalSyncCheckpoint;
  clinicalCarryover?: ClinicalCarryover;

  /** Active «Alertas» notes of the Eloísa chart, newest first, from the day's sync. */
  clinicalAlerts?: PatientClinicalAlert[];
  fluidBalance?: PatientFluidBalance;

  // Obstetric delivery tracking (Ginecobstetricia only)
  deliveryRoute?: DeliveryRoute;
  deliveryDate?: string; // ISO date string
  deliveryCesareanLabor?: CesareanLabor;
}

export type PatientIdentityStatus = 'provisional' | 'official';

/** `eloisa`: the given-name/surname split was read from Eloísa's separate name fields. */
export type PatientNamePartsSource = 'eloisa';

export interface ClinicalEvent {
  id: string;
  name: string;
  date: string;
  note?: string;
  createdAt: string;
}

/** Eloísa totals for one hospital day, 08:00 through 07:59 the next day. */
export interface FluidBalancePeriod {
  intakeMl: number;
  urineOutputMl: number;
  records: number;
}

export interface PatientFluidBalance {
  censusDate: string;
  day: FluidBalancePeriod;
  night: FluidBalancePeriod;
}

/** One intake or output of Eloísa's balance. Read on demand and only shown, never stored. */
export interface FluidBalanceRecord {
  key: string;
  /** Hospital wall clock anchored in UTC, like the vital signs rows. */
  at: number;
  kind: 'in' | 'out';
  name: string;
  isUrine: boolean;
  ml: number;
  /** Added by hand in HHR, and its identifier there; Eloísa does not have it. */
  manualId?: string;
}
