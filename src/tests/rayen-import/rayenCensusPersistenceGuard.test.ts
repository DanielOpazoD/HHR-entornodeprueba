import { describe, expect, it } from 'vitest';
import { buildStructuralReviewEvidence } from '@/features/rayen-import/domain/clinicalStageResolution';
import { createEmptyCensusImportDiff } from '@/features/rayen-import/domain/censusImportDiffFactory';
import { RayenSyncEventSchema } from '@/schemas/zod/dailyRecord';
import {
  assertRayenCensusPersistenceConfirmed,
  isConfirmedRayenCensusHandoff,
  markRayenHistoricalCorrectionsRequireFreshCapture,
  markRayenHistoricalCorrectionsPending,
  resolveConfirmedRayenCensusHandoff,
  resolveStructuralStageResult,
} from '@/features/rayen-import/workflow/rayenCensusPersistenceGuard';
import type { DailyRecordWriteResult } from '@/services/repositories/contracts/dailyRecordResults';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import { createEmptyPatient } from '@/domain/patient/patientFactory';

/** A structural save confirmed by the server, unless `write` says what else it left. */
const buildResult = (write: Partial<DailyRecordWriteResult> = {}): DailyRecordWriteResult =>
  ({
    date: '2026-07-28',
    savedHere: true,
    ...(write.state ? {} : { state: 'confirmed', localCopy: 'current' }),
    ...write,
  }) as DailyRecordWriteResult;

const buildRecord = (runId = 'run-1', overrides: Partial<DailyRecord> = {}): DailyRecord =>
  ({
    date: '2026-07-28',
    beds: {},
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '2026-07-28T10:00:00.000Z',
    activeExtraBeds: [],
    rayenSync: {
      at: '2026-07-28T10:00:00.000Z',
      by: 'Operador HHR',
      runId,
      status: 'applied',
    },
    rayenSyncHistory: [
      {
        id: runId,
        sourceDate: '2026-07-28',
        startedAt: '2026-07-28T09:59:00.000Z',
        completedAt: '2026-07-28T10:00:00.000Z',
        by: 'Operador HHR',
        status: 'applied',
        policy: { mode: 'preview', revision: 1, clinicalBatchMode: 'enforced' },
      },
    ],
    ...overrides,
  }) as DailyRecord;

describe('rayenCensusPersistenceGuard', () => {
  it.each([true, false, undefined])(
    'persists explicit source completeness through the handoff and event schema (%s)',
    complete => {
      const record = buildRecord();
      const handoff = resolveConfirmedRayenCensusHandoff(
        { record, result: buildResult() },
        {
          date: record.date,
          runId: 'run-1',
          diff: { ...createEmptyCensusImportDiff(complete === true), snapshotComplete: complete },
        }
      );
      const structuralReview = buildStructuralReviewEvidence(handoff);
      expect(structuralReview?.snapshotComplete).toBe(complete === true);
      const event = RayenSyncEventSchema.parse({
        ...record.rayenSyncHistory![0],
        structuralReview,
      });
      expect(event.structuralReview?.snapshotComplete).toBe(complete === true);
    }
  );
  it('stops enrichment when the persistence adapter returns no confirmation', () => {
    expect(() =>
      assertRayenCensusPersistenceConfirmed({ record: buildRecord(), result: null })
    ).toThrow(/el guardado del censo todavía no está confirmado/i);
  });

  it('allows clinical enrichment after a clean census write', () => {
    expect(() =>
      assertRayenCensusPersistenceConfirmed({ record: buildRecord(), result: buildResult() })
    ).not.toThrow();
  });

  it('preserves the authoritative brand while marking pending historical corrections', () => {
    const record = buildRecord();
    const handoff = resolveConfirmedRayenCensusHandoff(
      { record, result: buildResult() },
      { date: record.date, runId: 'run-1' }
    );

    const marked = markRayenHistoricalCorrectionsPending(handoff);

    expect(isConfirmedRayenCensusHandoff(marked)).toBe(true);
    expect(marked.historicalCorrectionsPending).toBe(true);
    expect(marked.acceptedRevision).toBe(handoff.acceptedRevision);
  });

  it('preserves the authoritative brand while requiring fresh historical evidence', () => {
    const record = buildRecord();
    const handoff = resolveConfirmedRayenCensusHandoff(
      { record, result: buildResult() },
      { date: record.date, runId: 'run-1' }
    );

    const marked = markRayenHistoricalCorrectionsRequireFreshCapture(handoff);

    expect(isConfirmedRayenCensusHandoff(marked)).toBe(true);
    expect(marked.historicalCorrectionsRequireFreshCapture).toBe(true);
    expect(marked.acceptedRevision).toBe(handoff.acceptedRevision);
  });

  it('allows a clean local-only write when remote persistence is intentionally disabled', () => {
    expect(() =>
      assertRayenCensusPersistenceConfirmed({
        record: buildRecord(),
        result: buildResult({ state: 'local', cause: 'stored' }),
      })
    ).not.toThrow();
  });

  it.each(['queued', 'auto_merged'] as const)(
    'stops enrichment while structural outcome %s is still pending',
    outcome => {
      expect(() =>
        assertRayenCensusPersistenceConfirmed({
          record: buildRecord(),
          result: buildResult({
            state: 'local',
            cause: outcome === 'auto_merged' ? 'merged' : 'retrying',
          }),
        })
      ).toThrow(/pendiente de confirmación en la nube/i);
    }
  );

  it('un rechazo por concurrencia viaja con nombre ConcurrencyError aunque falte blockingError', () => {
    // Verificado en vivo (31-08): el CAS rechazado llegaba como Error genérico,
    // el lazo de replan no lo reconocía (0 reintentos) y la escritura encolada
    // del evento de fallo chocaba con la corrida siguiente — fallos en cascada.
    let thrown: unknown;
    try {
      assertRayenCensusPersistenceConfirmed({
        record: buildRecord(),
        result: buildResult({
          state: 'not_saved',
          reason: 'blocked',
          concurrencyConflict: true,
          userSafeMessage:
            'El registro ha sido modificado por otro usuario. Por favor recarga la página.',
        }),
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).name).toBe('ConcurrencyError');

    // Con blockingError explícito genérico, también se reclasifica.
    let thrownWithBlocking: unknown;
    try {
      assertRayenCensusPersistenceConfirmed({
        record: buildRecord(),
        result: buildResult({
          state: 'not_saved',
          reason: 'blocked',
          concurrencyConflict: true,
          blockingError: new Error('conflicto plano'),
        }),
      });
    } catch (error) {
      thrownWithBlocking = error;
    }
    expect((thrownWithBlocking as Error).name).toBe('ConcurrencyError');
  });

  it('does not misclassify an operationally queued write as a concurrency conflict', () => {
    let thrown: unknown;
    try {
      assertRayenCensusPersistenceConfirmed({
        record: buildRecord(),
        result: buildResult({ state: 'local', cause: 'retrying' }),
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).toMatchObject({ name: 'Error' });
    expect(thrown).not.toMatchObject({ name: 'ConcurrencyError' });
  });

  it('marks an explicit concurrency outcome as a recoverable concurrency conflict', () => {
    try {
      assertRayenCensusPersistenceConfirmed({
        record: buildRecord(),
        result: buildResult({ state: 'local', cause: 'merged', concurrencyConflict: true }),
      });
      throw new Error('Expected persistence guard to reject the stale census');
    } catch (error) {
      expect(error).toMatchObject({ name: 'ConcurrencyError' });
    }
  });

  it('surfaces unrecoverable local persistence instead of continuing', () => {
    expect(() =>
      assertRayenCensusPersistenceConfirmed({
        record: buildRecord(),
        result: buildResult({
          savedHere: false,
          state: 'not_saved',
          reason: 'local_failed',
          userSafeMessage: 'No fue posible confirmar el guardado local.',
        }),
      })
    ).toThrow('No fue posible confirmar el guardado local.');
  });

  it('hands the exact confirmed census to clinical enrichment', () => {
    const record = buildRecord();

    const handoff = resolveConfirmedRayenCensusHandoff(
      { record, result: buildResult() },
      { date: record.date, runId: 'run-1' }
    );

    expect(handoff.record).toBe(record);
    expect(handoff.runId).toBe('run-1');
    expect(handoff.selectedDate).toBe('2026-07-28');
    expect(handoff.clinicalDay).toBe('2026-07-28');
    expect(handoff.acceptedRevision).toBe(record.lastUpdated);
    expect(isConfirmedRayenCensusHandoff(handoff)).toBe(true);
    expect(isConfirmedRayenCensusHandoff(record)).toBe(false);
  });

  it('carries non-blocking historical admission traceability into the confirmed handoff', () => {
    const record = buildRecord();

    const handoff = resolveConfirmedRayenCensusHandoff(
      { record, result: buildResult() },
      {
        date: record.date,
        runId: 'run-1',
        diff: {
          conflicts: [],
          deferredHistoricalAdmissionBedIds: ['H5C2', 'H5C2'],
        },
      }
    );

    expect(handoff.deferredHistoricalAdmissionBedIds).toEqual(['H5C2']);
    expect(resolveStructuralStageResult(handoff)).toMatchObject({ status: 'confirmed' });
  });

  it('accepts an already applied census when a previous clinical attempt marked its audit failed', () => {
    const record = buildRecord('run-1', {
      lastUpdated: '2026-07-28T10:05:00.000Z',
      rayenSyncHistory: [
        {
          id: 'run-1',
          sourceDate: '2026-07-28',
          startedAt: '2026-07-28T09:59:00.000Z',
          completedAt: '2026-07-28T10:04:00.000Z',
          by: 'Operador HHR',
          status: 'failed',
          failureReason: 'apply_failed',
          policy: { mode: 'preview', revision: 1, clinicalBatchMode: 'enforced' },
        },
      ],
    });

    const handoff = resolveConfirmedRayenCensusHandoff(
      { record, result: buildResult({ confirmedRecord: record }) },
      { date: record.date, runId: 'run-1' }
    );

    expect(handoff.acceptedRevision).toBe('2026-07-28T10:05:00.000Z');
    expect(handoff.record).toBe(record);
  });

  it('isolates one conflicting episode and lets confirmed episodes continue to clinical fill', () => {
    const record = buildRecord('run-1', {
      beds: {
        H1C1: {
          ...createEmptyPatient('H1C1'),
          patientName: 'Paciente seguro',
          clinicalEpisodeId: 'episode-safe',
        },
        H2C1: {
          ...createEmptyPatient('H2C1'),
          patientName: 'Paciente en conflicto',
          clinicalEpisodeId: 'episode-blocked',
        },
      },
    });
    const diff = {
      conflicts: [
        {
          bedId: 'H2C1',
          reason: 'La cama requiere revisión.',
          source: { encounterId: 'episode-blocked' },
        },
      ],
    } as CensusImportDiff;

    const handoff = resolveConfirmedRayenCensusHandoff(
      { record, result: buildResult() },
      { date: record.date, clinicalDay: '2026-07-27', runId: 'run-1', diff }
    );

    expect(handoff.clinicalDay).toBe('2026-07-27');
    expect(handoff.safeClinicalEpisodeIds).toEqual(['episode-safe']);
    expect(resolveStructuralStageResult(handoff)).toMatchObject({
      status: 'confirmed_with_conflicts',
      handoff,
    });
  });

  it('keeps the clinical stage away from an episode marked as not valid that still holds a bed', () => {
    const record = buildRecord('run-1', {
      beds: {
        H1C1: {
          ...createEmptyPatient('H1C1'),
          patientName: 'Paciente seguro',
          clinicalEpisodeId: 'episode-safe',
        },
        BOX2: {
          ...createEmptyPatient('BOX2'),
          patientName: 'Ingreso duplicado',
          clinicalEpisodeId: 'episode-invalid',
        },
      },
    });
    const diff = { conflicts: [], invalidClinicalEpisodeIds: ['episode-invalid'] } as never;

    const handoff = resolveConfirmedRayenCensusHandoff(
      { record, result: buildResult() },
      { date: record.date, runId: 'run-1', diff }
    );

    expect(handoff.safeClinicalEpisodeIds).toEqual(['episode-safe']);
  });

  it('isolates the persisted occupant when a conflict names a different incoming episode', () => {
    const record = buildRecord('run-1', {
      beds: {
        H1C1: {
          ...createEmptyPatient('H1C1'),
          patientName: 'Paciente seguro',
          clinicalEpisodeId: 'episode-safe',
        },
        H2C1: {
          ...createEmptyPatient('H2C1'),
          patientName: 'Ocupante de cama disputada',
          clinicalEpisodeId: 'episode-occupant',
        },
      },
    });
    const diff = {
      conflicts: [
        {
          bedId: 'H2C1',
          reason: 'Otro episodio intenta ocupar una cama vigente.',
          source: { encounterId: 'episode-incoming' },
        },
      ],
    } as CensusImportDiff;

    const handoff = resolveConfirmedRayenCensusHandoff(
      { record, result: buildResult() },
      { date: record.date, runId: 'run-1', diff }
    );

    expect(handoff.safeClinicalEpisodeIds).toEqual(['episode-safe']);
    expect(handoff.isolatedConflicts).toEqual([
      expect.objectContaining({
        bedId: 'H2C1',
        clinicalEpisodeId: 'episode-incoming',
      }),
    ]);
  });

  it('blocks clinical fill when an unresolved bed conflict leaves no safe episode', () => {
    const record = buildRecord('run-1', {
      beds: {
        H2C1: {
          ...createEmptyPatient('H2C1'),
          patientName: 'Paciente en conflicto',
          clinicalEpisodeId: 'episode-blocked',
        },
      },
    });
    const diff = {
      conflicts: [{ bedId: 'H2C1', reason: 'Identidad ambigua en la cama.' }],
    } as CensusImportDiff;

    const handoff = resolveConfirmedRayenCensusHandoff(
      { record, result: buildResult() },
      { date: record.date, runId: 'run-1', diff }
    );

    expect(handoff.safeClinicalEpisodeIds).toEqual([]);
    expect(resolveStructuralStageResult(handoff)).toEqual({
      status: 'blocked',
      reasons: handoff.isolatedConflicts,
    });
  });

  it('blocks every episode when a structural conflict has no isolatable scope', () => {
    const record = buildRecord('run-1', {
      beds: {
        H1C1: {
          ...createEmptyPatient('H1C1'),
          patientName: 'Paciente seguro en apariencia',
          clinicalEpisodeId: 'episode-unknown-scope',
        },
      },
    });
    const diff = {
      conflicts: [{ bedId: null, reason: 'La evidencia no identifica una cama ni episodio.' }],
    } as CensusImportDiff;

    const handoff = resolveConfirmedRayenCensusHandoff(
      { record, result: buildResult() },
      { date: record.date, runId: 'run-1', diff }
    );

    expect(handoff.safeClinicalEpisodeIds).toEqual([]);
    expect(resolveStructuralStageResult(handoff)).toEqual({
      status: 'blocked',
      reasons: handoff.isolatedConflicts,
    });
  });

  it('rejects a clean acknowledgment issued for another census day', () => {
    expect(() =>
      resolveConfirmedRayenCensusHandoff(
        {
          record: buildRecord(),
          result: buildResult({ date: '2026-07-29' }),
        },
        { date: '2026-07-28', runId: 'run-1' }
      )
    ).toThrow(/no confirmó la versión de esta sincronización/i);
  });
});

it('only carries an unresolved absence for the exact episode from a complete snapshot', () => {
  const record = buildRecord();
  record.beds.R1 = { ...createEmptyPatient('R1'), clinicalEpisodeId: 'E1', patientName: 'Demo' };
  const diff = createEmptyCensusImportDiff(true);
  diff.pendingAdministrativeDischarges.push({
    bedId: 'R1',
    encounterId: 'E1',
    rut: '',
    patientName: 'Demo',
    signal: 'missing-from-ficha',
    verification: {
      medicalEpicrisis: 'unknown',
      nursingEpicrisis: 'unknown',
      hospitalDischarge: 'unknown',
    },
  });
  const check = () =>
    buildStructuralReviewEvidence(
      resolveConfirmedRayenCensusHandoff(
        { record, result: buildResult() },
        { runId: 'run-1', date: record.date, diff }
      )
    );
  expect(check()?.movementChecks).toEqual([{ bedId: 'R1', occupancyKey: expect.any(String) }]);
  expect(
    RayenSyncEventSchema.parse({ ...record.rayenSyncHistory![0], structuralReview: check() })
      .structuralReview?.movementChecks
  ).toEqual(check()?.movementChecks);
  diff.snapshotComplete = false;
  expect(check()?.movementChecks).toBeUndefined();
  diff.snapshotComplete = true;
  record.beds.R1!.clinicalEpisodeId = 'E2';
  expect(check()?.movementChecks).toBeUndefined();
});
