import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  writeBatch,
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
  createUpsertPatientCommand,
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

const COLLECTION_NAME = HOSPITAL_COLLECTIONS.PATIENTS;

/**
 * Normalizes RUT for use as Document ID
 * Ensures consistent format (12.345.678-9) or clean format (12345678-9)
 * We chose formatted RUT for readability in Console
 */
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

  const upsertPatient = async (
    patient: Partial<MasterPatient> & { rut: string }
  ): Promise<void> => {
    const command = createUpsertPatientCommand(patient);
    if (!command) {
      patientMasterRepositoryLogger.warn('Invalid RUT for patient master upsert');
      return;
    }

    const path = getCollectionPath();
    const docRef = doc(await resolveDb(), path, command.rut);

    const dataToSave: Partial<MasterPatient> & { updatedAt: number } = {
      ...command,
      rut: command.rut,
      updatedAt: Date.now(),
    };

    try {
      await setDoc(docRef, dataToSave, { merge: true });
    } catch (err) {
      patientMasterRepositoryLogger.error('Error upserting patient master record', err);
    }
  };

  const bulkUpsertPatients = async (
    patients: MasterPatient[]
  ): Promise<{ successes: number; errors: number }> => {
    const normalizedPatients = createBulkUpsertPatientsCommand(patients);
    const path = getCollectionPath();
    const batchSize = 400;
    let successes = 0;
    let errors = patients.length - normalizedPatients.length;

    const db = await resolveDb();
    for (let i = 0; i < normalizedPatients.length; i += batchSize) {
      const chunk = normalizedPatients.slice(i, i + batchSize);
      const batch = writeBatch(db);

      chunk.forEach(patient => {
        const docRef = doc(db, path, patient.rut);
        batch.set(docRef, { ...patient, rut: patient.rut }, { merge: true });
      });

      try {
        await batch.commit();
        successes += chunk.length;
      } catch (err) {
        patientMasterRepositoryLogger.error('Patient batch commit failed', err);
        errors += chunk.length;
      }
    }

    return { successes, errors };
  };

  const getAllPatients = async (): Promise<MasterPatient[]> => {
    const collected: MasterPatient[] = [];
    const pageSize = 250;
    let lastDoc: QueryDocumentSnapshot<DocumentData> | null = null;

    try {
      while (true) {
        const page = await getPatientsPaginated(pageSize, lastDoc ?? undefined);
        collected.push(...page.patients);

        if (!page.lastDoc || page.patients.length < pageSize) {
          break;
        }

        lastDoc = page.lastDoc;
      }

      return collected;
    } catch (err) {
      patientMasterRepositoryLogger.error('Error fetching all patients', err);
      throw err;
    }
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
    limitCount: number = 20
  ): Promise<MasterPatient[]> => {
    const normalizedTerm = normalizePatientSearchTerm(searchTerm);
    const searchTokens = tokenizePatientSearchTerm(searchTerm);
    const safeLimit = sanitizePatientQueryLimit(limitCount);
    if (!normalizedTerm || searchTokens.length === 0) return [];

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
      const prefixLimit = Math.max(safeLimit, 100);
      if (prefixTerm) {
        const q = query(
          collection(await resolveDb(), path),
          orderBy('fullName'),
          where('fullName', '>=', prefixTerm),
          where('fullName', '<=', prefixTerm + '\uf8ff'),
          limit(prefixLimit)
        );

        const snap = await getDocs(q);
        const prefixMatches = snap.docs
          .map(snapshot => snapshot.data() as MasterPatient)
          .filter(patientEntry => patientMatchesSearchTokens(patientEntry, searchTokens));

        if (prefixMatches.length > 0) {
          return prefixMatches.slice(0, safeLimit);
        }
      }

      const allPatients = await getAllPatients();
      return allPatients
        .filter(patientEntry => patientMatchesSearchTokens(patientEntry, searchTokens))
        .sort((left, right) =>
          left.fullName.localeCompare(right.fullName, 'es', { sensitivity: 'base' })
        )
        .slice(0, safeLimit);
    } catch (err) {
      patientMasterRepositoryLogger.error('Error searching patient index', err);
      throw err;
    }
  };

  /**
   * Appends a hospitalization event to a patient's `hospitalizations` array
   * using Firestore `arrayUnion` (no duplicates, no overwrite).
   *
   * Also upserts basic patient data if the document doesn't exist yet,
   * so patients appearing only in discharges/transfers are indexed.
   */
  const appendHospitalizationEvent = async (
    patient: {
      rut: string;
      fullName: string;
      birthDate?: string;
      forecast?: string;
      gender?: string;
    },
    event: import('@/types/domain/patientMaster').HospitalizationEvent,
    extra?: {
      lastAdmission?: string;
      lastDischarge?: string;
      vitalStatus?: 'Vivo' | 'Fallecido';
    }
  ): Promise<void> => {
    const command = createUpsertPatientCommand({ rut: patient.rut, fullName: patient.fullName });
    if (!command) return;

    const path = getCollectionPath();
    const docRef = doc(await resolveDb(), path, command.rut);

    try {
      // Ensure the document exists with basic data first
      await setDoc(
        docRef,
        {
          rut: command.rut,
          fullName: command.fullName,
          ...(patient.birthDate ? { birthDate: patient.birthDate } : {}),
          ...(patient.forecast ? { forecast: patient.forecast } : {}),
          ...(patient.gender ? { gender: patient.gender } : {}),
          ...(extra?.lastAdmission ? { lastAdmission: extra.lastAdmission } : {}),
          ...(extra?.lastDischarge ? { lastDischarge: extra.lastDischarge } : {}),
          ...(extra?.vitalStatus ? { vitalStatus: extra.vitalStatus } : {}),
          updatedAt: Date.now(),
        },
        { merge: true }
      );

      // Append the event atomically (arrayUnion prevents duplicates)
      await updateDoc(docRef, {
        hospitalizations: arrayUnion(event),
      });
    } catch (err) {
      patientMasterRepositoryLogger.error(
        'Error appending hospitalization event to patient master record',
        err
      );
    }
  };

  const batchSyncMasterEntries = async (
    entries: Array<{
      rut: string;
      fullName: string;
      birthDate?: string;
      forecast?: string;
      gender?: string;
      lastClinicalEpisodeId?: string;
      lastAdmission?: string;
      lastDischarge?: string;
      vitalStatus?: 'Vivo' | 'Fallecido';
      events?: import('@/types/domain/patientMaster').HospitalizationEvent[];
    }>
  ): Promise<void> => {
    if (entries.length === 0) return;

    type MergedMasterEntry = {
      rut: string;
      fullName: string;
      birthDate?: string;
      forecast?: string;
      gender?: string;
      lastClinicalEpisodeId?: string;
      lastAdmission?: string;
      lastDischarge?: string;
      vitalStatus?: 'Vivo' | 'Fallecido';
      events: Map<string, import('@/types/domain/patientMaster').HospitalizationEvent>;
    };
    const mergedByRut = new Map<string, MergedMasterEntry>();

    for (const entry of entries) {
      const command = createUpsertPatientCommand({ rut: entry.rut, fullName: entry.fullName });
      if (!command) continue;

      const existing: MergedMasterEntry = mergedByRut.get(command.rut) ?? {
        rut: command.rut,
        fullName: command.fullName || '',
        events: new Map<string, import('@/types/domain/patientMaster').HospitalizationEvent>(),
      };

      existing.fullName = command.fullName || existing.fullName;
      if (entry.birthDate) existing.birthDate = entry.birthDate;
      if (entry.forecast) existing.forecast = entry.forecast;
      if (entry.gender) existing.gender = entry.gender;
      if (entry.lastClinicalEpisodeId) existing.lastClinicalEpisodeId = entry.lastClinicalEpisodeId;
      if (entry.lastAdmission) existing.lastAdmission = entry.lastAdmission;
      if (entry.lastDischarge) existing.lastDischarge = entry.lastDischarge;
      if (entry.vitalStatus) existing.vitalStatus = entry.vitalStatus;
      for (const event of entry.events ?? []) {
        existing.events.set(JSON.stringify(event), event);
      }

      mergedByRut.set(command.rut, existing);
    }

    const consolidated = Array.from(mergedByRut.values());
    if (consolidated.length === 0) return;

    const path = getCollectionPath();
    const db = await resolveDb();
    const batchSize = 400;
    const now = Date.now();

    for (let i = 0; i < consolidated.length; i += batchSize) {
      const chunk = consolidated.slice(i, i + batchSize);
      const batch = writeBatch(db);

      for (const item of chunk) {
        const docRef = doc(db, path, item.rut);
        const events = Array.from(item.events.values());
        batch.set(
          docRef,
          {
            rut: item.rut,
            fullName: item.fullName,
            ...(item.birthDate ? { birthDate: item.birthDate } : {}),
            ...(item.forecast ? { forecast: item.forecast } : {}),
            ...(item.gender ? { gender: item.gender } : {}),
            ...(item.lastClinicalEpisodeId
              ? { lastClinicalEpisodeId: item.lastClinicalEpisodeId }
              : {}),
            ...(item.lastAdmission ? { lastAdmission: item.lastAdmission } : {}),
            ...(item.lastDischarge ? { lastDischarge: item.lastDischarge } : {}),
            ...(item.vitalStatus ? { vitalStatus: item.vitalStatus } : {}),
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
      }
    }
  };

  return {
    getPatientByRut,
    upsertPatient,
    appendHospitalizationEvent,
    batchSyncMasterEntries,
    bulkUpsertPatients,
    getAllPatients,
    getPatientsPaginated,
    searchPatients,
  };
};

export const PatientMasterRepository = createPatientMasterRepository();
export const {
  getPatientByRut,
  upsertPatient,
  appendHospitalizationEvent,
  batchSyncMasterEntries,
  bulkUpsertPatients,
  getAllPatients,
  getPatientsPaginated,
  searchPatients,
} = PatientMasterRepository;
