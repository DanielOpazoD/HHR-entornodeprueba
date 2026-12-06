import { describe, expect, it, vi } from 'vitest';
import { createBedManagementActions } from '@/hooks/useBedManagement';
import type { UpcChecklistRecord } from '@/domain/upc/upcContracts';

const evaluation: UpcChecklistRecord = {
  uciCriteria: [],
  utiCriteria: [],
  classification: null,
  evaluatedAt: '2026-09-04T10:00:00Z',
  evaluatedForDate: '2026-09-04',
  evaluatedBedId: 'R1',
  evaluatedBy: { uid: 'test', displayName: 'Cuenta de prueba' },
  responsibleNurse: { name: 'Enfermera de prueba', source: 'assigned' },
};

describe('useBedManagementActionCreators', () => {
  it.each(['updatePatientMultiple', 'updateClinicalCribMultiple'] as const)(
    '%s does not dispatch UPC without an awaitable confirmation',
    async action => {
      const dispatch = vi.fn();
      const actions = createBedManagementActions(dispatch);
      await expect(actions[action]('R1', { upcChecklist: evaluation, isUPC: false })).resolves.toBe(
        false
      );
      expect(dispatch).not.toHaveBeenCalled();
      // Preserve the existing non-UPC fire-and-forget path.
      await actions[action]('R1', { age: '40' });
      expect(dispatch).toHaveBeenCalledTimes(1);
    }
  );
  it.each(['updatePatientMultiple', 'updateClinicalCribMultiple'] as const)(
    '%s returns the actual pending UPC confirmation',
    async action => {
      let confirm!: (value: boolean) => void;
      const pending = new Promise<boolean>(resolve => {
        confirm = resolve;
      });
      const dispatch = vi.fn();
      const dispatchAndWait = vi.fn().mockReturnValue(pending);
      const actions = createBedManagementActions(dispatch, dispatchAndWait);
      const saving = actions[action]('R1', { upcChecklist: evaluation, isUPC: false });
      expect(saving).toBe(pending);
      expect(dispatch).not.toHaveBeenCalled();
      confirm(true);
      await expect(saving).resolves.toBe(true);
    }
  );
  it('should dispatch update and toggle actions with the expected payloads', () => {
    const dispatch = vi.fn();
    const actions = createBedManagementActions(dispatch);

    actions.updatePatient('R1', 'age', '52');
    actions.updateClinicalCrib('R1', 'create');
    actions.moveOrCopyPatient('copy', 'R1', 'R2');
    actions.toggleBlockBed('R1', 'Mantencion');

    expect(dispatch).toHaveBeenCalledTimes(4);
    expect(dispatch).toHaveBeenCalledWith({
      type: 'UPDATE_PATIENT',
      bedId: 'R1',
      field: 'age',
      value: '52',
    });
    expect(dispatch).toHaveBeenCalledWith({
      type: 'CREATE_CLINICAL_CRIB',
      bedId: 'R1',
    });
    expect(dispatch).toHaveBeenCalledWith({
      type: 'COPY_PATIENT',
      sourceBedId: 'R1',
      targetBedId: 'R2',
    });
    expect(dispatch).toHaveBeenCalledWith({
      type: 'TOGGLE_BLOCK_BED',
      bedId: 'R1',
      reason: 'Mantencion',
    });
  });

  it('should route remove clinical crib and move actions correctly', () => {
    const dispatch = vi.fn();
    const dispatchAndWait = vi.fn().mockResolvedValue(true);
    const actions = createBedManagementActions(dispatch, dispatchAndWait);
    const confirmedOccupant = { patientName: 'RN Uno', rut: '22.222.222-2' };

    actions.updateClinicalCrib(
      'R1',
      'remove',
      undefined,
      '2026-08-29T10:00:00.000Z',
      confirmedOccupant
    );
    actions.moveOrCopyPatient('move', 'R1', 'R2');

    expect(dispatchAndWait).toHaveBeenCalledWith({
      type: 'REMOVE_CLINICAL_CRIB',
      bedId: 'R1',
      confirmedLastUpdated: '2026-08-29T10:00:00.000Z',
      confirmedOccupant,
    });
    expect(dispatch).toHaveBeenCalledWith({
      type: 'MOVE_PATIENT',
      sourceBedId: 'R1',
      targetBedId: 'R2',
    });
  });

  it('preserves clinical crib removal for callers without an async dispatcher', () => {
    const dispatch = vi.fn();
    const actions = createBedManagementActions(dispatch);
    const confirmedOccupant = { patientName: 'RN Uno', rut: '22.222.222-2' };

    actions.updateClinicalCrib(
      'R1',
      'remove',
      undefined,
      '2026-08-29T10:00:00.000Z',
      confirmedOccupant
    );

    expect(dispatch).toHaveBeenCalledWith({
      type: 'REMOVE_CLINICAL_CRIB',
      bedId: 'R1',
      confirmedLastUpdated: '2026-08-29T10:00:00.000Z',
      confirmedOccupant,
    });
  });

  it('fails closed when definitive clear has no confirmed async dispatcher', async () => {
    const dispatch = vi.fn();
    const actions = createBedManagementActions(dispatch);

    const accepted = await actions.clearPatient('R1');

    expect(accepted).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('returns the confirmed result from the async clear dispatcher', async () => {
    const dispatch = vi.fn();
    const dispatchAndWait = vi.fn().mockResolvedValue(true);
    const actions = createBedManagementActions(dispatch, dispatchAndWait);

    const accepted = await actions.clearPatient('R1');

    expect(accepted).toBe(true);
    expect(dispatchAndWait).toHaveBeenCalledWith({ type: 'CLEAR_PATIENT', bedId: 'R1' });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('preserves the associated crib snapshot in a definitive parent-bed clear', async () => {
    const dispatch = vi.fn();
    const dispatchAndWait = vi.fn().mockResolvedValue(true);
    const actions = createBedManagementActions(dispatch, dispatchAndWait);
    const confirmedOccupant = { clinicalEpisodeId: 'parent-episode' };
    const confirmedAssociatedCrib = { clinicalEpisodeId: 'crib-episode' };

    await actions.clearPatient(
      'R1',
      '2026-08-29T10:00:00.000Z',
      confirmedOccupant,
      confirmedAssociatedCrib
    );

    expect(dispatchAndWait).toHaveBeenCalledWith({
      type: 'CLEAR_PATIENT',
      bedId: 'R1',
      confirmedLastUpdated: '2026-08-29T10:00:00.000Z',
      confirmedOccupant,
      confirmedAssociatedCrib,
    });
  });
});
