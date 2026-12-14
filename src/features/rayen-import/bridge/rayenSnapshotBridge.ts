import { isEgresoReportRows } from '../contracts/egresoReport';
import {
  matchesCensusCapture,
  type RayenCensusSnapshot,
  type RayenEncounter,
  type RayenSyncBundle,
} from '../contracts/rayenSnapshot';
import { encounterWallClockInRapaNui } from '../mapping/encounterWallClock';
import { parseStrictIsoInstant } from '../mapping/localTimestamp';

export const RAYEN_IMPORT_MESSAGE_TYPE = 'HHR_RAYEN_CENSUS_SNAPSHOT';
export const RAYEN_IMPORT_ERROR_MESSAGE_TYPE = 'HHR_RAYEN_IMPORT_ERROR';
export const RAYEN_SYNC_BUNDLE_REQUEST_MESSAGE_TYPE = 'HHR_RAYEN_REQUEST_SYNC_BUNDLE';
const MAX_SOURCE_SKEW_MS = 2 * 60 * 1000;

interface RayenImportMessage {
  type: typeof RAYEN_IMPORT_MESSAGE_TYPE;
  requestId: string;
  snapshot: RayenCensusSnapshot;
  bundle: RayenSyncBundle;
}

const isEncounter = (value: unknown): value is RayenEncounter => {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    ['encounterId', 'run', 'firstGivenName', 'firstFamilyName'].every(
      field => typeof candidate[field] === 'string'
    ) &&
    [
      'nextGivenNames',
      'secondFamilyName',
      'birthDate',
      'administrativeSex',
      'gender',
      'service',
      'room',
      'bed',
      'clinicalCribParentBedId',
      'admissionDatetime',
      'diagnosis',
      'diagnosisCode',
      'diagnosisDescription',
      'dischargeDatetime',
      'isolationType',
      'isolationMicroorganism',
      'treatingPhysicianId',
      'treatingPhysicianName',
    ].every(field => candidate[field] === undefined || typeof candidate[field] === 'string') &&
    (candidate.documentType === undefined ||
      candidate.documentType === 'RUT' ||
      candidate.documentType === 'Pasaporte') &&
    ['hasMedicalDischarge', 'hasNurseDischarge', 'isDead', 'isIsolated', 'isGes'].every(
      field => candidate[field] === undefined || typeof candidate[field] === 'boolean'
    ) &&
    ['birthDate', 'admissionDatetime', 'dischargeDatetime'].every(
      field =>
        candidate[field] === undefined ||
        candidate[field] === '' ||
        (typeof candidate[field] === 'string' &&
          encounterWallClockInRapaNui(candidate[field]) !== null)
    ) &&
    // Placement proof and configured specialty are HHR-only enrichments produced after the raw
    // snapshot is validated. The extension is never authoritative for either value.
    candidate.verifiedBedPlacement === undefined &&
    candidate.treatingPhysicianSpecialty === undefined
  );
};

const isTreatingPhysician = (value: unknown): boolean => {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.practitionerId === 'string' &&
    candidate.practitionerId.length > 0 &&
    candidate.practitionerId.length <= 64 &&
    typeof candidate.displayName === 'string' &&
    candidate.displayName.length > 0 &&
    candidate.displayName.length <= 200
  );
};

const isActiveBedAssignment = (value: unknown): boolean => {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.encounterId === 'string' &&
    /^\d+$/.test(candidate.encounterId) &&
    typeof candidate.bedId === 'string' &&
    /^(?:R[1-4]|NEO[12]|H[1-6]C[12])$/.test(candidate.bedId)
  );
};

const isClinicalCoverage = (
  value: unknown,
  encounterCount: number,
  isComplete: boolean
): boolean => {
  if (typeof value !== 'object' || value === null) return false;
  const coverage = value as Record<string, unknown>;
  const fields = [
    'total',
    'completed',
    'errors',
    'headerErrors',
    'diagnosisErrors',
    'isolationErrors',
  ];
  if (
    !fields.every(field => Number.isSafeInteger(coverage[field]) && Number(coverage[field]) >= 0)
  ) {
    return false;
  }
  // All counters were checked as nonnegative safe integers above.
  const total = coverage.total;
  const completed = coverage.completed;
  const errors = coverage.errors;
  const headerErrors = coverage.headerErrors;
  const diagnosisErrors = coverage.diagnosisErrors;
  const isolationErrors = coverage.isolationErrors;
  if (
    typeof total !== 'number' ||
    typeof completed !== 'number' ||
    typeof errors !== 'number' ||
    typeof headerErrors !== 'number' ||
    typeof diagnosisErrors !== 'number' ||
    typeof isolationErrors !== 'number'
  ) {
    return false;
  }
  return (
    completed + errors === total &&
    [headerErrors, diagnosisErrors, isolationErrors].every(count => count <= errors) &&
    (!isComplete || (errors === 0 && total === encounterCount))
  );
};

export const isRayenCensusSnapshot = (value: unknown): value is RayenCensusSnapshot => {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.facilityId === 'number' &&
    Number.isSafeInteger(candidate.facilityId) &&
    candidate.facilityId > 0 &&
    typeof candidate.capturedAt === 'string' &&
    parseStrictIsoInstant(candidate.capturedAt) !== null &&
    (candidate.isComplete === undefined || typeof candidate.isComplete === 'boolean') &&
    Array.isArray(candidate.encounters) &&
    candidate.encounters.every(isEncounter) &&
    (candidate.physicians === undefined ||
      (Array.isArray(candidate.physicians) &&
        candidate.physicians.length <= 500 &&
        candidate.physicians.every(isTreatingPhysician))) &&
    (candidate.activeBedAssignments === undefined ||
      (Array.isArray(candidate.activeBedAssignments) &&
        candidate.activeBedAssignments.length <= 30 &&
        candidate.activeBedAssignments.every(isActiveBedAssignment))) &&
    (candidate.clinicalCoverage === undefined
      ? candidate.isComplete !== true
      : isClinicalCoverage(
          candidate.clinicalCoverage,
          candidate.encounters.length,
          candidate.isComplete === true
        ))
  );
};

const captureInstant = (value: unknown) =>
  typeof value === 'string' ? parseStrictIsoInstant(value)?.getTime() : undefined;

export const isRayenSyncBundle = (value: unknown): value is RayenSyncBundle => {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  const fichaCapturedAt = captureInstant(candidate.fichaMedicoCapturedAt);
  const gestionCapturedAt = captureInstant(candidate.gestionCamasCapturedAt);
  const startedAt = captureInstant(candidate.startedAt);
  const completedAt = captureInstant(candidate.completedAt);
  return (
    typeof candidate.id === 'string' &&
    candidate.id.trim().length > 0 &&
    typeof candidate.facilityId === 'number' &&
    Number.isSafeInteger(candidate.facilityId) &&
    candidate.facilityId > 0 &&
    typeof candidate.dateStart === 'string' &&
    typeof candidate.dateEnd === 'string' &&
    startedAt !== undefined &&
    completedAt !== undefined &&
    startedAt <= completedAt &&
    fichaCapturedAt !== undefined &&
    gestionCapturedAt !== undefined &&
    candidate.sourceSkewMs === Math.abs(fichaCapturedAt - gestionCapturedAt) &&
    candidate.sourceSkewMs <= MAX_SOURCE_SKEW_MS &&
    isEgresoReportRows(candidate.egresoRows)
  );
};

export const isRayenImportMessage = (
  value: unknown,
  range: Pick<RayenSyncBundle, 'dateStart' | 'dateEnd'>
): value is RayenImportMessage => {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    candidate.type === RAYEN_IMPORT_MESSAGE_TYPE &&
    typeof candidate.requestId === 'string' &&
    candidate.requestId.length > 0 &&
    isRayenCensusSnapshot(candidate.snapshot) &&
    candidate.snapshot.isComplete === true &&
    isRayenSyncBundle(candidate.bundle) &&
    matchesCensusCapture(candidate.snapshot, candidate.bundle, range)
  );
};

type SnapshotHandler = (
  snapshot: RayenCensusSnapshot,
  bundle: RayenSyncBundle,
  requestId: string
) => void;
type ImportErrorHandler = (
  error: string,
  requestId: string,
  timeoutStage?: string,
  captureRetries?: number
) => void;

const handlers = new Set<SnapshotHandler>();
const errorHandlers = new Set<ImportErrorHandler>();
let windowListenerAttached = false;
let activeSyncRequest: { requestId: string; dateStart: string; dateEnd: string } | null = null;

const detachWindowListenerIfUnused = (): void => {
  if (
    handlers.size === 0 &&
    errorHandlers.size === 0 &&
    windowListenerAttached &&
    typeof window !== 'undefined'
  ) {
    window.removeEventListener('message', onWindowMessage);
    windowListenerAttached = false;
  }
};

const attachWindowListener = (): void => {
  if (!windowListenerAttached && typeof window !== 'undefined') {
    window.addEventListener('message', onWindowMessage);
    windowListenerAttached = true;
  }
};

const onWindowMessage = (event: MessageEvent): void => {
  if (
    !activeSyncRequest ||
    event.source !== window ||
    event.origin !== window.location.origin ||
    event.data?.requestId !== activeSyncRequest.requestId
  )
    return;
  const { requestId } = activeSyncRequest;
  if (event.data.type === RAYEN_IMPORT_ERROR_MESSAGE_TYPE && typeof event.data.error === 'string') {
    activeSyncRequest = null;
    const timeoutStage =
      event.data.timeoutStage === 'ficha_main_relay' ||
      event.data.timeoutStage === 'ficha_tab_relay'
        ? event.data.timeoutStage
        : undefined;
    const captureRetries =
      event.data.captureRetries === 1 || event.data.captureRetries === 2
        ? event.data.captureRetries
        : undefined;
    errorHandlers.forEach(handler =>
      handler(event.data.error, requestId, timeoutStage, captureRetries)
    );
    return;
  }
  if (!isRayenImportMessage(event.data, activeSyncRequest)) return;
  activeSyncRequest = null;
  handlers.forEach(handler =>
    handler(event.data.snapshot, event.data.bundle, event.data.requestId)
  );
};

export const subscribeToRayenSnapshots = (handler: SnapshotHandler): (() => void) => {
  handlers.add(handler);
  attachWindowListener();
  return () => {
    handlers.delete(handler);
    detachWindowListenerIfUnused();
  };
};

export const subscribeToRayenImportErrors = (handler: ImportErrorHandler): (() => void) => {
  errorHandlers.add(handler);
  attachWindowListener();
  return () => {
    errorHandlers.delete(handler);
    detachWindowListenerIfUnused();
  };
};

export const requestRayenSyncBundle = (dateStart: string, dateEnd: string): string => {
  const requestId = `rayen-sync-${crypto.randomUUID()}`;
  activeSyncRequest = null;
  if (typeof window === 'undefined') return requestId;
  window.postMessage(
    { type: RAYEN_SYNC_BUNDLE_REQUEST_MESSAGE_TYPE, requestId, dateStart, dateEnd },
    window.location.origin
  );
  activeSyncRequest = { requestId, dateStart, dateEnd };
  return requestId;
};

export const RAYEN_SYNC_BUNDLE_CANCEL_MESSAGE_TYPE = 'HHR_RAYEN_CANCEL_SYNC_BUNDLE';

/** Drops the local correlation and tells the extension to discard the capture in flight. */
export const cancelRayenSyncBundleRequest = (requestId: string): void => {
  if (activeSyncRequest?.requestId === requestId) activeSyncRequest = null;
  if (typeof window === 'undefined') return;
  try {
    window.postMessage(
      { type: RAYEN_SYNC_BUNDLE_CANCEL_MESSAGE_TYPE, requestId },
      window.location.origin
    );
  } catch {
    // Local cancellation is definitive even if the relay disappeared.
  }
};
