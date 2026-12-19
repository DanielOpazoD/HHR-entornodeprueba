import { guardAuthoringSession } from '@/services/session/authoringSession';
import {
  doc,
  getDoc,
  writeBatch,
  runTransaction,
  collection,
  query,
  orderBy,
  limit,
  startAfter,
  getDocs,
  where,
  arrayUnion,
  QueryDocumentSnapshot,
  DocumentData,
} from 'firebase/firestore';
import type { MasterPatient } from '@/types/domain/patientMaster';
import { getActiveHospitalId, HOSPITAL_COLLECTIONS } from '@/constants/firestorePaths';
import {
  createBulkUpsertPatientsCommand,
  mergeMasterEntry,
  reconstructionPatch,
  type MasterSyncEntry,
  normalizeMasterPatientRut,
  normalizePatientSearchTerm,
  patientMatchesSearchTokens,
  sanitizePatientQueryLimit,
  tokenizePatientSearchTerm,
} from '@/services/repositories/contracts/patientMasterContracts';
import {
  defaultFirestoreServiceRuntime,
  type FirestoreServiceRuntimePort,
} from '@/services/storage/firestore/firestoreServiceRuntime';
import { patientMasterRepositoryLogger } from '@/services/repositories/repositoryLoggers';

const BATCH_SIZE = 400;
const COLLECTION_NAME = HOSPITAL_COLLECTIONS.PATIENTS;

const getCollectionPath = (): string => {
  const hospitalId = getActiveHospitalId();
  return `hospitals/${hospitalId}/${COLLECTION_NAME}`;
};

export const createPatientMasterRepository = (
  runtime: Pick<FirestoreServiceRuntimePort, 'getDb'> &
    Partial<Pick<FirestoreServiceRuntimePort, 'ready'>> = defaultFirestoreServiceRuntime
) => {
  const resolveDb = async () => {
    try {
      return runtime.getDb();
    } catch {
      if (runtime.ready) {
        await runtime.ready;
      }
      return runtime.getDb();
    }
  };

  const getPatientByRut = async (rut: string): Promise<MasterPatient | null> => {
    const normalizedRut = normalizeMasterPatientRut(rut);
    if (!normalizedRut) return null;

    const path = getCollectionPath();
    const docRef = doc(await resolveDb(), path, normalizedRut);

    try {
      const snap = await getDoc(docRef);
      if (snap.exists()) {
        return snap.data() as MasterPatient;
      }
      if (snap.metadata?.fromCache) throw new Error('No se pudo confirmar el RUT en el servidor.');
    } catch (err) {
      patientMasterRepositoryLogger.error('Error fetching patient master record', err);
      throw err;
    }
    return null;
  };

  const bulkUpsertPatients = async (
    patients: MasterPatient[],
    confirmedNames?: ReadonlySet<string>
  ) => {
    const author = guardAuthoringSession();
    const rows = createBulkUpsertPatientsCommand(patients);
    const path = getCollectionPath();
    let successes = 0,
      unchanged = 0,
      errors = patients.length - rows.length;
    const db = await resolveDb();
    // Bound simultaneous reads. Firestore retries if any target changes before commit.
    const pageSize = 25;
    for (let i = 0; i < rows.length; i += pageSize) {
      const page = rows.slice(i, i + pageSize);
      author.check();
      try {
        const written = await runTransaction(db, async tx => {
          author.check();
          const docs = await Promise.all(
            page.map(async row => ({ row, snapshot: await tx.get(doc(db, path, row.rut)) }))
          );
          author.check();
          let writes = 0;
          docs.forEach(({ snapshot, row }) => {
            const patch = reconstructionPatch(
              row,
              snapshot.data() as MasterPatient | undefined,
              !!confirmedNames?.has(row.rut)
            );
            if (!patch) return;
            tx.set(snapshot.ref, patch, { merge: true });
            writes++;
          });
          return writes;
        });
        successes += written;
        unchanged += page.length - written;
      } catch (err) {
        author.check();
        patientMasterRepositoryLogger.error('Patient reconstruction failed', err);
        errors += page.length;
      }
    }
    return { successes, errors, ...(unchanged && { unchanged }) };
  };

  const getPatientsPaginated = async (
    limitCount: number = 20,
    lastDoc?: QueryDocumentSnapshot<DocumentData>
  ): Promise<{
    patients: MasterPatient[];
    lastDoc: QueryDocumentSnapshot<DocumentData> | null;
  }> => {
    const safeLimit = sanitizePatientQueryLimit(limitCount);
    const path = getCollectionPath();
    try {
      let q = query(
        collection(await resolveDb(), path),
        orderBy('updatedAt', 'desc'),
        limit(safeLimit)
      );

      if (lastDoc) {
        q = query(q, startAfter(lastDoc));
      }

      const snap = await getDocs(q);
      // An unconfirmed local cache snapshot may be empty or incomplete; never masquerade it as
      // an empty hospital patient index (SAVE-01).
      if (snap.metadata?.fromCache) {
        throw new Error('No se pudo consultar el índice de pacientes desde el servidor.');
      }
      return {
        patients: snap.docs.map(snapshot => snapshot.data() as MasterPatient),
        lastDoc: snap.docs[snap.docs.length - 1] || null,
      };
    } catch (err) {
      patientMasterRepositoryLogger.error('Error fetching paginated patients', err);
      throw err;
    }
  };

  const searchPatients = async (
    searchTerm: string,
    limitCount: number = 20,
    signal?: AbortSignal
  ): Promise<MasterPatient[]> => {
    const normalizedTerm = normalizePatientSearchTerm(searchTerm);
    const searchTokens = tokenizePatientSearchTerm(searchTerm);
    const safeLimit = sanitizePatientQueryLimit(limitCount);
    if (!normalizedTerm || searchTokens.length === 0 || signal?.aborted) return [];

    const path = getCollectionPath();
    try {
      // A complete RUT is the document key. Keep the historical search fallback on read errors.
      const rut = normalizeMasterPatientRut(normalizedTerm);
      if (rut) {
        const patient = await getPatientByRut(rut).catch(() => undefined);
        if (patient !== undefined) return patient ? [patient] : [];
      }

      // Try bounded fullName prefix search first for both 1-word and multi-word queries
      // before falling back to a full collection scan (e.g. second-surname lookups).
      const prefixTerm =
        searchTokens.length === 1
          ? normalizedTerm
          : normalizePatientSearchTerm(searchTokens[0] ?? normalizedTerm);
      const prefixLimit = searchTokens.length === 1 ? safeLimit : Math.max(safeLimit, 100);
      if (prefixTerm) {
        const q = query(
          collection(await resolveDb(), path),
          orderBy('fullName'),
          where('fullName', '>=', prefixTerm),
          where('fullName', '<=', prefixTerm + '\uf8ff'),
          limit(prefixLimit)
        );

        const snap = await getDocs(q);
        if (snap.metadata?.fromCache)
          throw new Error('No se pudo confirmar la búsqueda en el servidor.');
        const prefixMatches = snap.docs
          .map(snapshot => snapshot.data() as MasterPatient)
          .filter(patientEntry => patientMatchesSearchTokens(patientEntry, searchTokens));

        if (prefixMatches.length > 0) {
          return prefixMatches.slice(0, safeLimit);
        }
      }

      // A surname can be on the final page. Keep only the best results between pages.
      const matches: MasterPatient[] = [];
      let cursor: QueryDocumentSnapshot<DocumentData> | undefined;
      const pageSize = 250;
      while (true) {
        if (signal?.aborted) return matches;
        const page = await getPatientsPaginated(pageSize, cursor);
        if (signal?.aborted) return matches;
        for (const patient of page.patients)
          if (patientMatchesSearchTokens(patient, searchTokens)) matches.push(patient);
        matches.sort((a, b) => a.fullName.localeCompare(b.fullName, 'es', { sensitivity: 'base' }));
        if (matches.length > safeLimit) matches.length = safeLimit;
        if (!page.lastDoc || page.patients.length < pageSize) return matches;
        cursor = page.lastDoc;
      }
    } catch (err) {
      patientMasterRepositoryLogger.error('Error searching patient index', err);
      throw err;
    }
  };

  const batchSyncMasterEntries = async (entries: MasterSyncEntry[]): Promise<void> => {
    const author = guardAuthoringSession();
    const merged = new Map<string, MasterSyncEntry>();
    for (const entry of entries) mergeMasterEntry(merged, entry);
    if (!merged.size) return;
    const consolidated = Array.from(merged.values());
    const path = getCollectionPath();
    const db = await resolveDb();
    const now = Date.now();

    for (let i = 0; i < consolidated.length; i += BATCH_SIZE) {
      const chunk = consolidated.slice(i, i + BATCH_SIZE);
      author.check();
      const batch = writeBatch(db);

      for (const item of chunk) {
        const docRef = doc(db, path, item.rut);
        const { events = [], ...fields } = item;
        batch.set(
          docRef,
          {
            ...fields,
            ...(events.length > 0 ? { hospitalizations: arrayUnion(...events) } : {}),
            updatedAt: now,
          },
          { merge: true }
        );
      }

      try {
        await batch.commit();
      } catch (err) {
        patientMasterRepositoryLogger.error('Patient master background batch sync failed', err);
        throw err;
      }
    }
  };

  return {
    getPatientByRut,
    batchSyncMasterEntries,
    bulkUpsertPatients,
    getPatientsPaginated,
    searchPatients,
  };
};

export const PatientMasterRepository = createPatientMasterRepository();
export const { getPatientByRut, searchPatients } = PatientMasterRepository;
