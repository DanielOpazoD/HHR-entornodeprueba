import type { PatientData } from '@/types/domain/patient';

export const SYNC_OWNERSHIP_POLICY_VERSION = '2026-05-daily-record-v2';

export type DailyRecordSyncOwnership =
  | 'remoteCanonical'
  | 'localNarrative'
  | 'adminRemote'
  | 'movementInvariant'
  | 'mergeById'
  | 'derivedProjection'
  | 'default';

// On a remote day that carries the clinicalDerived marker, `vitalSignsHistory` and
// `clinicalSyncCheckpoint` come only from the remote, whatever this table says
// (conflictResolutionMatrix → adoptStoredClinicalDerivedState).
const PATIENT_FIELD_OWNERSHIP = {
  firstName: 'remoteCanonical',
  lastName: 'remoteCanonical',
  secondLastName: 'remoteCanonical',
  namePartsSource: 'remoteCanonical',
  identityStatus: 'remoteCanonical',
  patientName: 'remoteCanonical',
  rut: 'remoteCanonical',
  documentType: 'remoteCanonical',
  documentManualOverride: 'remoteCanonical',
  age: 'remoteCanonical',
  birthDate: 'remoteCanonical',
  biologicalSex: 'remoteCanonical',
  insurance: 'remoteCanonical',
  isRapanui: 'remoteCanonical',
  cudyr: 'remoteCanonical',
  evaluationScores: 'remoteCanonical',
  vitalSigns: 'remoteCanonical',
  vitalSignsHistory: 'remoteCanonical',
  pathology: 'remoteCanonical',
  diagnosisManualOverride: 'remoteCanonical',
  diagnosisManualOverrideBase: 'remoteCanonical',
  snomedCode: 'remoteCanonical',
  cie10Code: 'remoteCanonical',
  cie10Description: 'remoteCanonical',
  diagnosisComments: 'remoteCanonical',
  treatingPhysicianId: 'remoteCanonical',
  treatingPhysicianName: 'remoteCanonical',
  dismissedTreatingPhysician: 'remoteCanonical',
  specialty: 'remoteCanonical',
  specialtyAssignment: 'remoteCanonical',
  secondarySpecialty: 'remoteCanonical',
  status: 'remoteCanonical',
  ginecobstetriciaType: 'remoteCanonical',
  deliveryRoute: 'remoteCanonical',
  deliveryDate: 'remoteCanonical',
  deliveryCesareanLabor: 'remoteCanonical',
  isUPC: 'remoteCanonical',
  isIsolated: 'remoteCanonical',
  isolationType: 'remoteCanonical',
  dischargeVerification: 'remoteCanonical',
  isolationMicroorganism: 'remoteCanonical',
  upcChecklist: 'remoteCanonical',
  surgicalComplication: 'remoteCanonical',
  firstSeenDate: 'remoteCanonical',
  transferPaperwork: 'remoteCanonical',
  clinicalEpisodeId: 'remoteCanonical',

  bedId: 'adminRemote',
  bedName: 'adminRemote',
  isBlocked: 'adminRemote',
  blockedReason: 'adminRemote',
  bedMode: 'adminRemote',
  neonatalMaternalRut: 'adminRemote',
  neonatalPlacementDecision: 'adminRemote',
  hasCompanionCrib: 'adminRemote',
  location: 'adminRemote',
  admissionDate: 'adminRemote',
  admissionTime: 'adminRemote',
  admissionOrigin: 'adminRemote',
  admissionOriginDetails: 'adminRemote',
  origin: 'adminRemote',
  hasWristband: 'adminRemote',

  handoffNote: 'localNarrative',
  handoffNoteDayShift: 'localNarrative',
  handoffNoteNightShift: 'localNarrative',
  medicalHandoffNote: 'localNarrative',
  medicalHandoffAudit: 'localNarrative',
  eloisaManualImportAudit: 'localNarrative',
  clinicalCrib: 'movementInvariant',

  devices: 'mergeById',
  deviceDetails: 'mergeById',
  clinicalEvents: 'mergeById',
  deviceInstanceHistory: 'mergeById',
  medicalHandoffEntries: 'mergeById',
  clinicalSyncCheckpoint: 'mergeById',
  clinicalCarryover: 'remoteCanonical',
  identityReview: 'remoteCanonical',
  bedReview: 'remoteCanonical',
  dischargeReview: 'remoteCanonical',
  deviceReview: 'remoteCanonical',
  clinicalAlerts: 'remoteCanonical',
  fluidBalance: 'remoteCanonical',
} as const satisfies Record<keyof PatientData, DailyRecordSyncOwnership>;

export const PATIENT_SYNC_OWNERSHIP_FIELDS = Object.keys(PATIENT_FIELD_OWNERSHIP) as Array<
  keyof PatientData
>;

const ROOT_OWNERSHIP = {
  discharges: 'mergeById',
  transfers: 'mergeById',
  cma: 'mergeById',
  activeExtraBeds: 'derivedProjection',
} as const satisfies Record<string, DailyRecordSyncOwnership>;

export const resolvePatientFieldSyncOwnership = (field: string): DailyRecordSyncOwnership =>
  PATIENT_FIELD_OWNERSHIP[field as keyof typeof PATIENT_FIELD_OWNERSHIP] ?? 'default';

export const resolveBedFieldFromPath = (path: string): string | undefined => {
  const segments = path.split('.');
  if (segments[0] !== 'beds') {
    return undefined;
  }
  if (segments[2] === 'clinicalCrib' && segments[3]) {
    return segments[3];
  }
  return segments[2];
};

export const resolveDailyRecordSyncOwnership = (path: string): DailyRecordSyncOwnership => {
  const bedField = resolveBedFieldFromPath(path);
  if (bedField) {
    return resolvePatientFieldSyncOwnership(bedField);
  }
  const [root] = path.split('.');
  return ROOT_OWNERSHIP[root as keyof typeof ROOT_OWNERSHIP] ?? 'default';
};

export const hasPatientFieldSyncOwnership = (
  field: string,
  ownership: DailyRecordSyncOwnership
): boolean => resolvePatientFieldSyncOwnership(field) === ownership;
