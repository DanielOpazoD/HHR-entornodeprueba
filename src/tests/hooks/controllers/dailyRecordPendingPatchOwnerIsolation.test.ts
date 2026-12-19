// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyPendingExplicitCensusPatch,
  clearPendingDailyRecordPatchesForTests,
  registerPendingDailyRecordPatch,
} from '@/hooks/controllers/dailyRecordPendingPatchController';
import { SESSION_OWNER_KEY } from '@/services/session/sessionOwnerKey';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import { DataFactory } from '@/tests/factories/DataFactory';

describe('dailyRecordPendingPatchController session owner isolation', () => {
  afterEach(() => {
    setSessionGeneration(null);
    clearPendingDailyRecordPatchesForTests();
    localStorage.clear();
  });

  it('stamps session scope on persisted patches and hides User A overlays when User B signs in', () => {
    const base = DataFactory.createMockDailyRecord('2026-04-10');
    base.beds.R1 = DataFactory.createMockPatient('R1', {
      patientName: 'Paciente Sintético',
      clinicalEpisodeId: 'ep-101',
      pathology: 'Diagnóstico base',
    });

    localStorage.setItem(SESSION_OWNER_KEY, 'user:nurse-a');
    setSessionGeneration('gen-a', 'user:nurse-a');
    registerPendingDailyRecordPatch(
      '2026-04-10',
      { 'beds.R1.pathology': 'Borrador enfermera A' },
      base
    );

    const seenByA = applyPendingExplicitCensusPatch('2026-04-10', base, base);
    expect(seenByA.beds.R1.pathology).toBe('Borrador enfermera A');

    // Simulate User B signing in on the same shared workstation even if localStorage cleanup failed.
    localStorage.setItem(SESSION_OWNER_KEY, 'user:nurse-b');
    setSessionGeneration('gen-b', 'user:nurse-b');
    const seenByB = applyPendingExplicitCensusPatch('2026-04-10', base, base);
    expect(seenByB.beds.R1.pathology).toBe('Diagnóstico base');
  });
});
