import { collection, getDocs, query, orderBy, limit } from 'firebase/firestore';
import { getExportPasswordsPath } from '@/constants/firestorePaths';
import { defaultFirestoreServiceRuntime } from '@/services/storage/firestore/firestoreServiceRuntime';
import { exportPasswordLogger } from '@/features/admin/services/securityLoggers';

export interface ExportPasswordRecord {
  date: string;
  password: string;
  createdAt: string;
  createdBy?: string;
  source?: 'email' | 'manual_download';
}

// Read-only history. New census messages carry their own per-send key.
export const getStoredPasswords = async (maxResults = 30): Promise<ExportPasswordRecord[]> => {
  try {
    const ref = collection(defaultFirestoreServiceRuntime.getDb(), getExportPasswordsPath());
    const snapshot = await getDocs(query(ref, orderBy('date', 'desc'), limit(maxResults)));
    return snapshot.docs.map(doc => doc.data() as ExportPasswordRecord);
  } catch (error) {
    exportPasswordLogger.error('Failed to get stored passwords', error);
    return [];
  }
};
