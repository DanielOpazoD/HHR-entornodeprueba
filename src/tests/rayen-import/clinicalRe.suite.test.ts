import { createDependencies, loadFactory } from './clinicalReportRuntimeExtension.fixture';
import { runClinicalFill } from './support/batchClinicalFill';
import type { ClinicalFillDeps } from './support/batchClinicalFill';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import type { ClinicalFillSummary } from '@/features/rayen-import/contracts/clinicalFillContracts';
import { retryClinicalReadOnce } from '@/features/rayen-import/domain/clinicalReadRetry';
import {
  mergeClinicalRetrySummary,
  resolveClinicalStageResult,
} from '@/features/rayen-import/domain/clinicalStageResolution';
import { createClinicalWriteCoordinator } from '@/features/rayen-import/domain/clinicalWriteCoordinator';
import { asStoredDailyRecordShape, DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('clinicalReadOverlap', () => {
  const record = (count = 1) =>
    asStoredDailyRecordShape({
      date: '2026-07-10',
      beds: Object.fromEntries(
        Array.from({ length: count }, (_, index) => [
          `R${index + 1}`,
          {
            bedId: `R${index + 1}`,
            patientName: 'Paciente sintético',
            clinicalEpisodeId: `E${index + 1}`,
            devices: [],
          },
        ])
      ),
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: '',
    });
  const delay = <T>(ms: number, value: T) =>
    new Promise<T>(resolve => setTimeout(() => resolve(value), ms));
  const deps = (): ClinicalFillDeps => ({
    fetchDeviceReport: vi.fn(() => delay(30, { base64: '' })),
    extractDeviceItems: vi.fn().mockResolvedValue([]),
    fetchHistoryScales: vi.fn(() => delay(60, { events: [] })),
    fetchScalesForms: vi.fn(() => delay(40, { forms: [] })),
    fetchCudyrCategories: vi.fn(() =>
      delay(80, { items: [], source: 'gestion_camas' as const, historyAvailable: true })
    ),
    applyPatch: vi.fn().mockResolvedValue(undefined),
    now: () => new Date('2026-07-10T12:00:00Z'),
    createId: () => 'synthetic-id',
    monotonicNow: () => Date.now(),
  });
  const scale = {
    publishDatetime: '2026-07-10T10:00:00',
    evaluationInstrumentsResume: [
      { FORM_NAME: 'Escala de riesgo UPP (Braden)', LABEL: 'Puntaje', VALUE: '17' },
    ],
  };

  afterEach(() => vi.useRealTimers());

  describe('overlapping clinical reads', () => {
    it('finishes in the maximum source latency instead of adding CUDYR and patient waits', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(0);
      const readers = deps();
      const done = vi.fn();
      const pending = runClinicalFill(record(), '2026-07-10', readers).then(result => {
        done();
        return result;
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(readers.fetchDeviceReport).toHaveBeenCalledTimes(1);
      expect(readers.fetchHistoryScales).toHaveBeenCalledTimes(1);
      expect(readers.fetchScalesForms).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(79);
      expect(done).not.toHaveBeenCalled();
      expect(readers.applyPatch).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toMatchObject({
        errors: [],
        performance: { counters: { requests: 4 } },
      });
      expect(done).toHaveBeenCalledTimes(1);
      expect(Date.now()).toBe(80); // Previously 80 + 60 = 140 ms for the same evidence.
    });

    it('keeps the four-read limit per patient source during a slow shared capture', async () => {
      vi.useFakeTimers();
      const readers = deps();
      const active = { devices: 0, history: 0, forms: 0 };
      const peak = { ...active };
      const bounded = async <T>(key: keyof typeof active, value: T) => {
        active[key] += 1;
        peak[key] = Math.max(peak[key], active[key]);
        await delay(10, undefined);
        active[key] -= 1;
        return value;
      };
      vi.mocked(readers.fetchDeviceReport).mockImplementation(() =>
        bounded('devices', { base64: '' })
      );
      vi.mocked(readers.fetchHistoryScales).mockImplementation(() =>
        bounded('history', { events: [] })
      );
      vi.mocked(readers.fetchScalesForms).mockImplementation(() => bounded('forms', { forms: [] }));
      const pending = runClinicalFill(record(6), '2026-07-10', readers);
      await vi.advanceTimersByTimeAsync(80);
      const result = await pending;
      expect(peak).toEqual({ devices: 4, history: 4, forms: 4 });
      expect(result.performance?.counters.requests).toBe(19);
      expect(readers.fetchCudyrCategories).toHaveBeenCalledTimes(1);
    });

    it('preserves successful clinical enrichment when the concurrent CUDYR capture fails', async () => {
      vi.useFakeTimers();
      const readers = deps();
      vi.mocked(readers.fetchHistoryScales).mockImplementation(() =>
        delay(60, { events: [scale] })
      );
      vi.mocked(readers.fetchCudyrCategories).mockImplementation(async () => {
        await delay(80, undefined);
        throw new Error('source timeout');
      });
      const pending = runClinicalFill(record(), '2026-07-10', readers);
      await vi.advanceTimersByTimeAsync(80);
      const result = await pending;
      expect(result.errors).toEqual([expect.objectContaining({ bedId: '*', source: 'cudyr' })]);
      expect(
        vi.mocked(readers.applyPatch).mock.calls[0][0]['beds.R1.evaluationScores']
      ).toMatchObject({ braden: { total: 17 } });
    });

    it('does not start historical or deferred writes after cancellation while CUDYR was pending', async () => {
      vi.useFakeTimers();
      const readers = deps();
      const controller = new AbortController();
      readers.signal = controller.signal;
      readers.applyHistoricalCudyrBatch = vi.fn().mockResolvedValue([]);
      const persist = vi.fn().mockResolvedValue({ patientWrites: 1, historySnapshots: 1 });
      readers.persistBatch = persist;
      vi.mocked(readers.fetchHistoryScales).mockImplementation(() =>
        delay(60, { events: [scale] })
      );
      vi.mocked(readers.fetchCudyrCategories).mockImplementation(() =>
        delay(80, {
          items: [{ encId: 'E1', crdValue: 'C2', crdDateTime: '2026-07-10T07:00:00Z' }],
          source: 'gestion_camas',
          historyAvailable: true,
        })
      );
      const pending = runClinicalFill(record(), '2026-07-10', readers);
      await vi.advanceTimersByTimeAsync(20);
      controller.abort(new Error('Clinical stage timeout'));
      await vi.advanceTimersByTimeAsync(60);
      const result = await pending;
      expect(result.errors.length).toBeGreaterThan(0);
      expect(readers.applyPatch).not.toHaveBeenCalled();
      expect(readers.applyHistoricalCudyrBatch).not.toHaveBeenCalled();
      expect(persist).not.toHaveBeenCalled();
    });
  });

  describe('serialized clinical writes after cancellation', () => {
    it.each(['patient', 'batch', 'historical'] as const)(
      'rejects a queued %s write without disrupting an already started write',
      async kind => {
        const controller = new AbortController();
        const metrics = { patientWrites: 0, historySnapshots: 0 };
        const coordinator = createClinicalWriteCoordinator(metrics, undefined, controller.signal);
        let release: () => void = () => undefined;
        const first = coordinator.enqueue(
          () =>
            new Promise<void>(resolve => {
              release = resolve;
            })
        );
        await Promise.resolve();
        const write = vi.fn().mockResolvedValue({ patientWrites: 1, historySnapshots: 1 });
        const queued =
          kind === 'patient'
            ? coordinator.applyBatch(async () => {
                await write();
                return { patientWrites: 1, historySnapshots: 1 };
              })
            : kind === 'batch'
              ? coordinator.applyBatch(write)
              : coordinator.enqueue(write, { scope: 'historical' });
        const rejected = expect(queued).rejects.toThrow('cancelled');
        controller.abort(new Error('cancelled'));
        release();
        await first;
        await rejected;
        expect(write).not.toHaveBeenCalled();
        expect(metrics.patientWrites).toBe(0);
      }
    );
  });
});

describe('clinicalReadRetry', () => {
  describe('retryClinicalReadOnce', () => {
    it('does not retry cancellation', async () => {
      const read = vi.fn().mockRejectedValue(new DOMException('Cancelled', 'AbortError'));
      const onRetry = vi.fn();
      await expect(retryClinicalReadOnce(read, () => false, onRetry)).rejects.toMatchObject({
        name: 'AbortError',
      });
      expect(read).toHaveBeenCalledTimes(1);
      expect(onRetry).not.toHaveBeenCalled();
    });

    it.each([
      'permission_denied',
      'session_required',
      'session_changed',
      'batch_field_changed',
      'invalid_request',
      'future_unknown_code',
    ])('does not retry explicit permanent code %s', async errorCode => {
      const failure = { forms: [], error: 'timeout text must not override code', errorCode };
      const read = vi.fn().mockResolvedValue(failure);
      expect(await retryClinicalReadOnce(read, () => true, vi.fn())).toBe(failure);
      expect(read).toHaveBeenCalledTimes(1);
    });

    it.each(['episode_not_authorized', 'invalid_response', 'source_unavailable'])(
      'still permits one recovery after %s',
      async errorCode => {
        const read = vi
          .fn<() => Promise<{ errorCode?: string; forms?: unknown[] }>>()
          .mockResolvedValueOnce({ errorCode })
          .mockResolvedValueOnce({ forms: [] });
        const onRetry = vi.fn();
        const result = await retryClinicalReadOnce(
          read,
          value => Boolean(value.errorCode),
          onRetry
        );
        expect(result).toEqual({ forms: [] });
        expect(onRetry).toHaveBeenCalledTimes(1);
      }
    );

    it('does not use a late success after cancellation during recovery', async () => {
      const controller = new AbortController();
      const read = vi
        .fn()
        .mockRejectedValueOnce(new Error('port closed'))
        .mockImplementationOnce(async () => {
          controller.abort(new DOMException('Cancelled', 'AbortError'));
          return { forms: [1] };
        });
      await expect(
        retryClinicalReadOnce(read, () => false, vi.fn(), controller.signal)
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(read).toHaveBeenCalledTimes(2);
    });

    it('no reintenta una lectura exitosa', async () => {
      const read = vi.fn().mockResolvedValue({ forms: [1] });
      const onRetry = vi.fn();

      const result = await retryClinicalReadOnce(
        read,
        r => Boolean((r as { error?: string }).error),
        onRetry
      );

      expect(result).toEqual({ forms: [1] });
      expect(read).toHaveBeenCalledTimes(1);
      expect(onRetry).not.toHaveBeenCalled();
    });

    it.each([false, true])('preserves the permanent recovery refusal, thrown=%s', async thrown => {
      const refusal = { error: 'Permission refused', errorCode: 'permission_denied' };
      const read = vi.fn().mockResolvedValueOnce({ error: 'timeout', errorCode: 'source_timeout' });
      if (thrown) read.mockRejectedValueOnce(refusal);
      else read.mockResolvedValueOnce(refusal);
      const result = retryClinicalReadOnce(read, () => true, vi.fn());
      if (thrown) await expect(result).rejects.toBe(refusal);
      else await expect(result).resolves.toBe(refusal);
      expect(read).toHaveBeenCalledTimes(2);
    });

    it('reintenta UNA vez tras un rechazo y devuelve el segundo resultado', async () => {
      const read = vi
        .fn()
        .mockRejectedValueOnce(new Error('timeout'))
        .mockResolvedValue({ ok: true });
      const onRetry = vi.fn();

      const result = await retryClinicalReadOnce(read, () => false, onRetry);

      expect(result).toEqual({ ok: true });
      expect(read).toHaveBeenCalledTimes(2);
      expect(onRetry).toHaveBeenCalledTimes(1);
    });

    it('propaga el error cuando el reintento tras un rechazo también revienta', async () => {
      const read = vi.fn().mockRejectedValue(new Error('sin pestaña de Rayen'));

      await expect(retryClinicalReadOnce(read, () => false, vi.fn())).rejects.toThrow(
        'sin pestaña de Rayen'
      );
      expect(read).toHaveBeenCalledTimes(2);
    });

    it('con error de valor, reintenta y conserva el original si el reintento también falla', async () => {
      const read = vi
        .fn()
        .mockResolvedValueOnce({ forms: [], error: 'timeout original' })
        .mockRejectedValueOnce(new Error('reintento reventado'));
      const onRetry = vi.fn();

      const result = await retryClinicalReadOnce(
        read,
        r => Boolean((r as { error?: string }).error),
        onRetry
      );

      expect(result).toEqual({ forms: [], error: 'timeout original' });
      expect(onRetry).toHaveBeenCalledTimes(1);
    });

    it('con error de valor, el reintento exitoso reemplaza al primero', async () => {
      const read = vi
        .fn()
        .mockResolvedValueOnce({ forms: [], error: 'timeout' })
        .mockResolvedValueOnce({ forms: [1, 2] });

      const result = await retryClinicalReadOnce(
        read,
        r => Boolean((r as { error?: string }).error),
        vi.fn()
      );

      expect(result).toEqual({ forms: [1, 2] });
    });
  });
});

describe('clinicalReportDownloadPrompt', () => {
  describe('clinical report download destination', () => {
    it.each([true, undefined])(
      'passes the explicit save destination choice while preserving the default (%s)',
      async saveAs => {
        const deps = createDependencies();
        const runtime = loadFactory().create(deps);
        expect(
          await runtime.downloadPdfBuffer({
            buffer: new ArrayBuffer(1),
            filename: 'DAU_synthetic.pdf',
            saveAs,
          })
        ).toEqual({ ok: true, downloadId: 71 });
        expect(deps.chrome.downloads.download).toHaveBeenCalledWith({
          url: 'data:application/pdf;base64,UERG',
          filename: 'DAU_synthetic.pdf',
          saveAs: saveAs === true,
          conflictAction: 'uniquify',
        });
      }
    );
  });
});

describe('clinicalRetryIdentity', () => {
  const record = DataFactory.createMockDailyRecord('2026-10-15', {
    beds: {
      R2: {
        ...createEmptyPatient('R2'),
        patientName: 'Paciente sintético',
        clinicalEpisodeId: 'moved',
      },
    },
    discharges: [],
    transfers: [],
    cma: [],
  });
  const summary = (errors: ClinicalFillSummary['errors']): ClinicalFillSummary => ({
    total: 2,
    patched: 0,
    errors,
  });
  const issue = (clinicalEpisodeId?: string, bedId = 'R1') => ({
    bedId,
    clinicalEpisodeId,
    source: 'devices' as const,
    reason: 'source_unavailable' as const,
    message: 'Fuente no disponible',
  });

  describe('clinical retries follow the episode across beds', () => {
    it('retries a failed episode at its current location, retaining source selection', () => {
      const result = resolveClinicalStageResult(
        record,
        record,
        ['moved'],
        summary([issue('moved')]),
        false
      );
      expect(result).toMatchObject({
        retry: { pendingClinicalEpisodeIds: ['moved'], pendingReads: { moved: ['devices'] } },
      });
    });

    it('does not reread a newborn when only its mother needs a device retry', () => {
      const shared = {
        ...record,
        beds: {
          R2: {
            ...record.beds.R2,
            clinicalCrib: {
              ...record.beds.R2,
              patientName: 'RN sintético',
              clinicalEpisodeId: 'newborn',
            },
          },
        },
      } as DailyRecord;
      expect(
        resolveClinicalStageResult(
          shared,
          shared,
          undefined,
          summary([issue('moved', 'R2')]),
          false
        )
      ).toMatchObject({ retry: { pendingClinicalEpisodeIds: ['moved'] } });
    });

    it('clears the moved episode error after recovery, preserving another episode at the old bed', () => {
      const other = issue('other');
      const merged = mergeClinicalRetrySummary(
        summary([issue('moved'), other]),
        summary([]),
        new Set(['R2']),
        new Set(['moved'])
      );
      expect(merged.errors).toEqual([other]);
    });

    it('does not clear a different episode just because it now occupies the retried bed', () => {
      const other = issue('other', 'R2');
      const merged = mergeClinicalRetrySummary(
        summary([other]),
        summary([]),
        new Set(['R2']),
        new Set(['moved'])
      );
      expect(merged.errors).toEqual([other]);
    });

    it('retains bed fallback for older errors without an episode identifier', () => {
      const legacy = issue(undefined, 'R2');
      const result = resolveClinicalStageResult(
        record,
        record,
        ['moved'],
        summary([legacy]),
        false
      );
      expect(result).toMatchObject({ retry: { pendingClinicalEpisodeIds: ['moved'] } });
      expect(
        mergeClinicalRetrySummary(
          summary([legacy]),
          summary([]),
          new Set(['R2']),
          new Set(['moved'])
        ).errors
      ).toEqual([]);
    });
  });
});
