// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MasterPatient } from '@/types/domain/patientMaster';
import type { PatientHistoryResult } from '@/features/census/services/patientHistoryService';

const mockGetPatientMovementHistory = vi.fn();
const mockListClinicalDocumentsByEpisode = vi.fn();
const mockGetClinicalDocument = vi.fn();
const mockGenerateClinicalDocumentPdfBlob = vi.fn();

vi.mock('@/features/census/services/patientHistoryService', () => ({
  getPatientMovementHistoryDetailed: (...args: unknown[]) => mockGetPatientMovementHistory(...args),
}));

vi.mock('@/services/repositories/ClinicalDocumentRepository', () => ({
  ClinicalDocumentRepository: {
    listByEpisode: (...args: unknown[]) => mockListClinicalDocumentsByEpisode(...args),
    get: (...args: unknown[]) => mockGetClinicalDocument(...args),
  },
}));

vi.mock('@/features/clinical-documents', () => ({
  generateClinicalDocumentPdfBlob: (...args: unknown[]) =>
    mockGenerateClinicalDocumentPdfBlob(...args),
}));

import { usePatientSelection } from '@/features/census/components/global-search/usePatientSelection';
import { defaultBrowserWindowRuntime } from '@/shared/runtime/browserWindowRuntimeCore';

const basePatient: MasterPatient = {
  rut: '1.000.122-6',
  fullName: 'Isut Rebolesu Litus',
  forecast: 'Fonasa',
  gender: 'Femenino',
  birthDate: '1966-09-03',
  createdAt: 1,
  updatedAt: 1,
  hospitalizations: [
    {
      id: 'ing-1',
      type: 'Ingreso',
      date: '2026-04-07',
      diagnosis: 'ICC',
      bedName: 'H1C1',
    },
  ],
};

describe('usePatientSelection', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('stores reconciled grouped episodes when history closes an open hospitalization', async () => {
    const history: PatientHistoryResult = {
      patientName: basePatient.fullName,
      rut: basePatient.rut,
      totalDays: 8,
      firstSeen: '2026-04-07',
      lastSeen: '2026-04-15',
      movements: [
        {
          date: '2026-04-07',
          bedId: 'H1C1',
          bedName: 'H1C1',
          bedType: 'MEDIA',
          type: 'admission',
        },
        {
          date: '2026-04-15',
          bedId: 'H1C1',
          bedName: 'H1C1',
          bedType: 'MEDIA',
          type: 'discharge',
          details: 'Domicilio (Habitual)',
        },
      ],
    };

    mockGetPatientMovementHistory.mockResolvedValue({ history, source: 'server' });

    const { result } = renderHook(() => usePatientSelection());

    await act(async () => {
      await result.current.selectPatient(basePatient);
    });

    await waitFor(() =>
      expect(result.current.selectedPatient?.timelineState.groupedEpisodes[0].discharge?.date).toBe(
        '2026-04-15'
      )
    );

    expect(result.current.selectedPatient?.timelineState.episodeCount).toBe(1);
    expect(result.current.selectedPatient?.isLoadingHistory).toBe(false);
    expect(mockGetPatientMovementHistory).toHaveBeenCalledWith(
      basePatient.rut,
      expect.objectContaining({ documentType: 'RUT', forceFullRemoteHydration: true })
    );
  });

  it('searches passport patients with documentType Pasaporte and resolves canonical clinicalEpisodeId documents', async () => {
    const passportPatient: MasterPatient = {
      ...basePatient,
      rut: 'C6XXXVHG5',
      fullName: 'Van Ackern Ulrich',
      lastAdmission: '2026-12-06',
      lastClinicalEpisodeId: 'enc-9001',
      hospitalizations: [
        {
          id: 'ing-pas-1',
          type: 'Ingreso',
          date: '2026-12-06',
          diagnosis: 'Med Interna',
          bedName: 'R3',
        },
      ],
    };
    const history: PatientHistoryResult = {
      patientName: passportPatient.fullName,
      rut: passportPatient.rut,
      totalDays: 3,
      firstSeen: '2026-12-06',
      lastSeen: '2026-12-09',
      movements: [
        {
          date: '2026-12-06',
          bedId: 'R3',
          bedName: 'R3',
          bedType: 'MEDIA',
          type: 'admission',
          clinicalEpisodeId: 'enc-9001',
        },
      ],
    };

    mockGetPatientMovementHistory.mockResolvedValue({ history, source: 'server' });
    mockListClinicalDocumentsByEpisode.mockImplementation(async (episodeKey: string) =>
      episodeKey === 'enc-9001'
        ? [
            {
              id: 'doc-passport-1',
              episodeKey: 'enc-9001',
              patientRut: 'C6XXXVHG5',
              documentType: 'epicrisis',
              status: 'draft',
              audit: {
                createdAt: '2026-12-08T10:00:00.000Z',
                updatedAt: '2026-12-08T10:30:00.000Z',
                createdBy: { displayName: 'Medico' },
              },
            },
            {
              id: 'doc-archived',
              episodeKey: 'enc-9001',
              patientRut: 'C6XXXVHG5',
              documentType: 'epicrisis',
              status: 'archived',
            },
            {
              id: 'doc-other-passport',
              episodeKey: 'enc-9001',
              patientRut: 'A6B5',
              documentType: 'epicrisis',
              status: 'draft',
            },
          ]
        : []
    );

    const { result } = renderHook(() => usePatientSelection());

    await act(async () => {
      await result.current.selectPatient(passportPatient);
    });

    expect(mockGetPatientMovementHistory).toHaveBeenCalledWith(
      'C6XXXVHG5',
      expect.objectContaining({ documentType: 'Pasaporte', forceFullRemoteHydration: true })
    );
    expect(
      result.current.selectedPatient?.timelineState.groupedEpisodes[0]?.clinicalEpisodeId
    ).toBe('enc-9001');

    const compositeKey = 'C6XXXVHG5__2026-12-06';
    await act(async () => {
      await result.current.loadEpisodeDocuments(compositeKey, 'enc-9001');
    });

    expect(mockListClinicalDocumentsByEpisode).toHaveBeenCalledWith('enc-9001');
    expect(result.current.episodeDocuments['enc-9001']?.docs).toEqual([
      expect.objectContaining({
        id: 'doc-passport-1',
        episodeKey: 'enc-9001',
        documentType: 'epicrisis',
      }),
    ]);
  });

  it('reuses an in-flight history lookup when the same patient is selected twice', async () => {
    let resolveHistory: (history: PatientHistoryResult) => void = () => undefined;
    const historyPromise = new Promise<PatientHistoryResult>(resolve => {
      resolveHistory = resolve;
    });
    const history: PatientHistoryResult = {
      patientName: basePatient.fullName,
      rut: basePatient.rut,
      totalDays: 8,
      firstSeen: '2026-04-07',
      lastSeen: '2026-04-15',
      movements: [
        {
          date: '2026-04-07',
          bedId: 'H1C1',
          bedName: 'H1C1',
          bedType: 'MEDIA',
          type: 'admission',
        },
        {
          date: '2026-04-15',
          bedId: 'H1C1',
          bedName: 'H1C1',
          bedType: 'MEDIA',
          type: 'discharge',
          details: 'Domicilio (Habitual)',
        },
      ],
    };

    mockGetPatientMovementHistory.mockReturnValue(
      historyPromise.then(history => ({ history, source: 'server' }))
    );

    const { result } = renderHook(() => usePatientSelection());

    await act(async () => {
      void result.current.selectPatient(basePatient);
      void result.current.selectPatient(basePatient);
    });

    expect(mockGetPatientMovementHistory).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveHistory(history);
      await historyPromise;
    });

    await waitFor(() => expect(result.current.selectedPatient?.timelineState.episodeCount).toBe(1));
    expect(result.current.selectedPatient?.isLoadingHistory).toBe(false);
  });

  it('finds clinical documents when the search episode date is one day before the clinical document key', async () => {
    mockListClinicalDocumentsByEpisode.mockImplementation(async (episodeKey: string) =>
      episodeKey === '10.000.117-9__2026-04-16'
        ? [
            {
              id: 'doc-epicrisis-1',
              admissionDate: '2026-04-15',
              documentType: 'epicrisis',
              status: 'draft',
              audit: {
                createdAt: '2026-04-22T10:00:00.000Z',
                updatedAt: '2026-04-22T10:30:00.000Z',
                createdBy: { displayName: 'Degaro' },
              },
            },
          ]
        : []
    );

    const { result } = renderHook(() => usePatientSelection());

    act(() => {
      result.current.loadEpisodeDocuments('10.000.117-9__2026-04-15');
    });

    await waitFor(() =>
      expect(result.current.episodeDocuments['10.000.117-9__2026-04-15']?.docs).toHaveLength(1)
    );

    expect(mockListClinicalDocumentsByEpisode).toHaveBeenCalledWith('10.000.117-9__2026-04-16');
    expect(result.current.episodeDocuments['10.000.117-9__2026-04-15']?.docs[0]).toMatchObject({
      id: 'doc-epicrisis-1',
      episodeKey: '10.000.117-9__2026-04-16',
      documentType: 'epicrisis',
      status: 'draft',
      createdBy: 'Degaro',
    });
  });
  it('keeps an adjacent readmission document in its own stay', async () => {
    const first = '1-9__2025-01-01';
    const next = '1-9__2025-01-02';
    mockGetPatientMovementHistory.mockResolvedValue({ history: null, source: 'server' });
    mockListClinicalDocumentsByEpisode.mockImplementation(async key =>
      key === next ? [{ id: 'second-stay', episodeKey: next, admissionDate: '2025-01-02' }] : []
    );
    const { result } = renderHook(() => usePatientSelection());
    await act(async () => {
      await result.current.selectPatient({
        ...basePatient,
        rut: '1-9',
        hospitalizations: [
          { id: 'first', type: 'Ingreso', date: '2025-01-01', diagnosis: '' },
          { id: 'out', type: 'Egreso', date: '2025-01-01', diagnosis: '' },
          { id: 'second', type: 'Ingreso', date: '2025-01-02', diagnosis: '' },
        ],
      });
    });
    await act(async () => {
      await result.current.loadEpisodeDocuments(first);
    });
    expect(result.current.episodeDocuments[first]?.docs).toEqual([]);
    await act(async () => {
      await result.current.loadEpisodeDocuments(next);
    });
    expect(result.current.episodeDocuments[next]?.docs.map(doc => doc.id)).toEqual(['second-stay']);
  });

  it('reports a failed document read as a failure, never as an episode without documents', async () => {
    mockListClinicalDocumentsByEpisode.mockRejectedValueOnce(new Error('synthetic read failure'));
    const { result } = renderHook(() => usePatientSelection());
    const key = '10.000.117-9__2026-04-15';

    act(() => {
      result.current.loadEpisodeDocuments(key);
    });
    await waitFor(() => expect(result.current.episodeDocuments[key]?.isLoading).toBe(false));
    expect(result.current.episodeDocuments[key]).toMatchObject({ docs: [], loadFailed: true });

    mockListClinicalDocumentsByEpisode.mockResolvedValue([]);
    act(() => {
      result.current.loadEpisodeDocuments(key);
    });
    await waitFor(() =>
      expect(result.current.episodeDocuments[key]).toEqual({
        episodeKey: key,
        docs: [],
        isLoading: false,
      })
    );
  });
  it('retries partial history instead of caching it as a complete lookup', async () => {
    mockGetPatientMovementHistory
      .mockResolvedValueOnce({ history: null, source: 'local' })
      .mockResolvedValueOnce({ history: null, source: 'server' });
    const { result } = renderHook(() => usePatientSelection());
    await act(async () => {
      await result.current.selectPatient(basePatient);
    });
    expect(result.current.selectedPatient?.historyWarning).toMatch(/Historial parcial/);
    await act(async () => {
      await result.current.selectPatient(basePatient);
    });
    expect(mockGetPatientMovementHistory).toHaveBeenCalledTimes(2);
    expect(result.current.selectedPatient?.historyWarning).toBeNull();
    await act(async () => {
      await result.current.selectPatient(basePatient);
    });
    expect(mockGetPatientMovementHistory).toHaveBeenCalledTimes(2);
  });

  it('exposes failed history reads and allows another selection to retry', async () => {
    mockGetPatientMovementHistory
      .mockRejectedValueOnce(new Error('read failure'))
      .mockResolvedValueOnce({ history: null, source: 'server' });
    const { result } = renderHook(() => usePatientSelection());
    await act(async () => {
      await result.current.selectPatient(basePatient);
    });
    expect(result.current.selectedPatient?.historyWarning).toMatch(/No se pudo cargar/);
    await act(async () => {
      await result.current.selectPatient(basePatient);
    });
    expect(mockGetPatientMovementHistory).toHaveBeenCalledTimes(2);
    expect(result.current.selectedPatient?.historyWarning).toBeNull();
  });

  it('revokes generated PDF object URLs immediately if popup is blocked and after delay when opened', async () => {
    vi.useFakeTimers();
    const createUrlSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValueOnce('blob:pdf-blocked')
      .mockReturnValueOnce('blob:pdf-opened');
    const revokeUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const openSpy = vi
      .spyOn(defaultBrowserWindowRuntime, 'open')
      .mockReturnValueOnce(null)
      .mockReturnValueOnce({} as Window);

    mockGetClinicalDocument.mockResolvedValue({ id: 'doc-1' });
    mockGenerateClinicalDocumentPdfBlob.mockResolvedValue(
      new Blob(['%PDF'], { type: 'application/pdf' })
    );

    try {
      const { result } = renderHook(() => usePatientSelection());

      await act(async () => {
        await expect(result.current.downloadDocumentPdf('doc-1', 'epicrisis')).rejects.toThrow(
          'PDF preview blocked'
        );
      });
      expect(revokeUrlSpy).toHaveBeenCalledWith('blob:pdf-blocked');

      await act(async () => {
        await result.current.downloadDocumentPdf('doc-1', 'epicrisis');
      });
      expect(revokeUrlSpy).not.toHaveBeenCalledWith('blob:pdf-opened');

      await vi.advanceTimersByTimeAsync(60_000);
      expect(revokeUrlSpy).toHaveBeenCalledWith('blob:pdf-opened');
    } finally {
      vi.useRealTimers();
      createUrlSpy.mockRestore();
      revokeUrlSpy.mockRestore();
      openSpy.mockRestore();
    }
  });

  it('isolates same-day requests, shares a pending read and avoids ambiguous legacy matches', async () => {
    const date = '2026-04-07',
      key = basePatient.rut + '__' + date;
    const bed = { bedId: 'R1', bedName: 'R1', bedType: 'MEDIA', date };
    mockGetPatientMovementHistory.mockResolvedValue({
      source: 'server',
      history: {
        movements: [
          { ...bed, type: 'admission', clinicalEpisodeId: 'ep_A' },
          { ...bed, type: 'discharge', clinicalEpisodeId: 'ep_A' },
          { ...bed, type: 'admission', clinicalEpisodeId: 'ep_B' },
        ],
      },
    });
    mockListClinicalDocumentsByEpisode.mockImplementation(async (id: string) =>
      id === 'ep_B' ? [] : [{ id, episodeKey: id, patientRut: basePatient.rut, status: 'draft' }]
    );
    const { result } = renderHook(() => usePatientSelection());
    await act(async () => {
      await result.current.selectPatient(basePatient);
    });
    await act(async () => {
      await Promise.all(
        ['ep_A', 'ep_A', 'ep_B', undefined].map(id => result.current.loadEpisodeDocuments(key, id))
      );
    });
    expect(mockListClinicalDocumentsByEpisode.mock.calls).toEqual([['ep_A'], ['ep_B']]);
    expect(result.current.episodeDocuments.ep_A.docs[0].id).toBe('ep_A');
    expect(result.current.episodeDocuments.ep_B.docs).toEqual([]);
  });
});
