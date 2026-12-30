export type ClinicalDerivedLayoutState =
  | { status: 'unmarked' }
  | { status: 'unsupported' }
  | { status: 'marked'; layout: { version: number; generation: string } };

// dailyRecordErasureGuard
export function findPatientErasures(
  remote: Record<string, unknown>,
  local: Record<string, unknown>
): Array<{ bedId: string; remotePatientName: string }>;
export function movementAccountsForBed(
  movements: Record<string, unknown>[],
  bedId: string,
  patientName: string
): boolean;
export function findPersistedEpisodeDowngrades(
  remote: Record<string, unknown>,
  local: Record<string, unknown>
): Array<{
  bedId: string;
  remotePatientName: string;
  remoteEpisodeId: string;
  localEpisodeId: string;
}>;

// dailyRecordClinicalAuthorityCore
export function collectClinicalEpisodeCoverage(record: any): {
  activePatients: number;
  canonicalEpisodeIds: number;
  fallbackEpisodeKeys: number;
  degenerateFallbackEpisodeKeys: number;
};
export function evaluateDailyRecordClinicalAuthority(record: any): {
  status: string;
  violations: Array<{
    type: string;
    path: string;
    bedId?: string;
    episodeKey: string;
    message: string;
  }>;
};

// dailyRecordAuthorityContract
export const CLINICAL_AUTHORITY_BED_FIELDS: readonly string[];
export const SERVER_ONLY_CLINICAL_PATCH_FIELDS: readonly string[];
export const RAYEN_MANUALLY_MANAGED_DEVICE_FIELDS: readonly string[];
export const RAYEN_BATCH_ONLY_CLINICAL_FIELDS: readonly string[];
export const RAYEN_CLINICAL_FIELDS: readonly string[];
export function isClinicalAuthorityBedScalarPath(path: string): boolean;
export function isBedTypeOverridePath(path: string): boolean;
export function isClinicalAuthorityCallablePatchPath(path: string): boolean;
export function splitPatchPath(path: string): string[];

// clinicalDerivedContract
export const CLINICAL_DERIVED_COLLECTION: string;
export const CLINICAL_DERIVED_MOVED_FIELDS: readonly string[];
export const CLINICAL_DERIVED_TARGETS: readonly ('bed' | 'clinicalCrib')[];
export const CLINICAL_DERIVED_LAYOUT_FIELD: string;
export const CLINICAL_DERIVED_LAYOUT_VERSION: number;
export const CLINICAL_DERIVED_DOC_SCHEMA_VERSION: number;
export const CLIENT_RUNTIME_CONTRACT_VERSION_FIELD: string;
export const CLINICAL_DERIVED_MIN_CLIENT_RUNTIME_CONTRACT_VERSION: number;
export function isClinicalDerivedDocId(value: unknown): value is string;
export function buildClinicalDerivedLayout(generation: string): {
  version: number;
  generation: string;
};
export function readClinicalDerivedLayout(record: unknown): ClinicalDerivedLayoutState;
export function meetsClinicalDerivedClientVersion(value: unknown): boolean;
export function collectClinicalDerivedEpisodes(record: unknown): {
  episodes: any[];
  duplicateEpisodeIds: string[];
};
export function overlayClinicalDerived(
  record: Record<string, unknown>,
  docs: Record<string, unknown>[]
): {
  record: Record<string, unknown>;
  matchedEpisodeIds: string[];
  skippedDuplicateEpisodeIds: string[];
};
export function findStaleClinicalDerivedEpisodeIds(
  record: Record<string, unknown>,
  docs: Record<string, unknown>[]
): string[];

// clinicalCarryoverSeed
export function seedClinicalCarryover(
  source: unknown,
  destination: unknown,
  sourceDate: string,
  date: string
): unknown;

// movementTombstonePolicy
export function getActiveMovements<T extends { deletedAt?: unknown }>(movements?: T[]): T[];
export function isClinicalCribDischarge(discharge: unknown): boolean;
export function getStatisticalDischarges<T extends { deletedAt?: unknown }>(discharges?: T[]): T[];

// movementExportDatePolicy
export const MOVEMENT_DATE_CORRECTION_WINDOW_DAYS: number;
export function shiftIsoCalendarDate(isoDate: string, deltaDays: number): string;

// minsal
export function calculateMinsalStats(...args: any[]): any;
export function createEpisodeAdmissionTracker(...args: any[]): any;
export function normalizeMovementReportingSnapshot(...args: any[]): any;
export function normalizeSpecialty(value: unknown): string;

// gmailRestTransport
export function buildRawGmailMimeMessage(...args: any[]): string;
export function resolveGmailRestCredentials(...args: any[]): any;
export function sanitizeGmailHeaderValue(value: string): string;
export function sendGmailRestMessage(...args: any[]): Promise<any>;

// prescriptions
export const PRESCRIPTION_TYPES: readonly string[];
export const PRESCRIPTION_ASSIGNMENT_SCOPES: readonly string[];
export const PRESCRIPTION_RETENTION_DAYS: number;

export function mergeRayenSyncHistory(current: unknown[], incoming: unknown[]): unknown[];
