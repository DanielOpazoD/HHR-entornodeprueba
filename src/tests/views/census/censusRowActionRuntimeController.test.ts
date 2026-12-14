import { describe, expect, it, vi } from 'vitest';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { StabilityRules } from '@/hooks/useStabilityRules';
import { executeRowActionController } from '@/features/census/controllers/censusRowActionRuntimeController';

const unlockedRules: StabilityRules = {
  isDateLocked: false,
  isDayShiftLocked: false,
  isNightShiftLocked: false,
  canEditField: () => true,
  canPerformActions: true,
};

const setup = () => ({
  bedId: 'R1',
  patient: DataFactory.createMockPatient('R1', {
    patientName: 'Paciente 1',
    clinicalEpisodeId: '900200',
  }),
  stabilityRules: unlockedRules,
  confirm: vi.fn().mockResolvedValue(true),
  actions: {
    clearPatient: vi.fn().mockResolvedValue(true),
    addCMA: vi.fn(),
    markInvalidEpisode: vi.fn().mockResolvedValue(undefined),
    cleanInvalidEpisodePreviousDay: vi.fn().mockResolvedValue(null),
    setMovement: vi.fn(),
    openDischarge: vi.fn(),
    openTransfer: vi.fn(),
  },
});

describe('censusRowActionRuntimeController', () => {
  it.each(['clear', 'transfer', 'invalid'] as const)(
    'blocks %s before any confirmation or effect',
    async action => {
      const input = setup();
      const result = await executeRowActionController({
        ...input,
        action,
        stabilityRules: {
          ...unlockedRules,
          canPerformActions: false,
          lockReason: 'Registro cerrado',
        },
      });
      expect(result).toEqual({
        ok: false,
        error: { code: 'ACTIONS_LOCKED', message: 'Registro cerrado' },
      });
      expect(input.confirm).not.toHaveBeenCalled();
      for (const effect of Object.values(input.actions)) expect(effect).not.toHaveBeenCalled();
    }
  );

  it('does not mark the episode when invalidation is cancelled', async () => {
    const input = setup();
    input.confirm.mockResolvedValue(false);
    expect(await executeRowActionController({ ...input, action: 'invalid' })).toEqual({
      ok: true,
      value: { applied: false },
    });
    expect(input.actions.markInvalidEpisode).not.toHaveBeenCalled();
    expect(input.actions.cleanInvalidEpisodePreviousDay).not.toHaveBeenCalled();
  });

  it.each(['2026-03-06T10:00:00.000Z', undefined])(
    'passes the confirmed occupant with version %s',
    async confirmedLastUpdated => {
      const input = setup();
      input.patient.clinicalEpisodeId = undefined;
      const result = await executeRowActionController({
        ...input,
        action: 'clear',
        confirmedLastUpdated,
      });
      expect(result).toEqual({ ok: true, value: { applied: true } });
      expect(input.confirm).toHaveBeenCalledWith({
        title: 'Limpiar cama',
        message: '¿Está seguro de limpiar los datos de esta cama?',
        confirmText: 'Sí, limpiar',
        variant: 'warning',
      });
      expect(input.actions.clearPatient).toHaveBeenCalledWith(
        'R1',
        confirmedLastUpdated,
        expect.objectContaining({
          patientName: 'Paciente 1',
          rut: '12345678-9',
          admissionDate: '2026-01-01',
        }),
        null
      );
    }
  );

  it('captures both identities when the associated crib is present', async () => {
    const input = setup();
    input.patient.clinicalCrib = DataFactory.createMockPatient('R1', {
      bedMode: 'Cuna',
      patientName: 'RN Uno',
      rut: '22.222.222-2',
      clinicalEpisodeId: 'crib-episode',
    });
    const confirmedLastUpdated = '2026-03-06T10:00:00.000Z';
    await executeRowActionController({ ...input, action: 'clear', confirmedLastUpdated });
    expect(input.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        message: '¿Está seguro de limpiar los datos de esta cama y de su cuna asociada?',
      })
    );
    expect(input.actions.clearPatient).toHaveBeenCalledWith(
      'R1',
      confirmedLastUpdated,
      expect.objectContaining({ clinicalEpisodeId: '900200' }),
      expect.objectContaining({
        clinicalEpisodeId: 'crib-episode',
        patientName: 'RN Uno',
        rut: '22.222.222-2',
      })
    );
  });

  it('protects the unidentified crib when the version is missing', async () => {
    const input = setup();
    input.patient.clinicalCrib = DataFactory.createMockPatient('R1', {
      bedMode: 'Cuna',
      clinicalEpisodeId: ' ',
      rut: '',
      patientName: '  ',
    });
    expect(await executeRowActionController({ ...input, action: 'clear' })).toMatchObject({
      ok: false,
      error: { code: 'PERSISTENCE_FAILED', message: expect.stringContaining('Recargue el censo') },
    });
    expect(input.actions.clearPatient).not.toHaveBeenCalled();
  });

  it.each([
    [
      'clear',
      'No fue posible confirmar la limpieza de la cama. Los datos vigentes se conservaron.',
    ],
    ['invalid', 'Usa «Limpiar»'],
  ] as const)(
    'reports a failed clear for %s without touching the previous day',
    async (action, message) => {
      const input = setup();
      input.actions.clearPatient.mockResolvedValue(false);
      expect(await executeRowActionController({ ...input, action })).toMatchObject({
        ok: false,
        error: { code: 'PERSISTENCE_FAILED', message: expect.stringContaining(message) },
      });
      expect(input.actions.cleanInvalidEpisodePreviousDay).not.toHaveBeenCalled();
    }
  );

  it('requires a patient before confirming CMA', async () => {
    const input = setup();
    input.patient.patientName = '';
    expect(await executeRowActionController({ ...input, action: 'cma' })).toMatchObject({
      ok: false,
      error: { code: 'PATIENT_NAME_REQUIRED' },
    });
    expect(input.confirm).not.toHaveBeenCalled();
    expect(input.actions.addCMA).not.toHaveBeenCalled();
  });

  it('applies CMA atomically', async () => {
    const input = setup();
    expect(await executeRowActionController({ ...input, action: 'cma' })).toEqual({
      ok: true,
      value: { applied: true },
    });
    expect(input.actions.addCMA).toHaveBeenCalledOnce();
    expect(input.actions.clearPatient).not.toHaveBeenCalled();
  });

  it('marks the invalid episode before clearing and only then checks the previous day', async () => {
    const input = setup();
    const { markInvalidEpisode, clearPatient, cleanInvalidEpisodePreviousDay } = input.actions;
    const confirmedLastUpdated = '2026-11-05T16:00:00.000Z';
    expect(
      await executeRowActionController({ ...input, action: 'invalid', confirmedLastUpdated })
    ).toEqual({ ok: true, value: { applied: true } });
    expect(input.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Paciente no válido', variant: 'danger' })
    );
    expect(markInvalidEpisode).toHaveBeenCalledWith({ clinicalEpisodeId: '900200', bedId: 'R1' });
    expect(clearPatient).toHaveBeenCalledWith(
      'R1',
      confirmedLastUpdated,
      expect.objectContaining({ clinicalEpisodeId: '900200' }),
      null
    );
    expect(markInvalidEpisode).toHaveBeenCalledBefore(clearPatient);
    expect(clearPatient).toHaveBeenCalledBefore(cleanInvalidEpisodePreviousDay);
  });

  it('preserves the bed if the mark cannot be saved', async () => {
    const input = setup();
    input.actions.markInvalidEpisode.mockRejectedValue(new Error('offline'));
    expect(await executeRowActionController({ ...input, action: 'invalid' })).toMatchObject({
      ok: false,
      error: { code: 'PERSISTENCE_FAILED', message: expect.stringContaining('No se eliminó nada') },
    });
    expect(input.actions.clearPatient).not.toHaveBeenCalled();
    expect(input.actions.cleanInvalidEpisodePreviousDay).not.toHaveBeenCalled();
  });

  it('reports pending work for a signed day', async () => {
    const input = setup();
    const message = 'El 04-11-2026 está firmado y no se modificó.';
    input.actions.cleanInvalidEpisodePreviousDay.mockResolvedValue(message);
    expect(await executeRowActionController({ ...input, action: 'invalid' })).toEqual({
      ok: false,
      error: { code: 'PREVIOUS_DAY_PENDING', message },
    });
    expect(input.actions.clearPatient).toHaveBeenCalledOnce();
    expect(input.actions.cleanInvalidEpisodePreviousDay).toHaveBeenCalledWith('900200');
  });

  it.each([
    [{ clinicalEpisodeId: '' }, 'EPISODE_REQUIRED'],
    [{ clinicalEpisodeId: 'legacy_ep_l0nbd' }, 'EPISODE_REQUIRED'],
    [
      { clinicalCrib: DataFactory.createMockPatient('R1', { patientName: 'RN' }) },
      'CLINICAL_CRIB_ATTACHED',
    ],
  ] as const)('refuses ambiguous episodes or an attached crib (case %#)', async (patch, code) => {
    const input = setup();
    expect(
      await executeRowActionController({
        ...input,
        action: 'invalid',
        patient: { ...input.patient, ...patch },
      })
    ).toMatchObject({ ok: false, error: { code } });
    expect(input.confirm).not.toHaveBeenCalled();
    expect(input.actions.markInvalidEpisode).not.toHaveBeenCalled();
    expect(input.actions.clearPatient).not.toHaveBeenCalled();
  });
});
