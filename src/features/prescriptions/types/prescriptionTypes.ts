/**
 * Prescription Types
 *
 * Canonical types for the prescription-photo backup module — a monthly
 * admin-reviewed registry of prescriptions emitted by the Hospitalizados service.
 * The original prescription stays at pharmacy; this is operational backup
 * for disputing missing/wrong dispenses, not a legal medical record.
 */

import {
  PRESCRIPTION_ASSIGNMENT_SCOPES,
  PRESCRIPTION_RETENTION_DAYS,
  PRESCRIPTION_TYPES,
  type PrescriptionAssignmentScope,
  type PrescriptionType,
} from '@/domain/prescriptions/prescriptionConstants';

export {
  PRESCRIPTION_ASSIGNMENT_SCOPES,
  PRESCRIPTION_RETENTION_DAYS,
  PRESCRIPTION_TYPES,
  type PrescriptionAssignmentScope,
  type PrescriptionType,
};

export const PRESCRIPTION_TYPE_LABELS: Record<PrescriptionType, string> = {
  comun: 'Receta común',
  psicotropicos: 'Receta blanca de benzodiazepinas',
  benzodiazepinas: 'Receta verde de estupefacientes',
};

export const PRESCRIPTION_ASSIGNMENT_SCOPE_LABELS: Record<PrescriptionAssignmentScope, string> = {
  patient: 'Cama / paciente',
  unassigned: 'Sin paciente asignado',
  hospitalized_stock: 'Stock de Hospitalizados',
};

export interface PrescriptionUploaderRef {
  /** Firebase auth uid when the upload comes from a logged-in clinician. */
  uid?: string;
  /** Email of the logged-in clinician, when available. */
  email?: string;
  /**
   * Marker emitted by the QR + PIN flow (no auth uid). The Cloud Function
   * stamps this when access was validated by PIN instead of by Firebase auth.
   */
  source: 'authenticated' | 'qr_pin';
  /** Free-form display name to show in the visor (e.g., "Enfermería turno noche"). */
  displayName?: string;
}

export interface PrescriptionImageMeta {
  /** Storage path of the full-resolution compressed JPEG. */
  storagePath: string;
  /** Storage path of the thumbnail JPEG (used in the listing). */
  thumbnailStoragePath: string;
  /** Original-file size in bytes after compression (for audit). */
  byteSize: number;
  /** Pixel dimensions of the compressed full image. */
  width: number;
  height: number;
  /** Content type — currently always `image/jpeg` after compression. */
  contentType: 'image/jpeg';
  /** Resolved read URL returned by trusted callable flows such as QR/PIN upload viewer. */
  fullDownloadUrl?: string;
  /** Resolved thumbnail URL returned by trusted callable flows such as QR/PIN upload viewer. */
  thumbnailDownloadUrl?: string;
}

/**
 * Represents one prescription photo upload. The record lives at
 * `hospitals/{hospitalId}/prescriptions/{id}` in Firestore; the image
 * binary lives at the path captured in `image.storagePath`.
 */
export interface PrescriptionRecord {
  id: string;
  hospitalId: string;
  prescriptionType: PrescriptionType;
  /**
   * Patient-assignment category. Older records may not have this field; readers
   * infer `patient` when a bed/patient exists and `unassigned` otherwise.
   */
  assignmentScope?: PrescriptionAssignmentScope;
  /**
   * Bed identifier (e.g., 'H5C1') the prescription was tied to at upload
   * time. Optional because the QR flow allows "sin paciente asignado".
   */
  bedId?: string;
  /** Snapshotted patient name to keep the visor readable when censuses change. */
  patientName?: string;
  /** Optional patient RUT, copied at upload time when bedId resolves to one. */
  patientRut?: string;
  /** Free-form note left by the uploader (optional). */
  notes?: string;
  image: PrescriptionImageMeta;
  uploader: PrescriptionUploaderRef;
  /** ISO timestamp when the upload was persisted. */
  createdAt: string;
  /** Legacy ISO timestamp for the suggested monthly backup/delete review date. */
  expiresAt: string;
  /** ISO timestamp when patient assignment was last changed via the visor. */
  patientReassignedAt?: string;
  /** Last actor that re-assigned (or cleared) the patient association. */
  patientReassignedBy?: string;
  /** ISO timestamp when the prescription type was last edited via the visor. */
  typeUpdatedAt?: string;
  /** Last actor that changed the prescription type. */
  typeUpdatedBy?: string;
}

/**
 * Projection returned by `listPrescriptionUploadReadonlyRecords`.
 * For anonymous QR + PIN callers, the backend minimizes `patientName` to initials,
 * omits `prescriptionType`, and strips RUT, uploader email/uid, free-text notes,
 * Storage paths and signed image download URLs.
 */
export type ReadonlyPrescriptionRecord = Omit<PrescriptionRecord, 'image' | 'prescriptionType'> & {
  prescriptionType?: PrescriptionType;
  image: Omit<PrescriptionImageMeta, 'storagePath' | 'thumbnailStoragePath'> & {
    storagePath?: string;
    thumbnailStoragePath?: string;
  };
};

export const resolvePrescriptionAssignmentScope = (
  record: Pick<PrescriptionRecord, 'assignmentScope' | 'bedId' | 'patientName' | 'patientRut'>
): PrescriptionAssignmentScope => {
  if (record.assignmentScope) return record.assignmentScope;
  const hasPatientAssignment = Boolean(
    record.bedId?.trim() || record.patientName?.trim() || record.patientRut?.trim()
  );
  return hasPatientAssignment ? 'patient' : 'unassigned';
};
