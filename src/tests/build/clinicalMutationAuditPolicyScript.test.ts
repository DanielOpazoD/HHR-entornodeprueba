import fs from 'node:fs';
import path from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import type { AuditAction } from '@/types/auditActionTypes';

type AuditPosture =
  | { posture: 'failClosed'; test: string }
  | { posture: 'bestEffortObservable'; justification: string }
  | { posture: 'exemptNonMutation' }
  | { posture: 'serverSideEnforced'; emitter: string };

/**
 * Exhaustive compile-time registry of every AuditAction's audit posture.
 * TypeScript enforces at `npm run typecheck` that every AuditAction is classified once and
 * no stale action remains.
 */
const CLINICAL_MUTATION_AUDIT_POLICY = {
  // Retired historical action (prescription-photo feature removed; Firestore rules deny writes/deletes).
  PRESCRIPTION_MANUAL_DELETED: { posture: 'exemptNonMutation' },
  // Fail-closed: mutation aborts if its audit cannot be written; proved by linked test.
  CLINICAL_DOCUMENT_DELETED: {
    posture: 'failClosed',
    test: 'src/tests/application/clinical-documents/clinicalDocumentDeleteUseCase.test.ts',
  },
  DAILY_RECORD_DELETED: {
    posture: 'failClosed',
    test: 'src/tests/application/daily-record/deleteDailyRecordCommand.test.ts',
  },
  // Server-side enforced in Cloud Functions.
  CONFLICT_VERSION_RESTORED: {
    posture: 'serverSideEnforced',
    emitter: 'functions/lib/daily-record/dailyRecordRestoreFunctions.js',
  },
  STATISTICAL_SPECIALTY_RECLASSIFIED: {
    posture: 'serverSideEnforced',
    emitter: 'functions/lib/minsal/minsalReclassifications.js',
  },
  // Best-effort observable clinical flow mutations (must not block bedside care).
  PREVIOUS_DAY_EDIT_CONFIRMED: {
    posture: 'bestEffortObservable',
    justification: 'Observational override confirmation; must not block clinical edit.',
  },
  PATIENT_CLEARED: {
    posture: 'bestEffortObservable',
    justification: 'Hook logger surfaces telemetry without blocking urgent bed release.',
  },
  CLINICAL_EVENT_DELETED: {
    posture: 'bestEffortObservable',
    justification: 'Debounced hook logger reports outcome without gating charting.',
  },
  MEDICAL_HANDOFF_RESTORED: {
    posture: 'bestEffortObservable',
    justification: 'Handoff hook logger reports outcome without gating shift restore.',
  },
  PRESCRIPTION_RETENTION_DELETED: {
    posture: 'bestEffortObservable',
    justification: 'Executed by server-side retention TTL; no client mutation gate.',
  },
  CONFLICT_AUTO_MERGED: {
    posture: 'bestEffortObservable',
    justification:
      'Automatic conflict recovery telemeters audit failures instead of blocking merge.',
  },
  PATIENT_HARMONIZED: {
    posture: 'bestEffortObservable',
    justification: 'Queued through local-first auditCore before identity update.',
  },
  DATA_ADMISSION_DATES_BACKFILLED: {
    posture: 'bestEffortObservable',
    justification: 'Admin maintenance batch audited through observable auditCore.',
  },
  DATA_IMPORTED: {
    posture: 'bestEffortObservable',
    justification: 'Bulk backup restore must proceed with observable audit telemetry.',
  },
  PATIENT_ADMITTED: {
    posture: 'bestEffortObservable',
    justification: 'Urgent clinical admission; audit failures surface as degraded outcome.',
  },
  PATIENT_DISCHARGED: {
    posture: 'bestEffortObservable',
    justification: 'Urgent clinical discharge; audit failures surface as degraded outcome.',
  },
  PATIENT_TRANSFERRED: {
    posture: 'bestEffortObservable',
    justification: 'Urgent clinical transfer; audit failures surface as degraded outcome.',
  },
  PATIENT_MODIFIED: {
    posture: 'bestEffortObservable',
    justification: 'High-frequency census edit via local-first observable audit.',
  },
  PATIENT_BED_CHANGED: {
    posture: 'bestEffortObservable',
    justification: 'Bed management edit; aborting on audit hiccup would block charting.',
  },
  PATIENT_DIAGNOSIS_CHANGED: {
    posture: 'bestEffortObservable',
    justification: 'Clinical charting edit via local-first observable audit.',
  },
  PATIENT_DISCHARGE_DIAGNOSIS_CHANGED: {
    posture: 'bestEffortObservable',
    justification: 'Discharge clinical edit via local-first observable audit.',
  },
  PATIENT_DISCHARGE_RECLASSIFIED: {
    posture: 'bestEffortObservable',
    justification: 'Clinical reclassification persists first with observable movement audit.',
  },
  PATIENT_NOTE_UPDATED: {
    posture: 'bestEffortObservable',
    justification: 'Census note edit via local-first observable audit.',
  },
  PATIENT_SPECIALTY_CHANGED: {
    posture: 'bestEffortObservable',
    justification: 'Clinical specialty edit via local-first observable audit.',
  },
  CLINICAL_EVENT_ADDED: {
    posture: 'bestEffortObservable',
    justification: 'Clinical timeline edit via local-first observable audit.',
  },
  CLINICAL_EVENT_UPDATED: {
    posture: 'bestEffortObservable',
    justification: 'Clinical timeline edit via local-first observable audit.',
  },
  DAILY_RECORD_CREATED: {
    posture: 'bestEffortObservable',
    justification: 'Day bootstrap on first edit; aborting would block charting for the day.',
  },
  NURSE_HANDOFF_MODIFIED: {
    posture: 'bestEffortObservable',
    justification: 'Shift-handoff edit via local-first observable audit.',
  },
  MEDICAL_HANDOFF_MODIFIED: {
    posture: 'bestEffortObservable',
    justification: 'Shift-handoff edit via local-first observable audit.',
  },
  HANDOFF_NOVEDADES_MODIFIED: {
    posture: 'bestEffortObservable',
    justification: 'Shift-handoff edit via local-first observable audit.',
  },
  MEDICAL_HANDOFF_SIGNED: {
    posture: 'bestEffortObservable',
    justification: 'Shift sign-off surfaced via server function; must not block handoff.',
  },
  CUDYR_MODIFIED: {
    posture: 'bestEffortObservable',
    justification: 'CUDYR scoring edit via local-first observable audit.',
  },
  CUDYR_BATCH_SAVED: {
    posture: 'bestEffortObservable',
    justification: 'CUDYR batch save via local-first observable audit.',
  },
  BED_BLOCKED: {
    posture: 'bestEffortObservable',
    justification: 'Capacity toggle via local-first observable audit.',
  },
  BED_UNBLOCKED: {
    posture: 'bestEffortObservable',
    justification: 'Capacity toggle via local-first observable audit.',
  },
  EXTRA_BED_TOGGLED: {
    posture: 'bestEffortObservable',
    justification: 'Capacity toggle via local-first observable audit.',
  },
  CLINICAL_DOCUMENT_CREATED: {
    posture: 'bestEffortObservable',
    justification: 'Clinical document authoring via local-first observable audit.',
  },
  CLINICAL_DOCUMENT_EDITED: {
    posture: 'bestEffortObservable',
    justification: 'Clinical document authoring via local-first observable audit.',
  },
  CLINICAL_DOCUMENT_LOCKED: {
    posture: 'bestEffortObservable',
    justification: 'Episode lock on discharge must not block clinical discharge flow.',
  },
  WOUND_CARE_PHOTO_UPLOADED: {
    posture: 'bestEffortObservable',
    justification: 'Wound-care evidence upload via local-first observable audit.',
  },
  // Exempt non-mutation views, auth, exports and system events.
  PATIENT_VIEWED: { posture: 'exemptNonMutation' },
  VIEW_PATIENT: { posture: 'exemptNonMutation' },
  VIEW_CUDYR: { posture: 'exemptNonMutation' },
  VIEW_NURSING_HANDOFF: { posture: 'exemptNonMutation' },
  VIEW_MEDICAL_HANDOFF: { posture: 'exemptNonMutation' },
  USER_LOGIN: { posture: 'exemptNonMutation' },
  USER_LOGOUT: { posture: 'exemptNonMutation' },
  CONNECTION_INTERRUPTED: { posture: 'exemptNonMutation' },
  DATA_EXPORTED: { posture: 'exemptNonMutation' },
  CLINICAL_DOCUMENT_EXPORTED: { posture: 'exemptNonMutation' },
  CLINICAL_DOCUMENT_PRINTED: { posture: 'exemptNonMutation' },
  SYSTEM_ERROR: { posture: 'exemptNonMutation' },
} as const satisfies Record<AuditAction, AuditPosture>;

const ROOT = process.cwd();
const eslint = new ESLint({ cwd: ROOT });

describe('clinical mutation audit policy', () => {
  it('links every failClosed action to an existing test and every serverSideEnforced action to an existing emitter', () => {
    for (const [action, entry] of Object.entries(CLINICAL_MUTATION_AUDIT_POLICY)) {
      if (entry.posture === 'failClosed') {
        expect(fs.existsSync(path.join(ROOT, entry.test)), `${action} -> ${entry.test}`).toBe(true);
      } else if (entry.posture === 'serverSideEnforced') {
        expect(fs.existsSync(path.join(ROOT, entry.emitter)), `${action} -> ${entry.emitter}`).toBe(
          true
        );
      } else if (entry.posture === 'bestEffortObservable') {
        expect(entry.justification.trim().length, action).toBeGreaterThanOrEqual(12);
      }
    }
  });

  it('rejects discarded executeWriteAuditEvent outcomes via ESLint while allowing captured outcomes', async () => {
    const lint = async (code: string) => {
      const [res] = await eslint.lintText(code, {
        filePath: path.join(ROOT, 'src/services/auditProbe.ts'),
      });
      return res.messages.filter(m => m.ruleId === 'hhr/no-discarded-audit-outcome');
    };

    for (const bad of [
      'export async function f() { await executeWriteAuditEvent({}); }',
      'export function f() { void executeWriteAuditEvent({}); }',
      'export function f() { executeWriteAuditEvent({}); }',
      'export async function f() { (await executeWriteAuditEvent({}))!; }',
    ]) {
      expect(await lint(bad), bad).toHaveLength(1);
    }

    for (const good of [
      'export async function f() { const out = await executeWriteAuditEvent({}); return out; }',
      'export function f() { return executeWriteAuditEvent({}); }',
    ]) {
      expect(await lint(good), good).toEqual([]);
    }
  });
});
