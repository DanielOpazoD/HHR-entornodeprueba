/**
 * Canonical prescription backup constants shared between the browser client (`src/`)
 * and Cloud Functions (`functions/lib/generated/sharedDailyRecordContracts.cjs`).
 */

export type PrescriptionType = 'comun' | 'psicotropicos' | 'benzodiazepinas';

export const PRESCRIPTION_TYPES: readonly PrescriptionType[] = [
  'comun',
  'psicotropicos',
  'benzodiazepinas',
] as const;

export type PrescriptionAssignmentScope = 'patient' | 'unassigned' | 'hospitalized_stock';

export const PRESCRIPTION_ASSIGNMENT_SCOPES: readonly PrescriptionAssignmentScope[] = [
  'patient',
  'unassigned',
  'hospitalized_stock',
] as const;

/**
 * Default number of days before a prescription photo should be included in
 * the admin's monthly backup/delete review. This is not an automatic TTL.
 */
export const PRESCRIPTION_RETENTION_DAYS = 30;
