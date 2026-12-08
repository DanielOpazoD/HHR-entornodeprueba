import type { UpcChecklistRecord } from '@/domain/upc/upcContracts';
import { createBedManagementActions } from '@/hooks/useBedManagement';
import { bedManagementReducer } from '@/hooks/useBedManagementReducer';
import { DataFactory } from '@/tests/factories/DataFactory';
import { BedType } from '@/types/domain/beds';
import { describe, expect, it, vi } from 'vitest';

describe('useBedManagementActionCreators', () => {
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
        await expect(
          actions[action]('R1', { upcChecklist: evaluation, isUPC: false })
        ).resolves.toBe(false);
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
});

describe('useBedManagementReducer.bed-state', () => {
  describe('bedManagementReducer bed state controls', () => {
    it('does not produce a patch without a current daily record', () => {
      expect(bedManagementReducer(null, { type: 'CLEAR_ALL_BEDS' })).toBeNull();
    });
    it('creates a provisional clinical crib using the mother label fallback', () => {
      const record = DataFactory.createMockDailyRecord('2026-04-12');
      record.beds.R1 = DataFactory.createMockPatient('R1', {
        firstName: 'Ana',
        lastName: 'Perez',
        secondLastName: 'Soto',
        patientName: 'Ana Perez Soto',
      });

      const patch = bedManagementReducer(record, {
        type: 'CREATE_CLINICAL_CRIB',
        bedId: 'R1',
      });

      expect(patch).toMatchObject({
        'beds.R1.clinicalCrib': expect.objectContaining({
          bedMode: 'Cuna',
          identityStatus: 'provisional',
          patientName: 'RN de Ana Perez Soto',
          documentType: 'RUT',
          clinicalEpisodeId: expect.stringMatching(/^ep_/),
        }),
        'beds.R1.hasCompanionCrib': false,
      });
    });

    it('toggles blocked bed state preserving the provided reason only while blocked', () => {
      const record = DataFactory.createMockDailyRecord('2026-04-12');

      const blockedPatch = bedManagementReducer(record, {
        type: 'TOGGLE_BLOCK_BED',
        bedId: 'R1',
        reason: 'Aislamiento',
      });

      expect(blockedPatch).toMatchObject({
        'beds.R1.isBlocked': true,
        'beds.R1.blockedReason': 'Aislamiento',
      });
    });

    it('toggles bed type overrides between UTI and UCI', () => {
      const record = DataFactory.createMockDailyRecord('2026-04-12');

      const patch = bedManagementReducer(record, {
        type: 'TOGGLE_BED_TYPE',
        bedId: 'R1',
      });

      expect(patch).toHaveProperty('bedTypeOverrides.R1');
      // El servidor exige acompañante UPC en la MISMA escritura: sin él, el
      // toggle manual era rechazado bajo la valla (bug latente confirmado 01-09).
      expect(patch).toHaveProperty('beds.R1.isUPC');
    });

    it('forces the bed type to UCI when the patient is classified as UPC_UCI', () => {
      const record = DataFactory.createMockDailyRecord('2026-04-12');

      const patch = bedManagementReducer(record, {
        type: 'UPDATE_PATIENT_MULTIPLE',
        bedId: 'R1',
        fields: {
          isUPC: true,
          upcChecklist: {
            uciCriteria: ['uci_vmi'],
            utiCriteria: ['uti_mon_cardiaca'],
            classification: 'UPC_UCI',
            evaluatedAt: '2026-04-18T00:00:00Z',
          },
        },
      });

      expect(patch).toMatchObject({
        'beds.R1.isUPC': true,
        'beds.R1.upcChecklist': expect.objectContaining({
          classification: 'UPC_UCI',
        }),
        'bedTypeOverrides.R1': BedType.UCI,
      });
    });

    it('un upcChecklist sin cambios (reenvío de paciente completo) no inyecta bedTypeOverrides', () => {
      // Regresión del guardado de Datos Demográficos: el parche estructural
      // reenviaba el paciente completo (upcChecklist incluido, sin cambios) y la
      // inyección de bedTypeOverrides (autoridad clínica) hacía rechazar TODO el
      // guardado por la separación de autoridades.
      const record = DataFactory.createMockDailyRecord('2026-04-12');
      const checklist = {
        uciCriteria: ['uci_vmi'],
        utiCriteria: [],
        classification: 'UPC_UCI' as const,
        evaluatedAt: '2026-04-18T00:00:00Z',
      };
      record.beds.R1 = { ...record.beds.R1, isUPC: true, upcChecklist: checklist };

      const patch = bedManagementReducer(record, {
        type: 'UPDATE_PATIENT_MULTIPLE',
        bedId: 'R1',
        fields: {
          firstName: 'Ana Patricia',
          secondLastName: 'Arriagada Prueba',
          upcChecklist: checklist,
        },
      });

      expect(patch).toMatchObject({ 'beds.R1.firstName': 'Ana Patricia' });
      expect(patch).not.toHaveProperty('bedTypeOverrides.R1');
    });

    it('returns the bed type override to default UTI when UCI criteria are removed', () => {
      const record = DataFactory.createMockDailyRecord('2026-04-12');
      record.bedTypeOverrides = { R1: BedType.UCI };
      record.beds.R1 = DataFactory.createMockPatient('R1', {
        isUPC: true,
        upcChecklist: {
          uciCriteria: ['uci_vmi'],
          utiCriteria: ['uti_mon_cardiaca'],
          classification: 'UPC_UCI',
          evaluatedAt: '2026-04-18T00:00:00Z',
        },
      });

      const patch = bedManagementReducer(record, {
        type: 'UPDATE_PATIENT_MULTIPLE',
        bedId: 'R1',
        fields: {
          isUPC: true,
          upcChecklist: {
            uciCriteria: [],
            utiCriteria: ['uti_mon_cardiaca'],
            classification: 'UPC_UTI',
            evaluatedAt: '2026-04-18T00:05:00Z',
          },
        },
      });

      expect(patch).toMatchObject({
        'beds.R1.upcChecklist': expect.objectContaining({
          classification: 'UPC_UTI',
        }),
        'bedTypeOverrides.R1': undefined,
      });
    });

    it('preserves UPC state and bed type override when correcting identity on an occupied bed', () => {
      const record = DataFactory.createMockDailyRecord('2026-05-09');
      record.bedTypeOverrides = { R1: BedType.UCI };
      record.beds.R1 = DataFactory.createMockPatient('R1', {
        patientName: 'Paciente previo',
        rut: '11.111.111-1',
        isUPC: true,
        upcChecklist: {
          uciCriteria: ['uci_vmi'],
          utiCriteria: [],
          classification: 'UPC_UCI',
          evaluatedAt: '2026-05-08T00:00:00Z',
        },
      });

      const patch = bedManagementReducer(record, {
        type: 'UPDATE_PATIENT_MULTIPLE',
        bedId: 'R1',
        fields: {
          patientName: 'Paciente corregido',
          rut: '22.222.222-2',
        },
      });

      expect(patch).toEqual({
        'beds.R1.patientName': 'Paciente corregido',
        'beds.R1.rut': '22.222.222-2',
        'beds.R1.documentManualOverride': true,
      });
      expect(patch).not.toHaveProperty('beds.R1.isUPC');
      expect(patch).not.toHaveProperty('beds.R1.upcChecklist');
      expect(patch).not.toHaveProperty('bedTypeOverrides.R1');
    });

    it('updates multiple clinical crib fields in a single patch', () => {
      const record = DataFactory.createMockDailyRecord('2026-04-12');

      const patch = bedManagementReducer(record, {
        type: 'UPDATE_CLINICAL_CRIB_MULTIPLE',
        bedId: 'R1',
        fields: {
          patientName: 'RN Temporal',
          pathology: 'Observación',
        },
      });

      expect(patch).toEqual({
        'beds.R1.clinicalCrib.patientName': 'RN Temporal',
        'beds.R1.clinicalCrib.pathology': 'Observación',
        'beds.R1.clinicalCrib.diagnosisManualOverride': true,
        'beds.R1.clinicalCrib.diagnosisManualOverrideBase': { pathology: '' },
      });
    });

    it('en una cuna existente solo emite los campos que realmente cambian (diff, Fase 2)', () => {
      const record = DataFactory.createMockDailyRecord('2026-04-12');
      record.beds.R1.clinicalCrib = {
        ...DataFactory.createMockPatient('R1', {
          patientName: 'RN Temporal',
          pathology: 'Observación',
        }),
        bedMode: 'Cuna',
      } as typeof record.beds.R1.clinicalCrib;

      // El modal demográfico reenvía el objeto completo: patientName idéntico se poda.
      const patch = bedManagementReducer(record, {
        type: 'UPDATE_CLINICAL_CRIB_MULTIPLE',
        bedId: 'R1',
        fields: { patientName: 'RN Temporal', pathology: 'Ictericia' },
      });
      expect(patch).toEqual({
        'beds.R1.clinicalCrib.pathology': 'Ictericia',
        'beds.R1.clinicalCrib.diagnosisManualOverride': true,
        'beds.R1.clinicalCrib.diagnosisManualOverrideBase': { pathology: 'Observación' },
      });

      // Todo idéntico → diff vacío (el dispatch lo corta sin escribir ni auditar).
      const noop = bedManagementReducer(record, {
        type: 'UPDATE_CLINICAL_CRIB_MULTIPLE',
        bedId: 'R1',
        fields: { patientName: 'RN Temporal', pathology: 'Observación' },
      });
      expect(noop).toEqual({});
    });

    it('updates blocked reason and single clinical crib fields through dedicated patches', () => {
      const record = DataFactory.createMockDailyRecord('2026-04-12');

      const blockedReasonPatch = bedManagementReducer(record, {
        type: 'UPDATE_BLOCKED_REASON',
        bedId: 'R1',
        reason: 'Mantenimiento',
      });
      const cribFieldPatch = bedManagementReducer(record, {
        type: 'UPDATE_CLINICAL_CRIB',
        bedId: 'R1',
        field: 'patientName',
        value: 'RN Ajustado',
      });

      expect(blockedReasonPatch).toEqual({
        'beds.R1.blockedReason': 'Mantenimiento',
      });
      expect(cribFieldPatch).toEqual({
        'beds.R1.clinicalCrib.patientName': 'RN Ajustado',
      });
    });
  });
});
