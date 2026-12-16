import type { PatientData } from './patient';

/** Clinical fields whose persisted value is authoritative in the Rayen enrichment pipeline. */
export const RAYEN_OWNED_CLINICAL_FIELDS = [
  'devices',
  'deviceDetails',
  'deviceInstanceHistory',
  'evaluationScores',
  'vitalSigns',
  'vitalSignsHistory',
  'clinicalSyncCheckpoint',
  'clinicalCarryover',
  'clinicalAlerts',
  'fluidBalance',
] as const satisfies readonly (keyof PatientData)[];

export type RayenOwnedClinicalField = (typeof RAYEN_OWNED_CLINICAL_FIELDS)[number];

const ownedFields = new Set<string>(RAYEN_OWNED_CLINICAL_FIELDS);
export const isRayenOwnedClinicalField = (field: string): field is RayenOwnedClinicalField =>
  ownedFields.has(field);
