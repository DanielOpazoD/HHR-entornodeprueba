/**
 * Closed documentary schema for Eloísa–HHR sync incidents.
 * Stored append-only in `hospitals/{hospitalId}/syncIncidents/{incidentId}`.
 *
 * Never place patient identifiers (names, RUTs, diagnoses) inside `incidentId` or technical telemetry.
 */

export const SYNC_INCIDENT_CODES = [
  'principal-bed-collision',
  'occupied-local-bed',
  'unconfirmed-principal-bed',
  'crib-conflict-blocks-discharge',
  'neonatal-association-review',
  'identity-mismatch',
  'historical-discharge-unconfirmed',
  'historical-reconstruction',
  'previous-census-continuity',
  'report-row-unverified',
  'sync-skipped-operation',
  'sync-apply-failed',
  'sync-conflict-resolved',
] as const;

export type SyncIncidentCode = (typeof SYNC_INCIDENT_CODES)[number];

export const SYNC_INCIDENT_OUTCOMES = ['blocked', 'partial', 'resolved'] as const;
export type SyncIncidentOutcome = (typeof SYNC_INCIDENT_OUTCOMES)[number];

export const SYNC_INCIDENT_PATIENT_ROLES = ['current', 'incoming', 'crib'] as const;
export type SyncIncidentPatientRole = (typeof SYNC_INCIDENT_PATIENT_ROLES)[number];

export interface SyncIncidentPatient {
  role: SyncIncidentPatientRole;
  clinicalEpisodeId: string | null;
  patientName: string | null;
  rut: string | null;
  diagnosis: string | null;
  admissionDate: string | null;
}

/** Documentary payload persisted to Firestore (server stamps `occurredAt` and verifies `actorUid`). */
export interface SyncIncidentDraft {
  /** Deterministic opaque document id (`si_<16 hex>`), stable across retries and free of PHI. */
  incidentId: string;
  runId: string;
  censusDate: string;
  code: SyncIncidentCode;
  outcome: SyncIncidentOutcome;
  bedId: string | null;
  bedType: string | null;
  /** Capped at 2 participants per document; larger cases share the same `runId`. */
  patients: SyncIncidentPatient[];
  resolvesId: string | null;
}

export interface SyncIncidentRecord extends Omit<SyncIncidentDraft, 'incidentId'> {
  id: string;
  actorUid: string;
  /** Server timestamp rendered as ISO instant, or null while pending local write. */
  occurredAt: string | null;
}

export const SYNC_INCIDENT_CODE_LABELS: Record<SyncIncidentCode, string> = {
  'principal-bed-collision': 'Colisión de cama (dos episodios)',
  'occupied-local-bed': 'Cama ocupada en censo local',
  'unconfirmed-principal-bed': 'Cama principal sin confirmar',
  'crib-conflict-blocks-discharge': 'Cuna activa bloquea egreso',
  'neonatal-association-review': 'Revisión de asociación neonatal',
  'identity-mismatch': 'Identidad clínica incompatible',
  'historical-discharge-unconfirmed': 'Egreso histórico sin confirmar',
  'historical-reconstruction': 'Reconstrucción histórica incierta',
  'previous-census-continuity': 'Continuidad con día previo',
  'report-row-unverified': 'Fila de informe sin vincular',
  'sync-skipped-operation': 'Operación omitida al guardar',
  'sync-apply-failed': 'Guardado de sincronización detenido',
  'sync-conflict-resolved': 'Incidente resuelto',
};

export const SYNC_INCIDENT_OUTCOME_LABELS: Record<SyncIncidentOutcome, string> = {
  blocked: 'Bloqueado',
  partial: 'Parcial',
  resolved: 'Resuelto',
};

export const SYNC_INCIDENT_ROLE_LABELS: Record<SyncIncidentPatientRole, string> = {
  current: 'Actual',
  incoming: 'Entrante',
  crib: 'Cuna RN',
};
