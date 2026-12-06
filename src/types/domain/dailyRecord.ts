import type { BedType } from './beds';
import type { PatientData } from './patient';
import type { DischargeData, TransferData, CMAData } from './movements';
import type {
  MedicalHandoffBySpecialty,
  MedicalSignature,
  MedicalSignatureByScope,
  MedicalSignatureScope,
  MedicalSignatureTimestampByScope,
} from './dailyRecordMedicalHandoff';
import type { DailyRecordStaffingDetailsV1 } from './dailyRecordStaffingDetails';
import type { RayenSyncEvent, RayenSyncMeta } from './rayenSync';
import type { RayenBedCollisionResolutionReceipt } from '@/types/domain/rayenSync';
export type {
  MedicalHandoffActor,
  MedicalHandoffBySpecialty,
  MedicalHandoffDailyContinuityEntry,
  MedicalSignature,
  MedicalSignatureByScope,
  MedicalSignatureScope,
  MedicalSignatureTimestampByScope,
  MedicalSpecialty,
  MedicalSpecialtyHandoffNote,
} from './dailyRecordMedicalHandoff';
export type { DailyRecordPatch, DailyRecordPatchPath } from './dailyRecordPatch';
export type {
  RayenExtensionEndpointStatus,
  RayenSyncChanges,
  RayenSyncCoverage,
  RayenSyncEvent,
  RayenSyncFailureReason,
  RayenSyncMeta,
  RayenSyncSource,
  RayenSyncStatus,
} from './rayenSync';

export interface DailyRecord {
  date: string;
  beds: Record<string, PatientData>;
  bedTypeOverrides?: Record<string, BedType>;
  discharges: DischargeData[];
  transfers: TransferData[];
  cma: CMAData[]; // Cirugía Mayor Ambulatoria
  lastUpdated: string;
  /** Last Eloísa sync applied to this day (who + when) — shown next to the sync button. */
  rayenSync?: RayenSyncMeta;
  /** Bounded, aggregate-only history of user-initiated Eloísa sync attempts for this day. */
  rayenSyncHistory?: RayenSyncEvent[];
  /** Reviewed CMA/physical-bed decisions, reused only while the recorded outcome still matches. */
  rayenBedCollisionResolutions?: RayenBedCollisionResolutionReceipt[];
  /**
   * Server-set marker (a `ClinicalDerivedLayout` when understood): the day's moved clinical fields
   * live in `clinicalDerived` documents. Kept as stored; read it through `readClinicalDerivedLayout`.
   */
  clinicalDerivedLayout?: unknown;
  /** Unix timestamp (ms) for the start of the day, used for security rule validation */
  dateTimestamp?: number;
  /** Version of the data structure, used to prevent corruption from old clients */
  schemaVersion?: number;
  /** @deprecated Use nursesDayShift / nursesNightShift instead. Maintained only for legacy compatibility on read. */
  nurses?: string[];
  /** @deprecated Use nursesDayShift[0]. Maintained only for legacy compatibility on read. */
  nurseName?: string;
  nursesDayShift?: string[]; // Turno Largo nurses
  nursesNightShift?: string[]; // Turno Noche nurses
  tensDayShift?: string[]; // Turno Largo TENS (max 3)
  tensNightShift?: string[]; // Turno Noche TENS (max 3)
  staffingDetailsV1?: DailyRecordStaffingDetailsV1;
  activeExtraBeds: string[];

  // ===== Handoff Checklist - Day Shift (Turno Largo) =====
  handoffSharedChecklist?: DailyRecordHandoffSharedChecklist;
  handoffDayChecklist?: DailyRecordHandoffDayChecklist;

  // ===== Handoff Checklist - Night Shift (Turno Noche) =====
  handoffNightChecklist?: DailyRecordHandoffNightChecklist;

  // ===== Handoff Novedades (Free text section) =====
  handoffNovedadesDayShift?: string;
  handoffNovedadesNightShift?: string;

  // ===== Nurse Handoff Identification =====
  handoffNightReceives?: string[]; // Nurses who receive night shift (Next day's night or unique)

  // ===== Medical Handoff Novedades =====
  medicalHandoffNovedades?: string; // Free text novedades for medical handoff
  medicalHandoffBySpecialty?: MedicalHandoffBySpecialty;

  // ===== Medical Handoff Signature =====
  medicalHandoffDoctor?: string; // Doctor delivering the shift
  medicalHandoffSentAt?: string; // Timestamp when the share link was clicked
  medicalHandoffSentAtByScope?: MedicalSignatureTimestampByScope;
  medicalSignatureLinkTokenByScope?: Partial<Record<MedicalSignatureScope, string>>;
  medicalSignature?: MedicalSignature;
  medicalSignatureByScope?: MedicalSignatureByScope;

  // ===== CUDYR Lock (Prevents new patients from being added to CUDYR after cutoff) =====
  /** Whether CUDYR editing is locked for this day */
  cudyrLocked?: boolean;
  /** ISO timestamp when CUDYR was locked */
  cudyrLockedAt?: string;
  /** User ID who locked the CUDYR */
  cudyrLockedBy?: string;
  /** ISO timestamp when the last CUDYR score or closure was saved */
  cudyrUpdatedAt?: string;
  /** Human-readable identity responsible for the most recent confirmed CUDYR save */
  cudyrUpdatedBy?: string;
  /** User ID responsible for the most recent confirmed CUDYR save */
  cudyrUpdatedById?: string;
  /** Nursing-night date that owns the completed CUDYR */
  cudyrShiftDate?: string;
  /** ISO timestamp when every eligible CUDYR row was completed */
  cudyrCompletedAt?: string;
  /** Human-readable identity responsible for completing the CUDYR */
  cudyrCompletedBy?: string;
}

export type ShiftType = 'day' | 'night';

export interface DailyRecordHandoffSharedChecklist {
  crashCartReviewDate?: string;
  crashCartCode?: string;
}

export interface DailyRecordHandoffDayChecklist {
  [key: string]: boolean | undefined;
  escalaBraden?: boolean;
  escalaRiesgoCaidas?: boolean;
  escalaRiesgoLPP?: boolean;
}

export interface DailyRecordHandoffNightChecklist {
  [key: string]: boolean | string | undefined;
  estadistica?: boolean;
  categorizacionCudyr?: boolean;
  encuestaUTI?: boolean;
  encuestaMedias?: boolean;
  conteoMedicamento?: boolean;
  conteoNoControlados?: boolean;
  conteoNoControladosProximaFecha?: string;
}
