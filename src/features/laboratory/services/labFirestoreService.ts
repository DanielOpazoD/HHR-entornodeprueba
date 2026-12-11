/**
 * @module labFirestoreService
 * @description Session-scoped in-memory cache for parsed laboratory results.
 *
 * `hospitals/{hospitalId}/labResults/{rut}` is intentionally not exposed in `firestore.rules`;
 * keeping parsed Syslab results in a session-scoped memory Map avoids guaranteed
 * `permission-denied` Firestore round-trips on every lab lookup while preserving instant
 * cross-module reuse between Lab Viewer and ClinicalDocumentLabInsertDialog and purging
 * automatically whenever the authenticated session changes.
 */

import { onSessionChange } from '@/services/session/sessionStorageTransition';
import type { LabResultRow, SyslabExamItem, SyslabExamDetail } from '@/types/domain/labExamTypes';

/** Stored exam record in the session cache. */
export interface StoredLabExam {
  date: string;
  time: string;
  findings: LabResultRow[];
  parsedAt: string;
}

/** Full lab results document for a patient. */
export interface LabResultsDocument {
  rut: string;
  patientName: string;
  lastUpdated: number;
  exams: Record<string, StoredLabExam>;
}

/** Normalize RUT for use as cache key. */
const normalizeRutForDocId = (rut: string): string => rut.replace(/\./g, '').trim();

const sessionLabResultsCache = new Map<string, LabResultsDocument>();

onSessionChange(() => {
  sessionLabResultsCache.clear();
});

/**
 * Cache parsed lab exam results in memory for the current authenticated session.
 * Merges new exams into the existing patient entry without hitting Firestore.
 */
export const saveLabResults = async (
  rut: string,
  patientName: string,
  details: SyslabExamDetail[],
  examList: SyslabExamItem[]
): Promise<void> => {
  const docId = normalizeRutForDocId(rut);
  if (!docId) return;

  const exams: Record<string, StoredLabExam> = {};
  for (const detail of details) {
    const exam = examList.find(e => e.link === detail.url);
    if (!exam || detail.findings.length === 0) continue;

    exams[exam.id] = {
      date: exam.date,
      time: exam.time,
      findings: detail.findings,
      parsedAt: new Date().toISOString(),
    };
  }

  if (Object.keys(exams).length === 0) return;

  const previous = sessionLabResultsCache.get(docId);
  sessionLabResultsCache.set(docId, {
    rut: docId,
    patientName: patientName || previous?.patientName || '',
    lastUpdated: Date.now(),
    exams: {
      ...(previous?.exams ?? {}),
      ...exams,
    },
  });
};

/**
 * Load previously parsed lab results from the current session's in-memory cache.
 * Returns `null` when no results have been analyzed for this RUT in the current session.
 */
export const getLabResults = async (rut: string): Promise<LabResultsDocument | null> => {
  const docId = normalizeRutForDocId(rut);
  if (!docId) return null;
  return sessionLabResultsCache.get(docId) ?? null;
};
