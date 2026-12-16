import {
  collection,
  documentId,
  getDocsFromServer,
  limit,
  orderBy,
  query,
  startAfter,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import { COLLECTIONS, HOSPITAL_COLLECTIONS, getActiveHospitalId } from '@/constants/firestorePaths';
import { defaultFirestoreServiceRuntime as runtime } from '@/services/storage/firestore/firestoreServiceRuntime';
import { isFirestoreEnabled } from '@/services/repositories/repositoryConfig';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { visitLocalRecords } from '@/services/storage/indexeddb/indexedDbRecordService';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { collectCensusStaff, collectClinicalDerivedStaff } from './censusStaffDiscovery';
import { mergeEloisaStaff } from '@/services/staff/eloisaStaffDiscovery';
import { saveDiscoveredStaff } from '@/services/staff/eloisaStaffRegistry';
import type { EloisaStaffIdentity, StaffObservation } from '@/services/staff/eloisaStaffIdentity';

const PAGE_SIZE = 50;

type ClinicalDerivedReadServiceModule =
  typeof import('@/services/repositories/dailyRecordClinicalDerivedReadService');

export const recoverCensusStaff = async (
  progress: (count: number) => void,
  signal?: AbortSignal
) => {
  if (!isFirestoreEnabled())
    throw new Error('Conecta con el servidor para actualizar el catálogo compartido.');
  const { check } = guardAuthoringSession({ signal });
  await runtime.ready;
  check();
  let found: EloisaStaffIdentity[] = [];
  const dates = new Set<string>();
  const batch: StaffObservation[] = [];
  const flush = () => {
    check();
    if (batch.length) found = mergeEloisaStaff(found, batch);
    batch.length = 0;
  };
  const ingest = (record: Partial<DailyRecord>) => {
    signal?.throwIfAborted();
    batch.push(...collectCensusStaff(record));
    if (record.date) dates.add(record.date);
    progress(dates.size);
  };
  let derivedReads: ClinicalDerivedReadServiceModule | undefined;
  const unreadSplitDays: string[] = [];
  await visitLocalRecords(record => {
    ingest(record);
    if (dates.size % PAGE_SIZE === 0) flush();
  });
  flush();
  const records = collection(
    runtime.getDb(),
    COLLECTIONS.HOSPITALS,
    getActiveHospitalId(),
    HOSPITAL_COLLECTIONS.DAILY_RECORDS
  );
  let cursor: QueryDocumentSnapshot | undefined;
  while (true) {
    const page = await getDocsFromServer(
      query(
        records,
        orderBy(documentId()),
        limit(PAGE_SIZE),
        ...(cursor ? [startAfter(cursor)] : [])
      )
    );
    check();
    for (const snapshot of page.docs) {
      const record = { ...snapshot.data(), date: snapshot.id } as Partial<DailyRecord>;
      ingest(record);
      // Split days store additional authors in episode documents, including past departures.
      const { clinicalDerivedLayout } = record;
      if (clinicalDerivedLayout == null) continue;
      derivedReads ??=
        await import('@/services/repositories/dailyRecordClinicalDerivedReadService');
      check();
      const result = await derivedReads.readClinicalDerivedDayDocs({
        date: snapshot.id,
        clinicalDerivedLayout,
      });
      check();
      if (result.status === 'unavailable') unreadSplitDays.push(snapshot.id);
      if (result.status === 'resolved') batch.push(...collectClinicalDerivedStaff(result.docs));
    }
    flush();
    if (page.size < PAGE_SIZE) break;
    cursor = page.docs[page.docs.length - 1];
  }
  await saveDiscoveredStaff(found);
  check();
  return {
    censuses: dates.size,
    nurseCount: found.filter(entry => entry.role === 'nurse').length,
    tensCount: found.filter(entry => entry.role === 'tens').length,
    /** Split days whose episode documents could not be read: a retry with a connection helps. */
    unreadSplitDays,
  };
};
