// @vitest-environment jsdom
import {
  captureFor,
  emptyRecordFor,
  syncBundleFor,
  syntheticEncounter,
  vitalSignsForm,
} from './deterministicClinicalReplay.fixtures';
import { replay } from './deterministicClinicalReplay.harness';
import { resolveExtensionPath } from './extensionSourcePath';
import { getStatisticalDischarges } from '@/domain/movements/movementTombstonePolicy';
import type { ClinicalRetryToken } from '@/features/rayen-import/contracts/clinicalStageResult';
import type { EgresoReportRow } from '@/features/rayen-import/contracts/egresoReport';
import type { RayenEncounter } from '@/features/rayen-import/contracts/rayenSnapshot';
import { resolveConfirmedRayenCensusHandoff } from '@/features/rayen-import/hooks/rayenCensusPersistenceGuard';
import { INITIAL_RAYEN_IMPORT_STATE } from '@/features/rayen-import/hooks/rayenImportState';
import type { RayenImportState } from '@/features/rayen-import/hooks/rayenImportState';
import { useRayenClinicalFillRetry } from '@/features/rayen-import/hooks/useRayenClinicalFillRetry';
import { resetRayenFillProgress } from '@/features/rayen-import/hooks/useRayenFillStatus';
import { useRayenSyncExecutionController } from '@/features/rayen-import/hooks/useRayenSyncExecutionController';
import type { DailyRecordWriteResult } from '@/services/repositories/contracts/dailyRecordResults';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { act, renderHook } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { TextDecoder, TextEncoder } from 'node:util';
import vm from 'node:vm';
import { useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('syncLifecycleReplay', () => {
  const day = '2026-08-15';
  const noChanges = { admissions: 0, updates: 0, moves: 0, discharges: 0 };
  const clocks = [
    ['hoy', '2026-08-15T20:00:00-06:00'],
    ['ayer', '2026-08-16T12:00:00-06:00'],
  ] as const;
  const discharge = (patient: RayenEncounter, bedLabel: string): EgresoReportRow => ({
    run: patient.run,
    encounterId: patient.encounterId,
    patientName: `${patient.firstGivenName} ${patient.firstFamilyName}`,
    bedLabel,
    servicio: patient.service ?? '',
    edad: '',
    motivo: 'Alta hospitalaria',
    destino: 'Domicilio',
    fechaEgreso: '15-08-2026 18:30',
    correctedDay: day,
    correctedTime: '18:30',
    admissionDay: day,
    admissionTime: '10:00',
    exactEpisodeVerification: 'verified',
  });

  // The replay crosses bridge correlation, planning, JSON/schema persistence and clinical audit.
  // External evidence is synthetic; the planner, applier and clinical decisions remain real.
  describe.each(clocks)('sequential synchronization of %s', (_label, clock) => {
    it('admits, moves, discharges and repeats without losing handoff or duplicating movements', async () => {
      const now = new Date(clock);
      const patient = syntheticEncounter('admission');
      const evidence = { formsByEpisode: { [patient.encounterId]: [vitalSignsForm(day, 301)] } };
      const first = await replay(emptyRecordFor(day), captureFor(day, [patient]), evidence, now);
      expect(first.record.beds.H1C1.clinicalEpisodeId).toBe(patient.encounterId);
      first.record.beds.H1C1.handoffNoteNightShift = 'Observación corregida localmente';
      const beforeMove = structuredClone(first.record);
      const movedPatient = { ...patient, room: 'H2', bed: 'C2' };
      const moved = await replay(first.record, captureFor(day, [movedPatient]), evidence, now);
      expect(first.record).toEqual(beforeMove);
      expect(moved.structural.applied.moves).toBe(1);
      expect(moved.record.beds.H1C1.patientName).toBe('');
      expect(moved.record.beds.H2C2).toMatchObject({
        clinicalEpisodeId: patient.encounterId,
        handoffNoteNightShift: 'Observación corregida localmente',
      });
      expect(moved.record.beds.H2C2.vitalSignsHistory).toHaveLength(1);
      const unchanged = await replay(moved.record, captureFor(day, [movedPatient]), evidence, now);
      expect(unchanged.structural.applied).toEqual(noChanges);
      const finalCapture = captureFor(day, [], [discharge(movedPatient, 'H2C2')]);
      const closed = await replay(unchanged.record, finalCapture, evidence, now);
      expect(closed.record.discharges).toHaveLength(1);
      expect(closed.record.discharges[0]).toMatchObject({
        clinicalEpisodeId: patient.encounterId,
        bedId: 'H2C2',
        time: '18:30',
      });
      const repeated = await replay(closed.record, finalCapture, evidence, now);
      expect(repeated.record.discharges).toEqual(closed.record.discharges);
      expect(repeated.structural.applied).toEqual(noChanges);
      expect(repeated.clinicalWrites).toBe(0);
      for (const result of [first, moved, unchanged, closed, repeated]) {
        expect(result.terminalEvent.status).toBe('complete');
        expect(result.presentation.unresolved).toBe(false);
        expect(result.record.date).toBe(day);
      }
    });

    it('keeps a newborn after maternal discharge until its own outcome arrives, then never resurrects it', async () => {
      const now = new Date(clock);
      const mother = syntheticEncounter('mother', { room: 'H5', bed: 'C1' });
      const newborn = syntheticEncounter('newborn', {
        run: '',
        firstGivenName: 'RN de Caso',
        firstFamilyName: 'mother',
        birthDate: day,
        room: 'Cunas',
        bed: 'CH5C1',
        clinicalCribParentBedId: 'H5C1',
      });
      const admitted = await replay(
        emptyRecordFor(day),
        captureFor(day, [mother, newborn]),
        {},
        now
      );
      expect(admitted.record.beds.H5C1.clinicalCrib?.clinicalEpisodeId).toBe(newborn.encounterId);
      const maternalRow = discharge(mother, 'H5C1');
      const maternal = await replay(
        admitted.record,
        captureFor(day, [newborn], [maternalRow]),
        {},
        now
      );
      expect(maternal.record.discharges.map(row => row.clinicalEpisodeId)).toEqual([
        mother.encounterId,
      ]);
      expect(maternal.record.beds.H5C1).toMatchObject({
        clinicalEpisodeId: newborn.encounterId,
        bedMode: 'Cuna',
      });
      const neonatalRow = discharge(newborn, 'H5C1');
      const finalCapture = captureFor(day, [], [maternalRow, neonatalRow]);
      const closed = await replay(maternal.record, finalCapture, {}, now);
      expect(closed.record.discharges).toHaveLength(2);
      expect(
        closed.record.discharges.find(row => row.clinicalEpisodeId === newborn.encounterId)
      ).toMatchObject({ originalData: { bedMode: 'Cuna' } });
      expect(
        getStatisticalDischarges(closed.record.discharges).map(row => row.clinicalEpisodeId)
      ).toEqual([mother.encounterId]);
      const repeated = await replay(closed.record, finalCapture, {}, now);
      expect(repeated.record.discharges).toEqual(closed.record.discharges);
      expect(repeated.structural.applied).toEqual(noChanges);
      // Even a lagging source must not recreate an episode whose own discharge is recorded.
      const stale = await replay(
        repeated.record,
        captureFor(day, [mother, newborn], [maternalRow, neonatalRow]),
        {},
        now
      );
      expect(stale.record.discharges).toEqual(closed.record.discharges);
      expect(
        Object.values(stale.record.beds).some(
          patient => patient.patientName || patient.clinicalCrib?.patientName
        )
      ).toBe(false);
      expect(stale.terminalEvent.status).toBe('complete');
    });
  });

  it('retains an admission after midnight on the selected previous census across repeated synchronization', async () => {
    const now = new Date('2026-08-16T03:00:00-06:00');
    const patient = syntheticEncounter('admission', {
      admissionDatetime: '2026-08-16T00:20:00-06:00',
    });
    const capture = captureFor(day, [patient]);
    capture.snapshot.capturedAt = now.toISOString();
    // Keep the dual-source timestamps correlated with the actual overnight capture.
    capture.bundle = syncBundleFor(day, capture.snapshot);
    const first = await replay(emptyRecordFor(day), capture, {}, now);
    expect(first.record.beds.H1C1).toMatchObject({
      clinicalEpisodeId: patient.encounterId,
      admissionDate: '2026-08-16',
      admissionTime: '00:20',
    });
    expect(first.record.date).toBe(day);
    const repeated = await replay(first.record, capture, {}, now);
    expect(repeated.structural.applied).toEqual(noChanges);
    expect(repeated.terminalEvent.status).toBe('complete');
  });

  it('moves a known mother and healthy crib together despite stale crib location, then converges', async () => {
    const mother = syntheticEncounter('mother', { room: 'H5', bed: 'C1' });
    const newborn = syntheticEncounter('newborn', {
      run: '',
      firstGivenName: 'RN de Caso',
      firstFamilyName: 'mother',
      birthDate: day,
      room: 'Cunas',
      bed: 'CH5C1',
      clinicalCribParentBedId: 'H5C1',
    });
    const first = await replay(emptyRecordFor(day), captureFor(day, [mother, newborn]));
    first.record.beds.H5C1.clinicalCrib!.handoffNoteNightShift = 'Nota propia del RN';
    const movedMother = { ...mother, room: 'H4', bed: 'C2' };
    const changed = captureFor(day, [movedMother, newborn]);
    const moved = await replay(first.record, changed);
    expect(moved.record.beds.H4C2).toMatchObject({
      clinicalEpisodeId: mother.encounterId,
      clinicalCrib: {
        clinicalEpisodeId: newborn.encounterId,
        bedMode: 'Cuna',
        handoffNoteNightShift: 'Nota propia del RN',
      },
    });
    expect(moved.record.beds.H5C1.clinicalCrib).toBeUndefined();
    const repeated = await replay(moved.record, changed);
    expect(repeated.structural.applied).toEqual(noChanges);
    expect(repeated.record.beds.H4C2.clinicalCrib).toEqual(moved.record.beds.H4C2.clinicalCrib);
    expect(repeated.record.discharges).toEqual([]);
    expect(repeated.terminalEvent.status).toBe('complete');
  });

  it('records mother and newborn own midnight outcomes on yesterday and preserves actual calendar dates', async () => {
    const now = new Date('2026-08-16T12:00:00-06:00');
    const mother = syntheticEncounter('mother', { room: 'H5', bed: 'C1' });
    const newborn = syntheticEncounter('newborn', {
      run: '',
      firstGivenName: 'RN de Caso',
      firstFamilyName: 'mother',
      birthDate: day,
      room: 'Cunas',
      bed: 'CH5C1',
      clinicalCribParentBedId: 'H5C1',
    });
    const first = await replay(emptyRecordFor(day), captureFor(day, [mother, newborn]), {}, now);
    const rows = [mother, newborn].map((patient, index) => ({
      ...discharge(patient, 'H5C1'),
      fechaEgreso: `16-08-2026 00:${17 + index * 2}`,
      correctedTime: `00:${17 + index * 2}`,
    }));
    const capture = captureFor(day, [], rows);
    capture.snapshot.capturedAt = now.toISOString();
    capture.bundle = syncBundleFor(day, capture.snapshot, rows);
    const closed = await replay(first.record, capture, {}, now);
    expect(closed.structural.skipped).toEqual([]);
    expect(closed.terminalEvent).toMatchObject({ status: 'complete' });
    expect(closed.record.date).toBe(day);
    expect(closed.record.discharges).toHaveLength(2);
    expect(closed.record.discharges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          clinicalEpisodeId: mother.encounterId,
          movementDate: '2026-08-16',
          time: '00:17',
        }),
        expect.objectContaining({
          clinicalEpisodeId: newborn.encounterId,
          movementDate: '2026-08-16',
          time: '00:19',
        }),
      ])
    );
    expect(getStatisticalDischarges(closed.record.discharges)).toHaveLength(1);
    const repeated = await replay(closed.record, capture, {}, now);
    expect(repeated.record.discharges).toEqual(closed.record.discharges);
    expect(repeated.structural.applied).toEqual(noChanges);
    expect(repeated.terminalEvent.status).toBe('complete');
  });
});

describe('syslabLocalNetworkProbe', () => {
  const source =
    readFileSync(resolveExtensionPath('syslab-network-probe.js'), 'utf8') +
    '\n' +
    readFileSync(resolveExtensionPath('syslab-bridge.js'), 'utf8');
  const searchUrl = 'http://10.4.69.90/syslab/parbusqueRut.php';

  const probe = (fetchMock: ReturnType<typeof vi.fn>) => {
    let listener!: (message: unknown, sender: unknown, reply: (value: unknown) => void) => void;
    const context: Record<string, unknown> = {
      document,
      DOMParser,
      TextDecoder,
      Uint8Array,
      AbortController,
      URL,
      setTimeout,
      clearTimeout,
      location: { href: 'http://10.4.69.90/syslab/aplicacion.php' },
      addEventListener: vi.fn(),
      fetch: fetchMock,
      chrome: {
        runtime: {
          getURL: () => 'chrome-extension://test/',
          onMessage: {
            addListener: (callback: typeof listener) => {
              listener = callback;
            },
          },
        },
      },
    };
    context.window = context;
    context.self = context;
    context.parent = context;
    vm.runInNewContext(source, context);
    return new Promise<Record<string, unknown>>(resolve => {
      listener({ type: 'RAYEN_SYSLAB_STATUS', verifyNetwork: true }, {}, value =>
        resolve(value as Record<string, unknown>)
      );
    });
  };

  const response = (html: string, overrides = {}) => ({
    ok: true,
    url: searchUrl,
    headers: { get: () => null },
    arrayBuffer: async () => new TextEncoder().encode(html).buffer,
    ...overrides,
  });

  describe('Syslab patient-free local connection probe', () => {
    afterEach(() => vi.useRealTimers());

    it('checks the real form with cookies, no cache and no patient identifier', async () => {
      const fetchMock = vi.fn().mockResolvedValue(response('<form><input name="rut"></form>'));
      await expect(probe(fetchMock)).resolves.toMatchObject({
        networkVerified: true,
        loginRequired: false,
      });
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(fetchMock).toHaveBeenCalledWith(
        searchUrl,
        expect.objectContaining({
          credentials: 'include',
          cache: 'no-store',
          redirect: 'error',
          signal: expect.any(AbortSignal),
        })
      );
    });

    it('detects an expired session even if the existing tab still looks authenticated', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValue(response('<input type="password" name="password">'));
      await expect(probe(fetchMock)).resolves.toMatchObject({
        networkVerified: true,
        loginRequired: true,
      });
    });

    it.each([
      response('<p>Captive portal</p>'),
      response('<input name="rut">', { ok: false }),
      response('<input name="rut">', { url: 'https://other.example/syslab/' }),
      response('<input name="rut">', { url: 'http://10.4.69.90/other/' }),
    ])('rejects an unrecognized response, HTTP failure or foreign redirect', async value => {
      await expect(probe(vi.fn().mockResolvedValue(value))).resolves.toMatchObject({
        networkVerified: false,
      });
    });

    it('aborts a stalled local request after two seconds', async () => {
      vi.useFakeTimers();
      const fetchMock = vi.fn(
        (_url: string, { signal }: { signal: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
          })
      );
      const pending = probe(fetchMock);
      await vi.advanceTimersByTimeAsync(2_000);
      await expect(pending).resolves.toMatchObject({ networkVerified: false });
      expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
    });
  });
});

describe('useRayenClinicalFillRetry', () => {
  const record = {
    date: '2026-08-08',
    beds: {},
    discharges: [],
    transfers: [],
    cma: [],
    activeExtraBeds: [],
    lastUpdated: '2026-08-08T09:00:00.000Z',
    rayenSync: {
      runId: 'persisted-run',
      status: 'applied',
      at: '2026-08-08T09:00:00.000Z',
      by: 'Operador HHR',
    },
  } as DailyRecord;

  const useRetryHarness = (
    onStart: (candidate: DailyRecord) => boolean,
    retryRequest: ClinicalRetryToken | null = {
      type: 'clinical_retry',
      source: record,
      pendingClinicalEpisodeIds: [],
    },
    activeRecord: DailyRecord = record
  ) => {
    const [state, setState] = useState<RayenImportState>(INITIAL_RAYEN_IMPORT_STATE);
    const controller = useRayenSyncExecutionController({
      importState: state,
      setImportState: setState,
    });
    const currentRecordRef = useRef<DailyRecord | null>(activeRecord);
    const [runClinicalStage] = useState(() =>
      vi.fn().mockResolvedValue({ status: 'complete' as const })
    );
    const retryTokenRef = useRef(retryRequest);
    const retry = useRayenClinicalFillRetry({
      currentRecord: activeRecord,
      currentRecordRef,
      runClinicalStage,
      retryTokenRef,
      setState,
      onStart: candidate =>
        onStart(candidate) &&
        controller.startClinicalRetry(candidate.rayenSync!.runId!, candidate.date),
    });
    return { state, execution: controller.execution, retry, retryTokenRef, runClinicalStage };
  };

  describe('useRayenClinicalFillRetry', () => {
    beforeEach(() => {
      resetRayenFillProgress();
    });

    it('does not start a persisted retry while a newer execution owns the controller', async () => {
      const { result } = renderHook(() => useRetryHarness(() => false));

      await act(async () => result.current.retry());

      expect(result.current.runClinicalStage).not.toHaveBeenCalled();
      expect(result.current.execution.stage).toBeNull();
      expect(result.current.state.error).toContain('otra sincronización en curso');
    });

    it('starts a token-authorized retry once the controller adopts its execution', async () => {
      const { result } = renderHook(() => useRetryHarness(() => true));

      await act(async () => result.current.retry());

      expect(result.current.runClinicalStage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'clinical_retry', source: record })
      );
      expect(result.current.execution.stage).toEqual({ type: 'syncing_clinical' });
      expect(result.current.state.error).toBeNull();
    });

    it('does not send a terminal partial run to the clinical writer despite structural confirmation', async () => {
      const partialRecord = {
        ...record,
        rayenSync: { ...record.rayenSync, status: 'partial' as const },
        rayenSyncHistory: [
          {
            id: 'persisted-run',
            startedAt: '2026-08-08T09:00:00.000Z',
            by: 'Operador HHR',
            status: 'partial' as const,
            structuralReview: {
              structureConfirmed: true,
              historicalCorrectionsPending: false,
              historicalCorrectionsRequireFreshCapture: false,
              isolatedConflicts: 0,
            },
          },
        ],
      } as DailyRecord;
      const { result } = renderHook(() => useRetryHarness(() => true, null, partialRecord));

      await act(async () => result.current.retry());

      expect(result.current.runClinicalStage).not.toHaveBeenCalled();
      expect(result.current.execution.stage).toBeNull();
      expect(result.current.state.error).toContain('Vuelve a sincronizar');
    });

    it('does not bypass structural review for a partial run without a confirmed handoff', async () => {
      const partialRecord = {
        ...record,
        rayenSync: { ...record.rayenSync, status: 'partial' as const },
      } as DailyRecord;
      const { result } = renderHook(() => useRetryHarness(() => true, null, partialRecord));

      await act(async () => result.current.retry());

      expect(result.current.runClinicalStage).not.toHaveBeenCalled();
      expect(result.current.state.error).toContain('No hay una sincronización clínica pendiente');
    });

    it('does not resume a completed run', async () => {
      const completedRecord = {
        ...record,
        rayenSync: { ...record.rayenSync, status: 'complete' as const },
      } as DailyRecord;
      const { result } = renderHook(() => useRetryHarness(() => true, null, completedRecord));

      await act(async () => result.current.retry());

      expect(result.current.runClinicalStage).not.toHaveBeenCalled();
      expect(result.current.execution.stage).toBeNull();
      expect(result.current.state.error).toContain('No hay una sincronización clínica pendiente');
    });

    it('retries only the clinical episodes carried by the pending token', async () => {
      const retryRequest: ClinicalRetryToken = {
        type: 'clinical_retry',
        source: record,
        pendingClinicalEpisodeIds: ['episode-pending'],
      };
      const { result } = renderHook(() => useRetryHarness(() => true, retryRequest));

      await act(async () => result.current.retry());

      expect(result.current.runClinicalStage).toHaveBeenCalledWith(retryRequest);
    });

    it('discards a retry token from another day and run before starting', async () => {
      const staleRecord = {
        ...record,
        date: '2026-08-07',
        rayenSync: { ...record.rayenSync, runId: 'stale-run' },
      } as DailyRecord;
      const staleRetry: ClinicalRetryToken = {
        type: 'clinical_retry',
        source: staleRecord,
        pendingClinicalEpisodeIds: ['episode-stale'],
      };
      const { result } = renderHook(() => useRetryHarness(() => true, staleRetry));

      await act(async () => result.current.retry());

      expect(result.current.retryTokenRef.current).toBeNull();
      expect(result.current.runClinicalStage).not.toHaveBeenCalled();
    });

    it('does not resume an interrupted applied run without a retry token', async () => {
      const { result } = renderHook(() => useRetryHarness(() => true, null));
      await act(async () => result.current.retry());
      expect(result.current.runClinicalStage).not.toHaveBeenCalled();
      expect(result.current.execution.stage).toBeNull();
    });

    it('uses the confirmed handoff run when its embedded snapshot has stale run evidence', async () => {
      const confirmedRecord = {
        ...record,
        rayenSyncHistory: [
          {
            id: 'persisted-run',
            startedAt: '2026-08-08T09:00:00.000Z',
            by: 'Operador HHR',
            status: 'applied' as const,
            sourceDate: '2026-07-14',
            policy: {
              mode: 'preview' as const,
              clinicalBatchMode: 'enforced' as const,
              revision: 1,
            },
          },
        ],
      } as DailyRecord;
      const handoff = resolveConfirmedRayenCensusHandoff(
        {
          record: confirmedRecord,
          result: {
            date: confirmedRecord.date,
            savedHere: true,
            state: 'confirmed',
            localCopy: 'current',
          } as DailyRecordWriteResult,
        },
        { date: confirmedRecord.date, runId: 'persisted-run' }
      );
      const retryRequest: ClinicalRetryToken = {
        type: 'clinical_retry',
        source: {
          ...handoff,
          record: {
            ...confirmedRecord,
            rayenSync: { ...record.rayenSync!, runId: 'embedded-stale-run' },
          },
        },
        pendingClinicalEpisodeIds: ['episode-pending'],
      };
      const { result } = renderHook(() => useRetryHarness(() => true, retryRequest));

      await act(async () => result.current.retry());

      expect(result.current.retryTokenRef.current?.pendingClinicalEpisodeIds).toEqual([
        'episode-pending',
      ]);
      expect(result.current.runClinicalStage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'clinical_retry',
          pendingClinicalEpisodeIds: ['episode-pending'],
          source: expect.objectContaining({
            runId: 'persisted-run',
            record,
          }),
        })
      );
    });
  });
});
