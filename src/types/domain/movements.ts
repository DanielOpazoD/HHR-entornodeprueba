import type { AdmissionOrigin, PatientData } from './patient';

export type DischargeType = 'Domicilio (Habitual)' | 'Voluntaria' | 'Fuga' | 'Otra';

export interface IeehData {
  diagnosticoPrincipal?: string;
  cie10Code?: string;
  condicionEgreso?: string;
  intervencionQuirurgica?: string;
  intervencionQuirurgDescrip?: string;
  procedimiento?: string;
  procedimientoDescrip?: string;
  tratanteApellido1?: string;
  tratanteApellido2?: string;
  tratanteNombre?: string;
  tratanteRut?: string;
}

export interface MovementTombstoneFields {
  deletedAt?: string;
  deletedBy?: string;
  deletedReason?: string;
}

export interface MovementEpisodeFields {
  /** Stable episode identifier. Optional while legacy movement rows are backfilled. */
  clinicalEpisodeId?: string;
  /** Optional operational provenance. Missing on legacy movements by design. */
  movementProvenance?: MovementProvenance;
}

export type MovementClassification = 'discharge' | 'transfer' | 'cma';

interface MovementProvenanceBase {
  /** Stable across every reclassification of the same egreso. */
  lineageId: string;
  classifiedAt: string;
  classifiedBy?: string;
}

export interface ManualMovementProvenance extends MovementProvenanceBase {
  /** The movement was classified deliberately inside HHR. */
  source: 'manual';
  syncRunId?: never;
  previousMovementId?: never;
  previousClassification?: never;
}

export interface BedManagementMovementProvenance extends MovementProvenanceBase {
  /** The authoritative classification came from Gestión de Camas through Eloísa. */
  source: 'gestion_camas';
  /** Eloísa run that supplied the authoritative Gestión de Camas report. */
  syncRunId: string;
  previousMovementId?: never;
  previousClassification?: never;
}

export interface ReclassifiedMovementProvenance extends MovementProvenanceBase {
  /** The classification was corrected from another persisted movement. */
  source: 'reclassified';
  /** Preserved when the original classification came from Gestión de Camas. */
  syncRunId?: string;
  /** Immediate predecessor; its tombstone keeps the rest of the chain. */
  previousMovementId: string;
  previousClassification: MovementClassification;
}

export type MovementProvenance =
  ManualMovementProvenance | BedManagementMovementProvenance | ReclassifiedMovementProvenance;

export interface DischargeData extends MovementTombstoneFields, MovementEpisodeFields {
  id: string;
  movementDate?: string; // Actual calendar date (YYYY-MM-DD), distinct from the owning census day
  /** `official`: Gestión de Camas' own Rapa Nui day; `manual`: edited in HHR. Reads never overwrite either. */
  movementDateSource?: 'official' | 'manual';
  admissionDate?: string; // Explicit episode admission date for reporting
  bedName: string;
  bedId: string; // Needed for undo
  bedType: string;
  patientName: string;
  rut: string;
  diagnosis: string;
  specialty?: string;
  time: string;
  status: 'Vivo' | 'Fallecido';
  dischargeType?: DischargeType; // Sub-classification for 'Vivo'
  dischargeTypeOther?: string; // Description if 'Otra'
  age?: string;
  insurance?: string;
  origin?: string;
  isRapanui?: boolean;
  originalData?: PatientData; // Snapshot for Undo
  isNested?: boolean; // Identifies if it was a clinical crib
  ieehData?: IeehData; // Persisted IEEH PDF generation data
}

export interface TransferPaperworkReview {
  revision: string;
  reviewedAt: string;
}

export interface TransferPaperworkSendReceipt extends TransferPaperworkReview {
  sentAt: string;
}

export interface TransferPaperworkDocumentRecord {
  review?: TransferPaperworkReview;
  sent?: TransferPaperworkSendReceipt;
  sentHistory?: TransferPaperworkSendReceipt[];
}

export interface TransferPaperworkDraft {
  version: 1;
  updatedAt: string;
  templateVersions: Record<string, string>;
  values: Record<string, string>;
  documents?: Record<string, TransferPaperworkDocumentRecord>;
}

export interface TransferData extends MovementTombstoneFields, MovementEpisodeFields {
  id: string;
  movementDate?: string; // Actual calendar date (YYYY-MM-DD), distinct from the owning census day
  /** `official`: Gestión de Camas' own Rapa Nui day; `manual`: edited in HHR. Reads never overwrite either. */
  movementDateSource?: 'official' | 'manual';
  admissionDate?: string; // Explicit episode admission date for reporting
  bedName: string;
  bedId: string; // Needed for undo
  bedType: string;
  patientName: string;
  rut: string;
  diagnosis: string;
  specialty?: string;
  time: string;
  evacuationMethod: string;
  evacuationMethodOther?: string;
  receivingCenter: string;
  receivingCenterOther?: string;
  transferEscort?: string;
  /** Reviewed form inputs, kept with this movement and keyed by destination catalog ID. */
  paperwork?: Record<string, TransferPaperworkDraft>;
  age?: string;
  insurance?: string;
  origin?: string;
  isRapanui?: boolean;
  originalData?: PatientData; // Snapshot for Undo
  isNested?: boolean; // Identifies if it was a clinical crib
}

export interface CMAData extends MovementTombstoneFields, MovementEpisodeFields {
  id: string;
  movementDate?: string; // Actual calendar date (YYYY-MM-DD), distinct from the owning census day
  movementDateSource?: 'official' | 'manual';
  bedName: string; // Generic location or identifier
  patientName: string;
  rut: string;
  age: string;
  birthDate?: string;
  biologicalSex?: 'Masculino' | 'Femenino' | 'Indeterminado';
  insurance?: 'Fonasa' | 'Isapre' | 'Particular';
  admissionOrigin?: AdmissionOrigin;
  admissionOriginDetails?: string;
  origin?: 'Residente' | 'Turista Nacional' | 'Turista Extranjero';
  isRapanui?: boolean;
  diagnosis: string;
  cie10Code?: string;
  cie10Description?: string;
  specialty: string;
  interventionType: 'Cirugía Mayor Ambulatoria' | 'Procedimiento Médico Ambulatorio'; // New field
  dischargeTime?: string; // Time when patient was discharged (HH:MM format)
  enteredBy?: string; // Optional: user who added the record
  timestamp?: string; // Optional: creation time
  originalBedId?: string; // For undo: original bed ID
  originalData?: PatientData; // For undo: snapshot of original patient data
}

export const resolveCmaHistoricalAdmissionDate = (
  movement: Pick<CMAData, 'originalData'>
): string => movement.originalData?.admissionDate || '';

interface MovementHistoricalEpisodeSnapshot {
  admissionDate?: string;
  originalData?: Pick<
    PatientData,
    'admissionDate' | 'firstSeenDate' | 'admissionTime' | 'documentType'
  >;
}

export const resolveMovementHistoricalAdmissionDate = (
  movement: MovementHistoricalEpisodeSnapshot
): string | undefined =>
  movement.admissionDate ||
  movement.originalData?.firstSeenDate ||
  movement.originalData?.admissionDate;

export const resolveMovementHistoricalAdmissionTime = (
  movement: MovementHistoricalEpisodeSnapshot
): string | undefined => movement.originalData?.admissionTime;

export const resolveMovementDocumentType = (
  movement: MovementHistoricalEpisodeSnapshot
): PatientData['documentType'] | undefined => movement.originalData?.documentType;
