import { createDependencies } from './applyClinicalEnrichmentBatch.fixtures';
import type { RayenClinicalEnrichmentBatchPayload } from '@/features/rayen-import/bridge/rayenClinicalEnrichmentBatchClient';
import type { ClinicalFillPatchOperation } from '@/features/rayen-import/contracts/clinicalFillContracts';
import type { RayenCensusSnapshot } from '@/features/rayen-import/contracts/rayenSnapshot';
import { persistClinicalBatch } from '@/features/rayen-import/workflow/clinicalBatchPersistence';
import type { ClinicalFillCandidate } from '@/features/rayen-import/domain/clinicalFillCandidates';
import { createClinicalFormsAuthorizationRecovery } from '@/features/rayen-import/domain/clinicalFormsAuthorizationRecovery';
import { buildRayenSyncCoverage } from '@/features/rayen-import/workflow/rayenSyncHistory';
import { applyClinicalFillBatch } from '@/features/rayen-import/workflow/applyClinicalEnrichmentBatch';
import { classifyRayenWriteCause } from '@/features/rayen-import/observability/rayenSyncDiagnostics';
import { RayenSyncEventSchema } from '@/schemas/zod/dailyRecord';
import { asStoredDailyRecordShape } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { describe, expect, it, vi } from 'vitest';

describe('clinicalAuthorizationRecoveryGuards', () => {
  const denial = {
    forms: [],
    error: 'Las escalas no fueron autorizadas para el episodio de esta pestaña.',
  };
  const patient = (patch: Partial<PatientData> = {}): ClinicalFillCandidate => ({
    bedId: 'R1',
    clinicalCrib: false,
    patient: {
      patientName: 'Paciente sintético',
      rut: '12.345.678-5',
      clinicalEpisodeId: '142040',
      ...patch,
    } as PatientData,
  });
  const verified = () => [{ run: '123456785', encounterId: '142040', egreso: { id: '142040' } }];
  const setup = (candidates: ClinicalFillCandidate[] = [patient()]) => {
    const controller = new AbortController();
    const readForms = vi.fn(async () => ({ forms: [{ synthetic: true }] }));
    const verifyEpisode = vi.fn(async () => verified());
    const recovery = createClinicalFormsAuthorizationRecovery(candidates, controller.signal, {
      readForms,
      verifyEpisode,
    });
    recovery.observe('142040', denial);
    return { ...recovery, controller, readSource: readForms, verifyEpisode };
  };

  describe('clinical authorization recovery guards', () => {
    it.each(['E9876543', '9876543'])(
      'renews a known passport %s only through an exact live source episode and identifier',
      async run => {
        const refreshSnapshot = vi.fn(
          async () => ({ encounters: [{ encounterId: '142040', run }] }) as RayenCensusSnapshot
        );
        const readForms = vi.fn(async () => ({ forms: [{ synthetic: true }] }));
        const verifyEpisode = vi.fn();
        const recovery = createClinicalFormsAuthorizationRecovery(
          [patient({ rut: run, documentType: 'Pasaporte' })],
          new AbortController().signal,
          { readForms, verifyEpisode, refreshSnapshot }
        );
        recovery.observe('142040', denial);
        expect(await recovery.readForms('142040')).toEqual({ forms: [{ synthetic: true }] });
        expect(refreshSnapshot).toHaveBeenCalledTimes(1);
        expect(verifyEpisode).not.toHaveBeenCalled();
        expect(readForms).toHaveBeenCalledTimes(1);
      }
    );

    it.each(
      [
        [],
        [{ encounterId: '142040', run: 'F9876543' }],
        [{ encounterId: '142040', run: '9876543' }],
        [{ encounterId: '999999', run: 'E9876543' }],
        [
          { encounterId: '142040', run: 'E9876543' },
          { encounterId: '142040', run: 'E9876543' },
        ],
      ].map(encounters => ({ encounters }))
    )(
      'does not fall back to a RUN lookup for an absent or contradictory passport snapshot $encounters',
      async ({ encounters }) => {
        const refreshSnapshot = vi.fn(async () => ({ encounters }) as RayenCensusSnapshot);
        const readForms = vi.fn();
        const verifyEpisode = vi.fn();
        const recovery = createClinicalFormsAuthorizationRecovery(
          [patient({ rut: 'E9876543', documentType: 'Pasaporte' })],
          new AbortController().signal,
          { readForms, verifyEpisode, refreshSnapshot }
        );
        recovery.observe('142040', denial);
        expect(await recovery.readForms('142040')).toEqual(denial);
        expect(readForms).not.toHaveBeenCalled();
        expect(verifyEpisode).not.toHaveBeenCalled();
      }
    );

    it.each([
      {
        label: 'manually overridden passport differing from Eloísa RUN',
        patch: {
          documentType: 'Pasaporte' as const,
          rut: 'AB987654',
          documentManualOverride: true,
        },
        liveRun: '55.123.456-7',
      },
      {
        label: 'manually corrected valid RUT differing from provisional Eloísa RUN',
        patch: { documentType: 'RUT' as const, rut: '12.345.678-5', documentManualOverride: true },
        liveRun: '99999999',
      },
    ])('renews live authorization for $label', async ({ patch, liveRun }) => {
      const refreshSnapshot = vi.fn(
        async () =>
          ({ encounters: [{ encounterId: '142040', run: liveRun }] }) as RayenCensusSnapshot
      );
      const readForms = vi.fn(async () => ({ forms: [{ synthetic: true }] }));
      const verifyEpisode = vi.fn();
      const recovery = createClinicalFormsAuthorizationRecovery(
        [patient(patch)],
        new AbortController().signal,
        { readForms, verifyEpisode, refreshSnapshot }
      );
      recovery.observe('142040', denial);
      expect(await recovery.readForms('142040')).toEqual({ forms: [{ synthetic: true }] });
      expect(refreshSnapshot).toHaveBeenCalledTimes(1);
      expect(verifyEpisode).not.toHaveBeenCalled();
      expect(readForms).toHaveBeenCalledTimes(1);
    });

    it.each([
      {
        label: 'absent encounter in live snapshot',
        patch: {
          documentType: 'Pasaporte' as const,
          rut: 'AB987654',
          documentManualOverride: true,
        },
        encounters: [],
      },
      {
        label: 'duplicate live encounter',
        patch: {
          documentType: 'Pasaporte' as const,
          rut: 'AB987654',
          documentManualOverride: true,
        },
        encounters: [
          { encounterId: '142040', run: '551234567' },
          { encounterId: '142040', run: '551234567' },
        ],
      },
      {
        label: 'blank source identifier in live encounter',
        patch: {
          documentType: 'Pasaporte' as const,
          rut: 'AB987654',
          documentManualOverride: true,
        },
        encounters: [{ encounterId: '142040', run: '   ' }],
      },
      {
        label: 'provisional identity even with override flag',
        patch: {
          documentType: 'Pasaporte' as const,
          rut: 'AB987654',
          identityStatus: 'provisional' as const,
          documentManualOverride: true,
        },
        encounters: [{ encounterId: '142040', run: '551234567' }],
      },
    ])(
      'still refuses renewal under documentManualOverride when live evidence fails ($label)',
      async ({ patch, encounters }) => {
        const refreshSnapshot = vi.fn(async () => ({ encounters }) as RayenCensusSnapshot);
        const readForms = vi.fn();
        const verifyEpisode = vi.fn();
        const recovery = createClinicalFormsAuthorizationRecovery(
          [patient(patch)],
          new AbortController().signal,
          { readForms, verifyEpisode, refreshSnapshot }
        );
        recovery.observe('142040', denial);
        expect(await recovery.readForms('142040')).toEqual(denial);
        expect(readForms).not.toHaveBeenCalled();
        expect(verifyEpisode).not.toHaveBeenCalled();
      }
    );

    it('shares one fresh capture across different denied episodes', async () => {
      const refreshSnapshot = vi.fn(
        async () =>
          ({
            encounters: [
              { encounterId: '142040', run: '123456785' },
              { encounterId: '142041', run: '111111111' },
            ],
          }) as RayenCensusSnapshot
      );
      const readForms = vi.fn(async () => ({ forms: [] }));
      const verifyEpisode = vi.fn();
      const recovery = createClinicalFormsAuthorizationRecovery(
        [patient(), patient({ clinicalEpisodeId: '142041', rut: '11.111.111-1' })],
        new AbortController().signal,
        { readForms, verifyEpisode, refreshSnapshot }
      );
      for (const id of ['142040', '142041']) recovery.observe(id, denial);
      await Promise.all(['142040', '142041'].map(id => recovery.readForms(id)));
      expect(refreshSnapshot).toHaveBeenCalledTimes(1);
      expect(verifyEpisode).not.toHaveBeenCalled();
      expect(readForms).toHaveBeenCalledTimes(2);
    });

    it.each(['111111111', 'A123456785', '123A456785'])(
      'rejects contradictory or non-RUN source identity %s',
      async run => {
        const refreshSnapshot = vi.fn(
          async () => ({ encounters: [{ encounterId: '142040', run }] }) as RayenCensusSnapshot
        );
        const readForms = vi.fn();
        const verifyEpisode = vi.fn();
        const recovery = createClinicalFormsAuthorizationRecovery(
          [patient()],
          new AbortController().signal,
          { readForms, verifyEpisode, refreshSnapshot }
        );
        recovery.observe('142040', denial);
        expect(await recovery.readForms('142040')).toEqual(denial);
        expect(readForms).not.toHaveBeenCalled();
        expect(verifyEpisode).not.toHaveBeenCalled();
      }
    );

    it.each([
      [],
      [patient(), patient()],
      [patient({ clinicalEpisodeId: '999999' })],
      [patient({ rut: 'A123456785' })],
      [patient({ rut: '123A456785' })],
      [patient({ documentType: 'Pasaporte' })],
      [patient({ rut: '12.345.678-9' })],
      [patient({ identityStatus: 'provisional' })],
    ])('does not verify an unknown, ambiguous or invalid document', async (...candidates) => {
      const api = setup(candidates);
      expect(await api.readForms('142040')).toEqual(denial);
      expect(api.verifyEpisode).not.toHaveBeenCalled();
      expect(api.readSource).not.toHaveBeenCalled();
    });

    it.each([
      [{ run: '123456785', encounterId: '999999', egreso: { id: '999999' } }],
      [{ run: '111111111', encounterId: '142040', egreso: { id: '142040' } }],
      [{ run: '123456785', encounterId: '142040', egreso: { id: '999999' } }],
      [{ run: '123456785', encounterId: '142040', egreso: { id: '142040' }, error: 'Sin sesión' }],
    ])('preserves the denied source after a mismatching exact response', async (...results) => {
      const api = setup();
      api.verifyEpisode.mockResolvedValue(results);
      expect(await api.readForms('142040')).toEqual(denial);
      expect(api.readSource).not.toHaveBeenCalled();
    });

    it('coalesces renewal and does not infer a maternal identity from a bed', async () => {
      const api = setup();
      await Promise.all([api.readForms('142040'), api.readForms('142040')]);
      expect(api.verifyEpisode).toHaveBeenCalledTimes(1);
      expect(api.verifyEpisode).toHaveBeenCalledWith([
        { run: '12.345.678-5', encounterId: '142040' },
      ]);
    });

    it('uses an explicitly stored maternal RUN only to look up the exact RN episode', async () => {
      const api = setup([
        patient({ rut: '', identityStatus: 'provisional', neonatalMaternalRut: '12.345.678-5' }),
      ]);
      expect(await api.readForms('142040')).toEqual({ forms: [{ synthetic: true }] });
      expect(api.verifyEpisode).toHaveBeenCalledWith([
        { run: '12.345.678-5', encounterId: '142040' },
      ]);
    });

    it('does not renew ordinary source errors or expand the existing forms retry count', async () => {
      const api = setup();
      api.readSource.mockResolvedValue({ forms: [] });
      api.observe('999999', { forms: [], error: 'HTTP 403' });
      await api.readForms('999999');
      expect(api.verifyEpisode).not.toHaveBeenCalled();
    });

    it('does not start verification after cancellation', async () => {
      const api = setup();
      api.controller.abort();
      await expect(api.readForms('142040')).rejects.toMatchObject({ name: 'AbortError' });
      expect(api.verifyEpisode).not.toHaveBeenCalled();
    });

    it('does not read after cancellation during verification', async () => {
      const api = setup();
      api.verifyEpisode.mockImplementation(async () => {
        api.controller.abort();
        return verified();
      });
      await expect(api.readForms('142040')).rejects.toMatchObject({ name: 'AbortError' });
      expect(api.readSource).not.toHaveBeenCalled();
    });
  });
});

describe('clinicalBatchFieldConflictIsolation', () => {
  const BEDS = ['R1', 'R2', 'R3'] as const;

  const record = (heartRates: Record<string, number> = {}, revision = 1): DailyRecord =>
    asStoredDailyRecordShape({
      date: '2026-11-08',
      lastUpdated: `2026-11-08T10:00:0${revision}.000Z`,
      meta: { revision },
      beds: Object.fromEntries(
        BEDS.map((bedId, index) => [
          bedId,
          {
            bedId,
            patientName: `PACIENTE SINTÉTICO ${index + 1}`,
            rut: '12.345.678-5',
            clinicalEpisodeId: `episode-${index + 1}`,
            specialty: 'Otro',
            vitalSigns: { heartRate: heartRates[bedId] ?? 70 },
          },
        ])
      ),
      discharges: [],
      transfers: [],
      cma: [],
    });

  const operations: ClinicalFillPatchOperation[] = BEDS.map((bedId, index) => ({
    target: { censusDate: '2026-11-08', bedId, clinicalEpisodeId: `episode-${index + 1}` },
    patch: {
      [`beds.${bedId}.vitalSigns`]: { heartRate: 82 },
    } as ClinicalFillPatchOperation['patch'],
    clinicalFieldCount: 1,
  }));

  /** The real strategy, rebuild and payload; only the server read and the call are substituted. */
  const persistAgainst = async (
    current: DailyRecord,
    prepare?: (deps: ReturnType<typeof createDependencies>) => void
  ) => {
    const deps = createDependencies();
    deps.refreshRecord.mockResolvedValue(current);
    prepare?.(deps);
    const persistBatch = (batch: ClinicalFillPatchOperation[]) =>
      applyClinicalFillBatch({
        record: record(),
        runId: 'run-field-conflict',
        refreshRecord: deps.refreshRecord,
        operations: batch,
        invoke: deps.invoke,
        createMutationId: deps.createMutationId,
      });
    const result = await persistClinicalBatch({
      operations,
      persist: persistBatch,
      applyWithMetrics: operation => operation(),
      recordRetries: vi.fn(),
      recordPersistenceEvidence: vi.fn(),
      wait: vi.fn(async () => undefined),
    });
    const payloads = deps.invoke.mock.calls.map(
      ([payload]) => payload as RayenClinicalEnrichmentBatchPayload
    );
    return { result, payloads };
  };

  describe('clinical batch when one patient changed concurrently', () => {
    it('reports no updates when the server already has the three readings', async () => {
      const { result, payloads } = await persistAgainst(record({ R1: 82, R2: 82, R3: 82 }, 2));
      expect(payloads).toEqual([]);
      expect(result).toMatchObject({ patched: 0, errors: [] });
    });

    it('counts only the remaining change, excluding an identical reading and a conflict', async () => {
      const { result, payloads } = await persistAgainst(record({ R1: 82, R2: 75 }, 2));
      expect(payloads).toHaveLength(1);
      expect(payloads[0]!.patches.map(patch => patch.bedId)).toEqual(['R3']);
      expect(result.errors.map(error => error.bedId)).toEqual(['R2']);
      expect(result.patched).toBe(1);
    });

    it('writes the other patients and leaves only the changed one pending', async () => {
      // Someone saved a newer heart rate for the second patient after the run read its base.
      const current = record({ R2: 75 }, 2);

      const { result, payloads } = await persistAgainst(current);

      expect(payloads).toHaveLength(1);
      expect(payloads[0]!.patches.map(patch => patch.bedId).sort()).toEqual(['R1', 'R3']);
      expect(JSON.stringify(payloads[0])).not.toContain('episode-2');
      expect(result.patched).toBe(2);
      expect(result.errors).toEqual([
        expect.objectContaining({
          bedId: 'R2',
          clinicalEpisodeId: 'episode-2',
          source: 'patch',
          reason: 'write_failed',
          cause: 'batch_field_changed',
        }),
      ]);

      const coverage = buildRayenSyncCoverage(
        3,
        result.errors,
        '2026-11-08T18:09:00.000Z',
        current
      );
      expect(coverage.issues).toEqual([
        expect.objectContaining({
          bedId: 'R2',
          reason: 'write_failed',
          cause: 'batch_field_changed',
        }),
      ]);
    });

    it('leaves out a patient that changed between the write turn and the transaction', async () => {
      const changed = record({ R3: 75 }, 2);

      const { result, payloads } = await persistAgainst(record(), deps => {
        deps.invoke.mockRejectedValueOnce(
          Object.assign(new Error('revision_mismatch'), { code: 'functions/aborted' })
        );
        deps.refreshRecord.mockResolvedValueOnce(record()).mockResolvedValue(changed);
      });

      expect(payloads).toHaveLength(2);
      expect(payloads[1]!.patches.map(patch => patch.bedId).sort()).toEqual(['R1', 'R2']);
      expect(result.patched).toBe(2);
      expect(result.errors).toEqual([
        expect.objectContaining({ clinicalEpisodeId: 'episode-3', cause: 'batch_field_changed' }),
      ]);
    });

    it('writes nothing and keeps every patient pending when all of them changed', async () => {
      const { result, payloads } = await persistAgainst(record({ R1: 71, R2: 72, R3: 73 }, 2));

      expect(payloads).toEqual([]);
      expect(result.patched).toBe(0);
      expect(result.errors.map(error => [error.clinicalEpisodeId, error.cause])).toEqual([
        ['episode-1', 'batch_field_changed'],
        ['episode-2', 'batch_field_changed'],
        ['episode-3', 'batch_field_changed'],
      ]);
    });
  });
});

describe('clinicalBatchRefusalCause', () => {
  // The messages thrown by the guards that refuse a clinical batch before it reaches the server.
  const REFUSALS: Array<[string, string]> = [
    ['Un campo clínico cambió mientras se preparaba el lote.', 'batch_field_changed'],
    ['El episodio clínico cambió durante la persistencia del lote.', 'batch_episode_changed'],
    ['El lote clínico mezcla episodios distintos para una misma cama.', 'batch_bed_mixed'],
    [
      'El lote clínico excede una transacción atómica segura; los datos quedaron pendientes.',
      'batch_too_large',
    ],
    ['Una actualización clínica excede por sí sola el límite transaccional.', 'batch_too_large'],
    ['El CUDYR ya fue registrado durante la recuperación mensual.', 'batch_cudyr_changed'],
    ['El censo CUDYR está protegido.', 'batch_cudyr_changed'],
    [
      'La evidencia mensual no identifica inequívocamente este episodio y turno.',
      'batch_cudyr_changed',
    ],
    ['La sesión cambió.', 'session_changed'],
  ];

  describe('a clinical batch refused before reaching the server says which guard refused it', () => {
    it.each(REFUSALS)('«%s» → %s', (message, cause) => {
      expect(classifyRayenWriteCause(new Error(message))).toBe(cause);
    });

    it('keeps the network, server and unknown causes it had', () => {
      expect(classifyRayenWriteCause(new TypeError('Failed to fetch'))).toBe('source_unavailable');
      expect(classifyRayenWriteCause(new Error('deadline exceeded'))).toBe('source_timeout');
      expect(classifyRayenWriteCause(new Error('algo distinto'))).toBe('unexpected');
    });

    it('survives a reread of the synchronization history', () => {
      const issue = { bedId: 'R1', source: 'patch', reason: 'write_failed' };
      const parsed = RayenSyncEventSchema.safeParse({
        id: 'run-synthetic',
        by: 'synthetic',
        startedAt: '2026-11-07T06:38:14.739Z',
        status: 'partial',
        coverage: {
          total: 9,
          completed: 0,
          errors: 9,
          sourceErrors: 9,
          completedAt: '2026-11-07T06:39:11.063Z',
          issues: REFUSALS.map(([, cause]) => ({ ...issue, cause })),
        },
      });
      expect(parsed.success && parsed.data.coverage?.issues?.map(item => item.cause)).toEqual(
        REFUSALS.map(([, cause]) => cause)
      );
    });
  });
});
