import {
  collection,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  startAfter,
  where,
  type DocumentSnapshot,
  type QueryConstraint,
} from 'firebase/firestore';
import { getHospitalPath, HOSPITAL_COLLECTIONS } from '@/constants/firestorePaths';
import { ensureFirestoreRuntimeReady } from '@/services/storage/firestore';
import {
  defaultFirestoreServiceRuntime,
  type FirestoreServiceRuntimePort,
} from '@/services/storage/firestore/firestoreServiceRuntime';
import {
  defaultFirebaseConfigRuntimeAdapter,
  type FirebaseConfigRuntimeAdapter,
} from '@/services/firebase-runtime/firebaseConfigRuntimeAdapter';
import { isE2ERuntimeEnabled } from '@/shared/runtime/e2eRuntime';
import {
  SYNC_INCIDENT_CODES,
  SYNC_INCIDENT_OUTCOMES,
  SYNC_INCIDENT_PATIENT_ROLES,
  type SyncIncidentCode,
  type SyncIncidentDraft,
  type SyncIncidentOutcome,
  type SyncIncidentPatient,
  type SyncIncidentRecord,
} from '@/types/domain/syncIncident';

const syncIncidentsPath = (): string =>
  `${getHospitalPath()}/${HOSPITAL_COLLECTIONS.SYNC_INCIDENTS}`;

const ALLOWED_CODES = new Set<string>(SYNC_INCIDENT_CODES);
const ALLOWED_OUTCOMES = new Set<string>(SYNC_INCIDENT_OUTCOMES);
const ALLOWED_ROLES = new Set<string>(SYNC_INCIDENT_PATIENT_ROLES);
const PAGE_SIZE = 250;
const MAX_RANGE_RESULTS = 2500;

export interface RecordSyncIncidentsResult {
  recorded: number;
  alreadyRecorded: number;
  denied: number;
  failed: number;
}

const errorCodeOf = (error: unknown): string => (error as { code?: string } | null)?.code ?? '';

const toIsoInstant = (value: unknown): string | null => {
  if (typeof value === 'string') return value;
  const toDate = (value as { toDate?: () => Date } | null)?.toDate;
  return typeof toDate === 'function' ? toDate.call(value).toISOString() : null;
};

const parsePatient = (raw: unknown): SyncIncidentPatient | null => {
  if (!raw || typeof raw !== 'object') return null;
  const data = raw as Record<string, unknown>;
  const role = String(data.role ?? '');
  if (!ALLOWED_ROLES.has(role)) return null;
  return {
    role: role as SyncIncidentPatient['role'],
    clinicalEpisodeId: typeof data.clinicalEpisodeId === 'string' ? data.clinicalEpisodeId : null,
    patientName: typeof data.patientName === 'string' ? data.patientName : null,
    rut: typeof data.rut === 'string' ? data.rut : null,
    diagnosis: typeof data.diagnosis === 'string' ? data.diagnosis : null,
    admissionDate: typeof data.admissionDate === 'string' ? data.admissionDate : null,
  };
};

const parseIncidentDoc = (id: string, data: Record<string, unknown>): SyncIncidentRecord | null => {
  const code = String(data.code ?? '');
  const outcome = String(data.outcome ?? '');
  if (!ALLOWED_CODES.has(code) || !ALLOWED_OUTCOMES.has(outcome)) return null;
  const rawPatients = Array.isArray(data.patients) ? data.patients : [];
  return {
    id,
    runId: String(data.runId ?? ''),
    censusDate: String(data.censusDate ?? ''),
    occurredAt: toIsoInstant(data.occurredAt),
    actorUid: String(data.actorUid ?? ''),
    code: code as SyncIncidentCode,
    outcome: outcome as SyncIncidentOutcome,
    bedId: typeof data.bedId === 'string' ? data.bedId : null,
    bedType: typeof data.bedType === 'string' ? data.bedType : null,
    patients: rawPatients
      .map(parsePatient)
      .filter((item): item is SyncIncidentPatient => item !== null)
      .slice(0, 2),
    resolvesId: typeof data.resolvesId === 'string' ? data.resolvesId : null,
  };
};

/**
 * Append-only writer for documentary sync incidents.
 * Never throws or blocks clinical work: duplicates from retries are idempotent because
 * `incidentId` is deterministic and Firestore rules forbid updates.
 */
export const recordSyncIncidents = async (
  drafts: readonly SyncIncidentDraft[],
  adapter: FirebaseConfigRuntimeAdapter = defaultFirebaseConfigRuntimeAdapter
): Promise<RecordSyncIncidentsResult> => {
  if (drafts.length === 0) return { recorded: 0, alreadyRecorded: 0, denied: 0, failed: 0 };
  if (
    typeof window !== 'undefined' &&
    isE2ERuntimeEnabled() &&
    import.meta.env?.VITE_E2E_MODE === 'true'
  ) {
    return { recorded: drafts.length, alreadyRecorded: 0, denied: 0, failed: 0 };
  }
  try {
    await adapter.readyFirestore;
  } catch {
    return { recorded: 0, alreadyRecorded: 0, denied: 0, failed: drafts.length };
  }
  const actorUid = adapter.getAuth().currentUser?.uid;
  if (!actorUid) return { recorded: 0, alreadyRecorded: 0, denied: 0, failed: drafts.length };
  const db = adapter.getDb();
  const basePath = syncIncidentsPath();

  let recorded = 0;
  let alreadyRecorded = 0;
  let denied = 0;
  let failed = 0;

  await Promise.all(
    drafts.map(async draft => {
      try {
        await setDoc(doc(db, basePath, draft.incidentId), {
          runId: draft.runId,
          censusDate: draft.censusDate,
          occurredAt: serverTimestamp(),
          actorUid,
          code: draft.code,
          outcome: draft.outcome,
          bedId: draft.bedId,
          bedType: draft.bedType,
          patients: draft.patients.slice(0, 2),
          resolvesId: draft.resolvesId,
        });
        recorded += 1;
      } catch (error) {
        const code = errorCodeOf(error);
        if (code === 'already-exists') {
          alreadyRecorded += 1;
        } else if (code === 'permission-denied') {
          // Cannot distinguish duplicate overwrite from expired session/rule failure without an extra admin read.
          denied += 1;
        } else {
          failed += 1;
        }
      }
    })
  );

  return { recorded, alreadyRecorded, denied, failed };
};

export interface SyncIncidentQueryFilters {
  fromDate?: string;
  toDate?: string;
  code?: SyncIncidentCode | '';
  outcome?: SyncIncidentOutcome | '';
  maxResults?: number;
}

export interface SyncIncidentListResult {
  items: SyncIncidentRecord[];
  truncated: boolean;
}

/**
 * Admin query for documentary sync incidents.
 * Paginates through the full requested range before applying category/outcome filters so reports
 * and exports never silently miss incidents beyond 250 documents.
 * Throws on Firestore read failure so the UI displays an explicit error state instead of fake empty data.
 */
export const listSyncIncidentsPage = async (
  filters: SyncIncidentQueryFilters = {},
  runtime: FirestoreServiceRuntimePort = defaultFirestoreServiceRuntime
): Promise<SyncIncidentListResult> => {
  await ensureFirestoreRuntimeReady(runtime);
  const baseConstraints: QueryConstraint[] = [];
  if (filters.fromDate) baseConstraints.push(where('censusDate', '>=', filters.fromDate));
  if (filters.toDate) baseConstraints.push(where('censusDate', '<=', filters.toDate));
  // Single-field ordering avoids composite index requirements; refine newest-first order in memory.
  baseConstraints.push(
    orderBy(filters.fromDate || filters.toDate ? 'censusDate' : 'occurredAt', 'desc')
  );

  const ceiling = Math.max(1, filters.maxResults ?? MAX_RANGE_RESULTS);
  const collectionRef = collection(runtime.getDb(), syncIncidentsPath());
  const rawRecords: SyncIncidentRecord[] = [];
  let cursor: DocumentSnapshot | null = null;
  let truncated = false;

  while (rawRecords.length < ceiling) {
    const remaining = ceiling - rawRecords.length;
    const batchLimit = Math.min(PAGE_SIZE, remaining);
    const pageConstraints: QueryConstraint[] = [
      ...baseConstraints,
      ...(cursor ? [startAfter(cursor)] : []),
      limit(batchLimit),
    ];
    const snapshot = await getDocs(query(collectionRef, ...pageConstraints));
    for (const document of snapshot.docs) {
      const parsed = parseIncidentDoc(document.id, document.data() as Record<string, unknown>);
      if (parsed) rawRecords.push(parsed);
    }
    if (snapshot.docs.length < batchLimit) {
      break;
    }
    cursor = snapshot.docs[snapshot.docs.length - 1] ?? null;
    if (!cursor) break;
    if (rawRecords.length >= ceiling) {
      truncated = true;
      break;
    }
  }

  const items = rawRecords
    .filter(item => (!filters.code ? true : item.code === filters.code))
    .filter(item => (!filters.outcome ? true : item.outcome === filters.outcome))
    .sort((left, right) =>
      (right.occurredAt ?? right.censusDate).localeCompare(left.occurredAt ?? left.censusDate)
    );

  return { items, truncated };
};

export const listSyncIncidents = async (
  filters: SyncIncidentQueryFilters = {},
  runtime: FirestoreServiceRuntimePort = defaultFirestoreServiceRuntime
): Promise<SyncIncidentRecord[]> => (await listSyncIncidentsPage(filters, runtime)).items;
