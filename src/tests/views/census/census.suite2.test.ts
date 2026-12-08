import {
  buildDeleteCmaDialog,
  buildRestoreCmaDialog,
  CMA_INTERVENTION_TYPES,
  executeDeleteCmaController,
  executeUndoCmaController,
  NO_ORIGINAL_DATA_DIALOG,
} from '@/features/census/controllers/censusCmaController';
import {
  buildDischargeRowActions,
  DISCHARGES_TABLE_HEADERS,
  getDischargeStatusBadgeClassName,
} from '@/features/census/controllers/censusDischargesTableController';
import {
  CMA_TABLE_HEADERS,
  resolveCmaUndoButtonTitle,
} from '@/features/census/controllers/censusMovementTableHeaders';
import { buildUndoCmaPatch } from '@/features/census/controllers/cmaUndoPatchUseCase';
import {
  buildCopyUnlockDescription,
  formatCopyUnlockCountdown,
  resolveCreateDayCopyAvailability,
} from '@/hooks/controllers/createDayCopyAvailabilityController';
import { DataFactory } from '@/tests/factories/DataFactory';
import { describe, expect, it, vi } from 'vitest';

describe('censusCmaController', () => {
  describe('censusCmaController', () => {
    it('exposes stable intervention options', () => {
      expect(CMA_INTERVENTION_TYPES).toEqual([
        'Cirugía Mayor Ambulatoria',
        'Procedimiento Médico Ambulatorio',
      ]);
    });

    it('returns informational outcome when original data is missing', async () => {
      const item = DataFactory.createMockCMA({
        originalBedId: undefined,
        originalData: undefined,
      });
      const confirm = vi.fn().mockResolvedValue(true);

      const result = await executeUndoCmaController(item, {
        confirm,
        updatePatientMultiple: vi.fn(),
        deleteCMA: vi.fn(),
      });

      expect(result).toEqual({
        ok: true,
        value: { outcome: 'not_restorable' },
      });
      expect(confirm).toHaveBeenCalledWith(NO_ORIGINAL_DATA_DIALOG);
    });

    it('builds restore dialog with patient and bed data', () => {
      const item = DataFactory.createMockCMA({
        patientName: 'Paciente Uno',
        originalBedId: 'R2',
      });

      expect(buildRestoreCmaDialog(item)).toMatchObject({
        title: 'Deshacer Egreso CMA',
        message: '¿Restaurar a Paciente Uno a la cama R2?',
      });
    });

    it('builds delete dialog with patient identity and danger variant', () => {
      const item = DataFactory.createMockCMA({
        patientName: 'Paciente CMA',
      });

      expect(buildDeleteCmaDialog(item)).toMatchObject({
        title: 'Eliminar registro CMA',
        message: expect.stringContaining('Paciente CMA'),
        confirmText: 'Eliminar',
        cancelText: 'Cancelar',
        variant: 'danger',
      });
    });

    it('returns cancelled outcome when restore is rejected', async () => {
      const item = DataFactory.createMockCMA({
        originalBedId: 'R1',
        originalData: DataFactory.createMockPatient('R1'),
      });

      const updatePatientMultiple = vi.fn();
      const deleteCMA = vi.fn();
      const result = await executeUndoCmaController(item, {
        confirm: vi.fn().mockResolvedValue(false),
        updatePatientMultiple,
        deleteCMA,
      });

      expect(result).toEqual({
        ok: true,
        value: { outcome: 'cancelled' },
      });
      expect(updatePatientMultiple).not.toHaveBeenCalled();
      expect(deleteCMA).not.toHaveBeenCalled();
    });

    it('restores patient and deletes CMA entry when confirmed', async () => {
      const originalData = DataFactory.createMockPatient('R3', { patientName: 'Restaurado' });
      const item = DataFactory.createMockCMA({
        id: 'cma-1',
        originalBedId: 'R3',
        originalData,
      });

      const updatePatientMultiple = vi.fn();
      const deleteCMA = vi.fn();

      const result = await executeUndoCmaController(item, {
        confirm: vi.fn().mockResolvedValue(true),
        updatePatientMultiple,
        deleteCMA,
      });

      expect(result).toEqual({
        ok: true,
        value: { outcome: 'restored' },
      });
      expect(updatePatientMultiple).toHaveBeenCalledWith('R3', originalData);
      expect(deleteCMA).toHaveBeenCalledWith('cma-1');
    });

    it('uses the atomic CMA undo action when available', async () => {
      const item = DataFactory.createMockCMA({
        id: 'cma-atomic',
        originalBedId: 'R3',
        originalData: DataFactory.createMockPatient('R3', { patientName: 'Restaurado' }),
      });
      const undoCMA = vi.fn();
      const updatePatientMultiple = vi.fn();
      const deleteCMA = vi.fn();

      const result = await executeUndoCmaController(item, {
        confirm: vi.fn().mockResolvedValue(true),
        updatePatientMultiple,
        deleteCMA,
        undoCMA,
      });

      expect(result).toEqual({
        ok: true,
        value: { outcome: 'restored' },
      });
      expect(undoCMA).toHaveBeenCalledWith(item);
      expect(updatePatientMultiple).not.toHaveBeenCalled();
      expect(deleteCMA).not.toHaveBeenCalled();
    });

    it('builds an atomic patch to restore a CMA patient and remove restored movement echoes', () => {
      const originalData = DataFactory.createMockPatient('R3', {
        patientName: 'Restaurado',
        rut: '11.111.111-1',
      });
      const item = DataFactory.createMockCMA({
        id: 'cma-atomic',
        originalBedId: 'R3',
        patientName: 'Restaurado',
        rut: '11.111.111-1',
        originalData,
      });
      const record = DataFactory.createMockDailyRecord('2026-03-20', {
        beds: {
          R3: DataFactory.createMockPatient('R3', { patientName: '' }),
        },
        cma: [item],
        discharges: [
          {
            ...DataFactory.createMockDischarge({
              id: 'discharge-echo',
              bedId: 'R3',
              patientName: 'Restaurado',
              rut: '11.111.111-1',
            }),
          },
        ],
        transfers: [],
      });

      expect(buildUndoCmaPatch(record, item)).toEqual({
        'beds.R3': originalData,
        discharges: [
          expect.objectContaining({
            id: 'discharge-echo',
            deletedAt: expect.any(String),
          }),
        ],
        transfers: [],
        cma: [
          expect.objectContaining({
            id: 'cma-atomic',
            deletedAt: expect.any(String),
          }),
        ],
      });
    });

    it('refuses to build a CMA undo patch when the original bed is occupied or blocked', () => {
      const originalData = DataFactory.createMockPatient('R3', {
        patientName: 'Paciente A',
        clinicalEpisodeId: 'ep-a',
      });
      const item = DataFactory.createMockCMA({
        id: 'cma-guard',
        originalBedId: 'R3',
        patientName: 'Paciente A',
        originalData,
      });

      const occupiedRecord = DataFactory.createMockDailyRecord('2026-03-20', {
        beds: {
          R3: DataFactory.createMockPatient('R3', {
            patientName: 'Paciente B',
            clinicalEpisodeId: 'ep-b',
          }),
        },
        cma: [item],
      });
      expect(buildUndoCmaPatch(occupiedRecord, item)).toBeNull();

      const blockedRecord = DataFactory.createMockDailyRecord('2026-03-20', {
        beds: {
          R3: DataFactory.createMockPatient('R3', {
            patientName: '',
            isBlocked: true,
            blockedReason: 'Aislamiento',
          }),
        },
        cma: [item],
      });
      expect(buildUndoCmaPatch(blockedRecord, item)).toBeNull();
    });

    it('returns explicit error when confirm dialog rejects', async () => {
      const item = DataFactory.createMockCMA({
        originalBedId: 'R1',
        originalData: DataFactory.createMockPatient('R1'),
      });

      const result = await executeUndoCmaController(item, {
        confirm: vi.fn().mockRejectedValue(new Error('dialog failed')),
        updatePatientMultiple: vi.fn(),
        deleteCMA: vi.fn(),
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('CONFIRMATION_FAILED');
      }
    });

    it('does not delete CMA entry when delete confirmation is rejected', async () => {
      const item = DataFactory.createMockCMA({ id: 'cma-delete-1' });
      const deleteCMA = vi.fn();

      const result = await executeDeleteCmaController(item, {
        confirm: vi.fn().mockResolvedValue(false),
        deleteCMA,
      });

      expect(result).toEqual({
        ok: true,
        value: { outcome: 'cancelled' },
      });
      expect(deleteCMA).not.toHaveBeenCalled();
    });

    it('deletes CMA entry only when delete confirmation is accepted', async () => {
      const item = DataFactory.createMockCMA({ id: 'cma-delete-2' });
      const confirm = vi.fn().mockResolvedValue(true);
      const deleteCMA = vi.fn();

      const result = await executeDeleteCmaController(item, {
        confirm,
        deleteCMA,
      });

      expect(result).toEqual({
        ok: true,
        value: { outcome: 'deleted' },
      });
      expect(confirm).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Eliminar registro CMA',
          confirmText: 'Eliminar',
          variant: 'danger',
        })
      );
      expect(deleteCMA).toHaveBeenCalledWith('cma-delete-2');
    });
  });
});

describe('censusCmaTableController', () => {
  describe('censusCmaTableController', () => {
    it('defines expected cma table headers', () => {
      expect(CMA_TABLE_HEADERS.map(header => header.label)).toEqual([
        'Cama',
        'Tipo Intervención',
        'Paciente',
        'Diagnóstico',
        'Fecha',
        'Acciones',
      ]);
    });

    it('builds undo title depending on original bed presence', () => {
      expect(resolveCmaUndoButtonTitle({ originalBedId: 'R1' })).toBe(
        'Deshacer: Restaurar paciente a la cama'
      );
      expect(resolveCmaUndoButtonTitle({ originalBedId: undefined })).toBe(
        'Deshacer (sin datos originales)'
      );
    });
  });
});

describe('censusCreateDayAvailabilityController', () => {
  describe('createDayCopyAvailabilityController', () => {
    it('locks copy-from-previous before 08:00 when the selected date is today', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-03-03T07:30:00-05:00'));

      const availability = resolveCreateDayCopyAvailability('2026-03-03', new Date());

      expect(availability.isCopyLocked).toBe(true);
      expect(availability.countdownLabel).toBe('00:30:00');

      vi.useRealTimers();
    });

    it('unlocks copy-from-previous from 08:00 onward on the same day', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-03-03T08:00:00-05:00'));

      const availability = resolveCreateDayCopyAvailability('2026-03-03', new Date());

      expect(availability.isCopyLocked).toBe(false);
      expect(availability.countdownLabel).toBeNull();

      vi.useRealTimers();
    });

    it('does not lock copy-from-previous for dates that are not today', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-03-03T06:00:00-05:00'));

      const availability = resolveCreateDayCopyAvailability('2026-03-02', new Date());

      expect(availability.isCopyLocked).toBe(false);
      expect(availability.countdownLabel).toBeNull();
      expect(availability.isTargetToday).toBe(false);

      vi.useRealTimers();
    });

    it('locks copy-from-previous for tomorrow until 08:00 of the selected day', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-03-03T08:00:00-05:00'));

      const availability = resolveCreateDayCopyAvailability('2026-03-04', new Date());

      expect(availability.isCopyLocked).toBe(true);
      expect(availability.countdownLabel).toBe('24:00:00');
      expect(availability.isTargetToday).toBe(false);

      vi.useRealTimers();
    });

    it('waits for 08:00 in Rapa Nui even when a mainland device already shows a later hour', () => {
      // 08:30 in Santiago is 06:30 at the hospital: the night shift has not handed over yet.
      const availability = resolveCreateDayCopyAvailability(
        '2026-03-03',
        new Date('2026-03-03T08:30:00-03:00')
      );

      expect(availability.isCopyLocked).toBe(true);
      expect(availability.countdownLabel).toBe('01:30:00');
      expect(availability.unlockAt?.toISOString()).toBe('2026-03-03T13:00:00.000Z');
    });

    it('keeps the hospital date as today after mainland midnight', () => {
      // 23:30 at the hospital is already 01:30 of the next day in Santiago.
      const lateEvening = new Date('2026-03-03T23:30:00-05:00');

      expect(resolveCreateDayCopyAvailability('2026-03-03', lateEvening)).toMatchObject({
        isTargetToday: true,
        isCopyLocked: false,
      });
      expect(resolveCreateDayCopyAvailability('2026-03-04', lateEvening)).toMatchObject({
        isTargetToday: false,
        isCopyLocked: true,
        countdownLabel: '08:30:00',
      });
    });

    it.each(['2026-11-21', '2026-12-25'])(
      'waits for night handoff on %s until 09:00 in Rapa Nui',
      date => {
        const beforeClose = new Date(date + 'T08:59:00-05:00');
        expect(resolveCreateDayCopyAvailability(date, beforeClose).countdownLabel).toBe('00:01:00');
        expect(buildCopyUnlockDescription(date, beforeClose)).toContain('09:00');
        const dayShift = new Date(date + 'T09:00:00-05:00');
        expect(resolveCreateDayCopyAvailability(date, dayShift).isCopyLocked).toBe(false);
      }
    );

    it('formats countdown in hh:mm:ss', () => {
      expect(formatCopyUnlockCountdown(3723000)).toBe('01:02:03');
    });
  });
});

describe('censusDischargesTableController', () => {
  describe('censusDischargesTableController', () => {
    it('defines stable table headers for discharges section', () => {
      expect(DISCHARGES_TABLE_HEADERS.map(header => header.label)).toEqual([
        'Cama',
        'Paciente',
        'Diagnóstico',
        'Tipo Alta',
        'Estado',
        'Fecha',
        'Acciones',
      ]);
    });

    it('maps discharge status to badge classes', () => {
      expect(getDischargeStatusBadgeClassName('Fallecido')).toBe('bg-black text-white');
      expect(getDischargeStatusBadgeClassName('Vivo')).toBe('bg-green-100 text-green-700');
    });

    it('builds row action descriptors that invoke typed handlers', () => {
      const discharge = DataFactory.createMockDischarge({
        id: 'd-2',
        status: 'Vivo',
        dischargeType: 'Domicilio (Habitual)',
      });
      let undoCalledWith = '';
      let viewedId = '';
      let editedId = '';
      let deleteCalledWith = '';
      let convertedId = '';
      let convertedTransferId = '';
      let hospitalizationReportsId = '';

      const actions = buildDischargeRowActions(discharge, {
        undoDischarge: id => {
          undoCalledWith = id;
        },
        editDischarge: entry => {
          editedId = entry.id;
        },
        viewClinicalDocuments: entry => {
          viewedId = entry.id;
        },
        openHospitalizationReports: entry => {
          hospitalizationReportsId = entry.id;
        },
        deleteDischarge: id => {
          deleteCalledWith = id;
        },
        convertDischargeToCma: id => {
          convertedId = id;
        },
        convertDischargeToTransfer: id => {
          convertedTransferId = id;
        },
      });
      expect(actions.map(action => action.kind)).toEqual([
        'undo',
        'viewDocuments',
        'hospitalizationReports',
        'edit',
        'convert',
        'convert',
        'delete',
      ]);
      expect(actions.map(action => action.title)).toContain('Convertir a traslado');
      expect(actions.map(action => action.title)).toContain('Convertir a CMA');

      actions[0].onClick();
      actions[1].onClick();
      actions[2].onClick();
      actions[3].onClick();
      actions[4].onClick();
      actions[5].onClick();
      actions[6].onClick();

      expect(undoCalledWith).toBe('d-2');
      expect(viewedId).toBe('d-2');
      expect(hospitalizationReportsId).toBe('d-2');
      expect(editedId).toBe('d-2');
      expect(deleteCalledWith).toBe('d-2');
      expect(convertedId).toBe('d-2');
      expect(convertedTransferId).toBe('d-2');
    });

    it('does not expose CMA conversion for non-home discharges', () => {
      const actions = buildDischargeRowActions(
        DataFactory.createMockDischarge({ id: 'd-fuga', status: 'Vivo', dischargeType: 'Fuga' }),
        {
          undoDischarge: () => undefined,
          editDischarge: () => undefined,
          viewClinicalDocuments: () => undefined,
          openHospitalizationReports: () => undefined,
          deleteDischarge: () => undefined,
          convertDischargeToCma: () => undefined,
        }
      );

      expect(actions.map(action => action.kind)).toEqual([
        'undo',
        'viewDocuments',
        'hospitalizationReports',
        'edit',
        'delete',
      ]);
    });

    it('does not expose hospitalization reports when a legacy discharge has no RUT', () => {
      const discharge = DataFactory.createMockDischarge({ rut: undefined as unknown as string });
      const actions = buildDischargeRowActions(discharge, {
        undoDischarge: () => undefined,
        editDischarge: () => undefined,
        viewClinicalDocuments: () => undefined,
        openHospitalizationReports: () => undefined,
        deleteDischarge: () => undefined,
        convertDischargeToCma: () => undefined,
      });

      expect(actions.map(action => action.kind)).not.toContain('hospitalizationReports');
    });
  });

  describe('hospitalization report action identity', () => {
    it.each([
      ['123456785', true],
      ['12.345.678-5', true],
      ['12345678-5', true],
      [' 12.345.678-5 ', true],
      ['12 345 678 5', true],
      ['1234567k', true],
      ['1.234.567-k', true],
      ['1.234.567-K', true],
      ['1234560', true],
      ['12.345.678-0', true],
      ['1234567890', false],
      ['123456', false],
      ['1-9', false],
      ['', false],
      ['---', false],
      ['K', false],
      ['P123456785', false],
      ['12A3456785', false],
      ['K123456785', false],
      ['12345678KK', false],
      ['Ñ123456785', false],
    ])('offers reports only for a RUN-shaped document: %s', (rut, offered) => {
      for (const clinicalEpisodeId of [undefined, '900001']) {
        const discharge = DataFactory.createMockDischarge({ rut: String(rut), clinicalEpisodeId });
        let opened;
        const actions = buildDischargeRowActions(discharge, {
          undoDischarge: () => undefined,
          editDischarge: () => undefined,
          viewClinicalDocuments: () => undefined,
          deleteDischarge: () => undefined,
          convertDischargeToCma: () => undefined,
          openHospitalizationReports: entry => {
            opened = entry;
          },
        });
        const action = actions.find(entry => entry.kind === 'hospitalizationReports');
        expect(Boolean(action)).toBe(offered);
        if (offered) {
          action?.onClick();
          expect(opened).toBe(discharge);
        }
      }
    });
  });
});
