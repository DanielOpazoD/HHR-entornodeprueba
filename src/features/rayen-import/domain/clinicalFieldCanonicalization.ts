import type { PatientData } from '@/types/domain/patient';

import type { PatientVitalSigns } from '@/types/domain/vitalSigns';

import { canonicalizeClinicalValue, clinicalValuesEqual } from './clinicalIncrementalSync';

export type CanonicalClinicalField =
  | 'devices'
  | 'deviceDetails'
  | 'deviceInstanceHistory'
  | 'evaluationScores'
  | 'vitalSigns'
  | 'vitalSignsHistory'
  | 'clinicalSyncCheckpoint'
  | 'clinicalCarryover'
  | 'clinicalAlerts'
  | 'fluidBalance';

// Compare exact keys, keeping duplicates. Locale collation can tie distinct strings
// and leave the result dependent on the order in which the source returned them.
const sortedKeys = (items: unknown[]): string[] => items.map(canonicalizeClinicalValue).sort();

const normalizeItems = (value: unknown): unknown => {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) return value;
  const object = value as Record<string, unknown>;
  return {
    ...object,
    ...(Array.isArray(object.items) ? { items: sortedKeys(object.items.map(normalizeItems)) } : {}),
  };
};

const normalizeEvaluationScores = (value: unknown): unknown => {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) return value;
  const scores = value as Record<string, unknown>;
  const cudyr = normalizeItems(scores.cudyr);
  return {
    ...scores,
    ...(scores.braden ? { braden: normalizeItems(scores.braden) } : {}),
    ...(scores.downton ? { downton: normalizeItems(scores.downton) } : {}),
    ...(scores.cudyr ? { cudyr } : {}),
    ...(Array.isArray(scores.history)
      ? { history: sortedKeys(scores.history.map(normalizeItems)) }
      : {}),
  };
};

// Legacy hydration removes null leaves. Only the nullable measurement fields are equivalent
// when absent: preserve timestamps, source identity, attribution, zeroes and empty strings.
const NULLABLE_VITAL_FIELDS = [
  'systolic',
  'diastolic',
  'meanArterialPressure',
  'heartRate',
  'spo2',
  'temperature',
  'respiratoryRate',
  'painEva',
  'hgt',
  'insulinUnits',
  'insulinQuadrant',
  'observations',
] as const satisfies ReadonlyArray<keyof PatientVitalSigns>;

const normalizeVitalForComparison = (value: unknown): unknown => {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) return value;
  const vital = value as Record<string, unknown>;
  return {
    ...vital,
    ...Object.fromEntries(NULLABLE_VITAL_FIELDS.map(key => [key, vital[key] ?? null])),
  };
};

const normalizeClinicalFieldValue = (
  field: CanonicalClinicalField,
  value: PatientData[CanonicalClinicalField]
): unknown => {
  if (field === 'devices') {
    return [...new Set(Array.isArray(value) ? value.map(String) : [])].sort();
  }
  if (field === 'deviceDetails') return value ?? {};
  if (field === 'vitalSigns') return normalizeVitalForComparison(value);
  if (field === 'vitalSignsHistory') {
    return sortedKeys((Array.isArray(value) ? value : []).map(normalizeVitalForComparison));
  }
  if (field === 'deviceInstanceHistory' || field === 'clinicalAlerts') {
    return sortedKeys(Array.isArray(value) ? value : []);
  }
  if (field === 'evaluationScores') return normalizeEvaluationScores(value);
  return value;
};

/** Compares clinical meaning while ignoring persistence or source collection ordering. */
export const clinicalFieldValuesEqual = (
  field: CanonicalClinicalField,
  left: PatientData[CanonicalClinicalField],
  right: PatientData[CanonicalClinicalField]
): boolean =>
  left === right ||
  clinicalValuesEqual(
    normalizeClinicalFieldValue(field, left),
    normalizeClinicalFieldValue(field, right)
  );
