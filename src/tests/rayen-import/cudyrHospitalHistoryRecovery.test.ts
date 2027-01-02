// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { cudyrPlacementsFromPatientFlow } from '@/features/rayen-import/mapping/cudyrPatientFlowPlacements';
import { resolveCudyrHospitalAdmission } from '@/domain/cudyr/cudyrHospitalAdmission';
import { persistCudyrSyncCapture } from '@/features/rayen-import/domain/persistCudyrSyncCapture';
import {
  markCudyrFlowArchived,
  recoverCudyrHospitalHistory,
  resetArchivedFlowEpisodesForTests,
} from '@/features/rayen-import/bridge/cudyrHospitalHistoryRecovery';
import { createClinicalFillReaders } from '@/features/rayen-import/bridge/clinicalFillReaders';
import { readCudyrEpisodeCaptures } from '@/services/cudyr/cudyrHistoryService';
import { requestPatientFlowReport } from '@/features/rayen-import/bridge/patientFlowBridge';
import { extractPdfTextFromBuffer } from '@/services/pdf/pdfTextExtractionRuntime';

vi.mock('@/services/cudyr/cudyrHistoryService', () => ({ readCudyrEpisodeCaptures: vi.fn() }));
vi.mock('@/features/rayen-import/bridge/patientFlowBridge', () => ({
  requestPatientFlowReport: vi.fn(),
}));
vi.mock('@/services/pdf/pdfTextExtractionRuntime', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/pdf/pdfTextExtractionRuntime')>()),
  extractPdfTextFromBuffer: vi.fn(),
}));
const episode = '1001';
const text = `Flujo del Paciente\nPaciente: Ejemplo RUN: 111111111
01/10/2026 09:00:00 Urgencias BOX 1 UEA B1UEA
02/10/2026 14:15:37 Área Médico Quirúrgica Servicio Hospitalizados HHR Habitacion 1 Básica H1C1
07/10/2026 20:41:00 Área Médico Quirúrgica Servicio Hospitalizados HHR Habitacion 6 Básica H6C2`;
const observedAt = '2026-10-08T15:00:00Z';
const placements = () => cudyrPlacementsFromPatientFlow(text, episode, '11.111.111-1', observedAt);

describe('historical hospital admission from the official flow report', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    resetArchivedFlowEpisodesForTests();
  });
  it('recovers an old October day from a report captured later, excluding Urgencias', () => {
    const history = placements().map(placement => ({
      placement,
      observedAt,
      censusDate: '2026-10-08',
      captureId: 'flow',
    }));
    expect(resolveCudyrHospitalAdmission(episode, history, '2026-10-04T06:00:00Z').at).toBe(
      '2026-10-02T14:15:37-05:00'
    );
    expect(resolveCudyrHospitalAdmission(episode, history, '2026-10-04T06:00:00Z', true).at).toBe(
      '2026-10-02T14:15:37-05:00'
    );
    expect(resolveCudyrHospitalAdmission(episode, history, '2026-10-02T06:00:00Z').at).toBe('');
    expect(resolveCudyrHospitalAdmission('another', history, '2026-10-04T06:00:00Z').at).toBe('');
    expect(placements().every(p => !p.currentAssignment && !p.sourceEndAt)).toBe(true);
  });
  it('preserves excluded locations and does not infer hospital admission from a bed code alone', () => {
    const input = `RUN: 111111111
01/10/2026 10:00:00 CMA Hospitalizados CMAR1
02/10/2026 10:00:00 Cuna RN Hospitalizados CH1C1
03/10/2026 10:00:00 Servicio desconocido H1C1
04/10/2026 10:00:00 Hospitalizados H1C1`;
    const result = cudyrPlacementsFromPatientFlow(input, episode, '111111111', observedAt);
    expect(result.map(p => p.modality)).toEqual(['cma', 'cuna', 'desconocida', 'hospitalizacion']);
  });
  it('rejects mismatched identity, invalid clocks, conflicting movements and future entries', () => {
    expect(() => cudyrPlacementsFromPatientFlow(text, episode, '222222222', observedAt)).toThrow();
    expect(() =>
      cudyrPlacementsFromPatientFlow(
        text.replace('14:15:37', '25:15:37'),
        episode,
        '111111111',
        observedAt
      )
    ).toThrow();
    expect(() =>
      cudyrPlacementsFromPatientFlow(
        text + '\n02/10/2026 14:15:37 Hospitalizados H2C2',
        episode,
        '111111111',
        observedAt
      )
    ).toThrow();
    expect(() =>
      cudyrPlacementsFromPatientFlow(text, episode, '111111111', '2026-10-06T00:00:00Z')
    ).toThrow();
  });
  it('archives recovered history even when the old episode is absent from current beds', async () => {
    const write = vi.fn().mockResolvedValue('persisted');
    const errors = await persistCudyrSyncCapture({
      censusDate: '2026-10-03',
      runId: 'run',
      captureId: 'capture',
      observedAt,
      episodes: [episode],
      source: {
        map: new Map(),
        historyAvailable: true,
        observedEpisodeIds: [],
      },
      recoverPlacements: async () => placements(),
      write,
    });
    expect(errors).toEqual([]);
    expect(write.mock.calls[0][0].capture).toMatchObject({
      status: 'not_observed',
      sourcePlacements: placements(),
    });
    expect(write.mock.calls[0][0].evaluations).toEqual([]);
  });
  it('archives native and mirrored flow movements without losing either source at the per-receipt limit', async () => {
    const flow = Array.from({ length: 20 }, (_, index) => ({
      ...placements()[1],
      sourceMappingId: `flow:${index}`,
      sourceStartAt: `2026-10-02T14:${String(index).padStart(2, '0')}:00-05:00`,
    }));
    const native = flow.map((p, index) => ({
      ...p,
      sourceMappingId: `native:${index}`,
      sourceVersion: 'native-v1',
    }));
    const write = vi.fn().mockResolvedValue('persisted');
    const errors = await persistCudyrSyncCapture({
      censusDate: '2026-10-03',
      runId: 'run',
      captureId: 'capture',
      observedAt,
      episodes: [episode],
      source: {
        map: new Map([
          [
            episode,
            {
              encId: episode,
              crdValue: '',
              crdDateTime: '',
              source: 'gestion_camas',
              sourcePlacements: native,
            },
          ],
        ]),
        historyAvailable: true,
        observedEpisodeIds: [episode],
      },
      recoverPlacements: async () => flow,
      write,
    });
    expect(errors).toEqual([]);
    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[0][0].capture.sourcePlacements).toEqual(native);
    expect(write.mock.calls[1][0].capture).toMatchObject({
      sourcePlacements: flow,
      status: 'not_observed',
      totalEvaluations: 0,
    });
    expect(write.mock.calls[1][0].capture.id).not.toBe('capture');
    expect(write.mock.calls[1][0].evaluations).toEqual([]);
  });
  it('does not start archive writes for cancelled recovery, including queued episodes', async () => {
    const controller = new AbortController();
    const write = vi.fn().mockResolvedValue('persisted');
    const errors = await persistCudyrSyncCapture({
      censusDate: '2026-10-03',
      runId: 'run',
      captureId: 'capture',
      observedAt,
      episodes: [episode, '1002', '1003', '1004'],
      source: { map: new Map(), historyAvailable: true },
      signal: controller.signal,
      recoverPlacements: async () => {
        controller.abort();
        controller.signal.throwIfAborted();
        return [];
      },
      write,
    });
    expect(write).not.toHaveBeenCalled();
    expect(errors).toEqual([]);
  });
  it('preserves native closure when the flow repeats that same hospital entry', () => {
    const source = cudyrPlacementsFromPatientFlow(
      `RUN: 111111111
02/10/2026 10:00:00 Hospitalizados H1C1
02/10/2026 20:00:00 Hospitalizados H6C2`,
      episode,
      '111111111',
      observedAt
    );
    const native = {
      ...source[0],
      sourceMappingId: 'native',
      sourceVersion: 'native-v1',
      sourceEndAt: '2026-10-02T15:00:00-05:00',
    };
    const history = [native, ...source].map(placement => ({
      placement,
      observedAt,
      censusDate: '2026-10-08',
      captureId: 'flow',
    }));
    expect(resolveCudyrHospitalAdmission(episode, history, '2026-10-03T06:00:00Z', true).at).toBe(
      '2026-10-02T20:00:00-05:00'
    );
    expect(resolveCudyrHospitalAdmission(episode, history, '2026-10-03T06:00:00Z').at).toBe(
      '2026-10-02T10:00:00-05:00'
    );
  });
  it.each(['B1UEA', 'B2UEA', 'B3UEA'])(
    'never accepts generic Hospitalizados plus %s as an inpatient bed',
    bed => {
      const result = cudyrPlacementsFromPatientFlow(
        `RUN: 111111111\n01/10/2026 10:00:00 Hospitalizados ${bed}`,
        episode,
        '111111111',
        observedAt
      );
      expect(result[0].modality).not.toBe('hospitalizacion');
    }
  );
  it('keeps the ordinary CUDYR capture and reports a failure when history recovery fails', async () => {
    const write = vi.fn().mockResolvedValue('persisted');
    const errors = await persistCudyrSyncCapture({
      censusDate: '2026-10-03',
      runId: 'run',
      captureId: 'capture',
      observedAt,
      episodes: [episode],
      source: { map: new Map(), historyAvailable: true },
      recoverPlacements: async () => {
        throw new Error('unavailable');
      },
      write,
    });
    expect(write).toHaveBeenCalledOnce();
    expect(errors).toMatchObject([{ source: 'bed_history', reason: 'source_unavailable' }]);
    expect(write.mock.calls[0][0].capture.sourcePlacements).toBeUndefined();
  });
  it.each(['queued', 'failed'])(
    'keeps a true archive %s issue even if history recovery also fails',
    async outcome => {
      const errors = await persistCudyrSyncCapture({
        censusDate: '2026-10-03',
        runId: 'run',
        captureId: 'capture',
        observedAt,
        episodes: [episode],
        source: { map: new Map(), historyAvailable: true },
        recoverPlacements: async () => {
          throw new Error('unavailable');
        },
        write: vi.fn().mockResolvedValue(outcome),
      });
      expect(errors).toMatchObject([
        { source: 'bed_history', reason: 'source_unavailable' },
        { source: 'cudyr', reason: 'historical_archive_failed' },
      ]);
    }
  );
  it.each([false, true])(
    'groups the next six histories while receipts await confirmation (abort=%s)',
    async abort => {
      const episodes = Array.from({ length: 12 }, (_, i) => String(1100 + i));
      const read = vi.mocked(readCudyrEpisodeCaptures).mockImplementation(async query => ({
        captures: query.clinicalEpisodeIds.map(clinicalEpisodeId => ({
          capture: { clinicalEpisodeId, sourcePlacements: placements() },
        })) as never,
        nextCursor: null,
      }));
      const controller = new AbortController();
      const { recoverCudyrPlacements: recover } = createClinicalFillReaders(controller.signal);
      let release!: () => void;
      const blocked = new Promise<void>(resolve => {
        release = resolve;
      });
      const write = vi.fn(async () => {
        await blocked;
        return 'persisted' as const;
      });
      const pending = persistCudyrSyncCapture({
        censusDate: '2026-10-08',
        runId: 'run',
        captureId: 'capture',
        observedAt,
        episodes,
        signal: controller.signal,
        source: { map: new Map(), historyAvailable: true },
        write,
        recoverPlacements: id =>
          recover(id, '111111111', observedAt, 'patient', undefined, undefined),
      });
      try {
        await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(6));
        expect(read.mock.calls.map(([q]) => q.clinicalEpisodeIds)).toEqual([
          episodes.slice(0, 6),
          episodes.slice(6),
        ]);
      } finally {
        if (abort) controller.abort();
        release();
      }
      expect(await pending).toEqual([]);
      expect(write).toHaveBeenCalledTimes(abort ? 6 : 12);
      expect(requestPatientFlowReport).not.toHaveBeenCalled();
    }
  );

  it('shares the first archive page, then follows the cursor only for unresolved episodes', async () => {
    const read = vi.mocked(readCudyrEpisodeCaptures);
    const receipt = (clinicalEpisodeId: string) =>
      ({ capture: { clinicalEpisodeId, sourcePlacements: placements() } }) as never;
    const cursor = { id: 'next', date: '2026-10-08' };
    read
      .mockResolvedValueOnce({ captures: [receipt(episode)], nextCursor: cursor })
      .mockResolvedValueOnce({ captures: [receipt('1002')], nextCursor: null });
    const { recoverCudyrPlacements: recover } = createClinicalFillReaders(
      new AbortController().signal
    );
    await Promise.all(
      [episode, '1002'].map(id =>
        recover(id, '111111111', observedAt, 'patient', undefined, undefined)
      )
    );
    expect(read.mock.calls.map(([q]) => [q.clinicalEpisodeIds, q.cursor])).toEqual([
      [[episode, '1002'], undefined],
      [['1002'], cursor],
    ]);
    expect(requestPatientFlowReport).not.toHaveBeenCalled();
  });

  it('isolates a rejected group and never treats an incomplete lookup as permission to fetch a PDF', async () => {
    const read = vi.mocked(readCudyrEpisodeCaptures);
    read
      .mockRejectedValueOnce(new Error('group rejected'))
      .mockResolvedValueOnce({
        captures: [
          { capture: { clinicalEpisodeId: episode, sourcePlacements: placements() } } as never,
        ],
        nextCursor: null,
      })
      .mockRejectedValueOnce(new Error('unavailable'));
    const { recoverCudyrPlacements: recover } = createClinicalFillReaders(
      new AbortController().signal
    );
    const results = await Promise.allSettled(
      [episode, '1002'].map(id =>
        recover(id, '111111111', observedAt, 'patient', undefined, undefined)
      )
    );
    expect(results.map(r => r.status)).toEqual(['fulfilled', 'rejected']);
    expect(read).toHaveBeenCalledTimes(3);
    expect(requestPatientFlowReport).not.toHaveBeenCalled();
  });

  it('does not send a pending archive lookup after cancellation', async () => {
    const controller = new AbortController();
    const { recoverCudyrPlacements: recover } = createClinicalFillReaders(controller.signal);
    const pending = recover(episode, '111111111', observedAt, 'patient', undefined, undefined);
    controller.abort();
    await expect(pending).rejects.toThrow();
    expect(readCudyrEpisodeCaptures).not.toHaveBeenCalled();
  });

  it('reads all archived pages before fetching a PDF and skips it once flow is persisted', async () => {
    vi.mocked(readCudyrEpisodeCaptures)
      .mockResolvedValueOnce({ captures: [], nextCursor: { id: 'next', date: '2026-10-08' } })
      .mockResolvedValueOnce({
        captures: [
          { capture: { clinicalEpisodeId: episode, sourcePlacements: placements() } },
        ] as never,
        nextCursor: null,
      });
    expect(
      await recoverCudyrHospitalHistory(
        episode,
        '111111111',
        new AbortController().signal,
        observedAt
      )
    ).toEqual([]);
    expect(readCudyrEpisodeCaptures).toHaveBeenCalledTimes(2);
    expect(requestPatientFlowReport).not.toHaveBeenCalled();
  });
  it('does not ask the server again for an episode already found in the archive', async () => {
    vi.mocked(readCudyrEpisodeCaptures).mockResolvedValue({
      captures: [{ capture: { clinicalEpisodeId: episode, sourcePlacements: placements() } }],
      nextCursor: null,
    } as never);
    const recover = () =>
      recoverCudyrHospitalHistory(episode, '111111111', new AbortController().signal, observedAt);
    await recover();
    expect(await recover()).toEqual([]);
    expect(readCudyrEpisodeCaptures).toHaveBeenCalledOnce();
    expect(requestPatientFlowReport).not.toHaveBeenCalled();
  });
  it('keeps looking up an episode the archive does not have yet', async () => {
    vi.mocked(readCudyrEpisodeCaptures).mockResolvedValue({ captures: [], nextCursor: null });
    vi.mocked(requestPatientFlowReport).mockResolvedValue({ error: 'sintético' } as never);
    const recover = () =>
      recoverCudyrHospitalHistory(episode, '111111111', new AbortController().signal, observedAt);
    await expect(recover()).rejects.toThrow();
    await expect(recover()).rejects.toThrow();
    expect(readCudyrEpisodeCaptures).toHaveBeenCalledTimes(2);
  });
  it('deduplicates repeated report rows and allows 32 unique assignments before merging', () => {
    const rows = Array.from(
      { length: 32 },
      (_, index) => `01/10/2026 10:${String(index).padStart(2, '0')}:00 Hospitalizados H1C1`
    );
    expect(
      cudyrPlacementsFromPatientFlow(
        'RUN: 111111111\n' + [...rows, ...rows].join('\n'),
        episode,
        '111111111',
        observedAt
      )
    ).toHaveLength(32);
  });
  it('rejects a movement newer than its archive receipt even if the PDF was read later', async () => {
    vi.mocked(readCudyrEpisodeCaptures).mockResolvedValue({ captures: [], nextCursor: null });
    vi.mocked(requestPatientFlowReport).mockResolvedValue({ base64: btoa('pdf') });
    vi.mocked(extractPdfTextFromBuffer).mockResolvedValue(text);
    await expect(
      recoverCudyrHospitalHistory(
        episode,
        '111111111',
        new AbortController().signal,
        '2026-10-06T15:00:00Z'
      )
    ).rejects.toThrow('Movimiento posterior');
  });
  it('fetches only missing history and stops on cancellation', async () => {
    vi.mocked(readCudyrEpisodeCaptures).mockResolvedValue({ captures: [], nextCursor: null });
    vi.mocked(requestPatientFlowReport).mockResolvedValue({ base64: btoa('pdf') });
    vi.mocked(extractPdfTextFromBuffer).mockResolvedValue(text);
    vi.useFakeTimers();
    vi.setSystemTime(observedAt);
    try {
      expect(
        await recoverCudyrHospitalHistory(
          episode,
          '111111111',
          new AbortController().signal,
          observedAt
        )
      ).toEqual(placements());
    } finally {
      vi.useRealTimers();
    }
    const controller = new AbortController();
    controller.abort();
    await expect(
      recoverCudyrHospitalHistory(episode, '111111111', controller.signal, observedAt)
    ).rejects.toThrow();
  });

  it('reuses server-confirmed archived flow episodes across tab reloads without paging captures again', async () => {
    vi.mocked(readCudyrEpisodeCaptures).mockResolvedValue({
      captures: [{ capture: { clinicalEpisodeId: episode, sourcePlacements: placements() } }],
      nextCursor: null,
    } as never);

    expect(
      await recoverCudyrHospitalHistory(
        episode,
        '111111111',
        new AbortController().signal,
        observedAt
      )
    ).toEqual([]);
    expect(readCudyrEpisodeCaptures).toHaveBeenCalledOnce();

    // Simulate a full tab reload: clear only the in-memory map, keeping localStorage.
    resetArchivedFlowEpisodesForTests({ keepStorage: true });

    expect(
      await recoverCudyrHospitalHistory(
        episode,
        '111111111',
        new AbortController().signal,
        observedAt
      )
    ).toEqual([]);
    expect(readCudyrEpisodeCaptures).toHaveBeenCalledOnce();
    expect(requestPatientFlowReport).not.toHaveBeenCalled();
  });

  it('marks recovered placements archived only when every archive write is confirmed persisted', async () => {
    const onArchived = vi.fn((id: string) => markCudyrFlowArchived(id));
    for (const outcome of ['queued', 'failed'] as const) {
      await persistCudyrSyncCapture({
        censusDate: '2026-10-03',
        runId: 'run',
        captureId: `capture-${outcome}`,
        observedAt,
        episodes: [episode],
        source: { map: new Map(), historyAvailable: true },
        recoverPlacements: async () => placements(),
        onPlacementsArchived: onArchived,
        write: vi.fn().mockResolvedValue(outcome),
      });
    }
    expect(onArchived).not.toHaveBeenCalled();

    await persistCudyrSyncCapture({
      censusDate: '2026-10-03',
      runId: 'run',
      captureId: 'capture-persisted',
      observedAt,
      episodes: [episode],
      source: { map: new Map(), historyAvailable: true },
      recoverPlacements: async () => placements(),
      onPlacementsArchived: onArchived,
      write: vi.fn().mockResolvedValue('persisted'),
    });
    expect(onArchived).toHaveBeenCalledExactlyOnceWith(episode);

    // Subsequent syncs skip server capture paging immediately.
    expect(
      await recoverCudyrHospitalHistory(
        episode,
        '111111111',
        new AbortController().signal,
        observedAt
      )
    ).toEqual([]);
    expect(readCudyrEpisodeCaptures).not.toHaveBeenCalled();
  });

  it('propagates the abort signal to the patient-flow extension bridge request', async () => {
    const controller = new AbortController();
    vi.mocked(readCudyrEpisodeCaptures).mockResolvedValue({ captures: [], nextCursor: null });
    vi.mocked(requestPatientFlowReport).mockResolvedValue({ base64: btoa('pdf') });
    vi.mocked(extractPdfTextFromBuffer).mockResolvedValue(text);
    vi.useFakeTimers();
    vi.setSystemTime(observedAt);
    try {
      await recoverCudyrHospitalHistory(episode, '111111111', controller.signal, observedAt);
    } finally {
      vi.useRealTimers();
    }
    expect(requestPatientFlowReport).toHaveBeenCalledWith(episode, 15_000, controller.signal);
  });
});

it('keeps the complete foreign identifier from the official flow report', () => {
  const foreignText = `Flujo del Paciente\nPaciente: Persona sintética Número de Identificación: E9876543\n17/10/2026 19:38:01 Área Médico Quirúrgica Indiferenciada Área Cuidados Intermedios Adulto Servicio Hospitalizados HHR Recuperacion 2 Intermedia R2`;
  expect(
    cudyrPlacementsFromPatientFlow(foreignText, '1001', 'E9876543', '2026-10-18T02:00:00Z')
  ).toMatchObject([{ clinicalEpisodeId: '1001', bedId: 'R2', modality: 'hospitalizacion' }]);
  expect(() =>
    cudyrPlacementsFromPatientFlow(foreignText, '1001', '9876543', '2026-10-18T02:00:00Z')
  ).toThrow();
  expect(() =>
    cudyrPlacementsFromPatientFlow(foreignText, '1001', 'F9876543', '2026-10-18T02:00:00Z')
  ).toThrow();
  expect(() =>
    cudyrPlacementsFromPatientFlow(
      foreignText + '\nRUN: 9876543',
      '1001',
      'E9876543',
      '2026-10-18T02:00:00Z'
    )
  ).toThrow();
});

it('accepts a numeric passport without treating a personal header as maternal identity', () => {
  const text = `Flujo del Paciente\nNúmero de Identificación: 9876543\n17/10/2026 19:38:01 Área Médico Quirúrgica Indiferenciada Área Cuidados Intermedios Adulto Servicio Hospitalizados HHR Recuperacion 2 Intermedia R2`;
  expect(
    cudyrPlacementsFromPatientFlow(text, '1001', '9876543', '2026-10-18T02:00:00Z')
  ).toMatchObject([{ clinicalEpisodeId: '1001', bedId: 'R2', modality: 'hospitalizacion' }]);
  expect(() =>
    cudyrPlacementsFromPatientFlow(
      text + '\nRUN Materno/progenitor(a): 111111111',
      '1001',
      '222222222',
      '2026-10-18T02:00:00Z',
      'maternal',
      '111111111'
    )
  ).toThrow();
});

it('accepts an unambiguous personal header for an exact episode under manual document override', async () => {
  const sourceFlow = `Flujo del Paciente\nPaciente: Persona sintética RUN: 55.123.456-7\n17/10/2026 19:38:01 Área Médico Quirúrgica Indiferenciada Área Cuidados Intermedios Adulto Servicio Hospitalizados HHR Recuperacion 2 Intermedia R2`;
  const opts = { allowManualDocumentOverride: true };

  expect(
    cudyrPlacementsFromPatientFlow(
      sourceFlow,
      '1001',
      'AB987654',
      '2026-10-18T02:00:00Z',
      'patient',
      undefined,
      opts
    )
  ).toMatchObject([{ clinicalEpisodeId: '1001', bedId: 'R2', modality: 'hospitalizacion' }]);

  // Without explicit manual override, a document mismatch is still rejected.
  expect(() =>
    cudyrPlacementsFromPatientFlow(sourceFlow, '1001', 'AB987654', '2026-10-18T02:00:00Z')
  ).toThrow();

  // Even with manual override, blank, maternal-only, contradictory headers or empty HHR doc fail.
  for (const invalidText of [
    sourceFlow.replace('RUN: 55.123.456-7', ''),
    sourceFlow.replace('RUN: 55.123.456-7', 'RUN Materno/progenitor(a): 11.111.111-1'),
    sourceFlow + '\nPasaporte: OTHER999',
  ]) {
    expect(() =>
      cudyrPlacementsFromPatientFlow(
        invalidText,
        '1001',
        'AB987654',
        '2026-10-18T02:00:00Z',
        'patient',
        undefined,
        opts
      )
    ).toThrow();
  }
  expect(() =>
    cudyrPlacementsFromPatientFlow(
      sourceFlow,
      '1001',
      '',
      '2026-10-18T02:00:00Z',
      'patient',
      undefined,
      opts
    )
  ).toThrow();

  // Verify the option propagates through recoverCudyrHospitalHistory as well.
  vi.resetAllMocks();
  resetArchivedFlowEpisodesForTests();
  vi.mocked(readCudyrEpisodeCaptures).mockResolvedValue({ captures: [], nextCursor: null });
  vi.mocked(requestPatientFlowReport).mockResolvedValue({ base64: btoa('pdf') });
  vi.mocked(extractPdfTextFromBuffer).mockResolvedValue(sourceFlow);
  expect(
    await recoverCudyrHospitalHistory(
      '1001',
      'AB987654',
      new AbortController().signal,
      '2026-10-18T02:00:00Z',
      'patient',
      undefined,
      opts
    )
  ).toMatchObject([{ clinicalEpisodeId: '1001', bedId: 'R2', modality: 'hospitalizacion' }]);
});
