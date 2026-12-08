import { DailyRecord } from '@/types/domain/dailyRecord';

export type SchemaCompatibilityDisposition =
  'current' | 'migrate' | 'forward_incompatible' | 'legacy_bridge';

export interface SchemaCompatibilityAssessment {
  sourceVersion: number;
  targetVersion: number;
  disposition: SchemaCompatibilityDisposition;
  requiresMigration: boolean;
  aheadOfRuntime: boolean;
  legacyBridgeCandidate: boolean;
}

export interface SchemaMigrationPlan {
  sourceVersion: number;
  targetVersion: number;
  appliedSteps: string[];
  skipped: boolean;
  disposition: SchemaCompatibilityDisposition;
}

export type LegacyMigrationRule =
  | 'schema_defaults_applied'
  | 'legacy_nulls_normalized'
  | 'salvage_patient_fallback_applied'
  | 'record_invariants_normalized'
  | 'legacy_nurses_promoted_to_day_shift'
  | 'legacy_single_nurse_promoted'
  | 'legacy_tens_promoted_to_day_shift'
  | 'schema_version_floor_enforced';

export type MigrationCompatibilityIntensity =
  'none' | 'normalized_only' | 'legacy_staff_promoted' | 'legacy_schema_bridge';

export interface DailyRecordMigrationResult {
  record: DailyRecord;
  appliedRules: LegacyMigrationRule[];
  recoveredIssues: string[];
  compatibilityIntensity: MigrationCompatibilityIntensity;
  schemaPlan: SchemaMigrationPlan;
  compatibilityDisposition: SchemaCompatibilityDisposition;
}
