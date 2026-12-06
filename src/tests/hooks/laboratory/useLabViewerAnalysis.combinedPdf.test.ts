// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useLabViewerAnalysis } from '@/features/laboratory/hooks/useLabViewerAnalysis';
import {
  fetchSyslabExamDetails,
  fetchSyslabPdfArrayBuffer,
} from '@/features/laboratory/services/syslabService';
import { extractPdfText } from '@/features/laboratory/services/labPdfTextSupport';
import { saveLabResults } from '@/features/laboratory/services/labFirestoreService';
import type { SyslabExamItem } from '@/types/domain/labExamTypes';

vi.mock('@/features/laboratory/services/syslabService', () => ({
  fetchSyslabExamDetails: vi.fn(),
  fetchSyslabPdfArrayBuffer: vi.fn(),
}));
vi.mock('@/features/laboratory/services/labPdfTextSupport', async importOriginal => ({
  ...(await importOriginal<typeof import('@/features/laboratory/services/labPdfTextSupport')>()),
  extractPdfText: vi.fn(),
}));
vi.mock('@/features/laboratory/services/labFirestoreService', () => ({ saveLabResults: vi.fn() }));

it('reads a combined report once per analysis and retries a failed PDF in the next analysis', async () => {
  const link = 'https://example.test/report';
  const exam: SyslabExamItem = {
    id: 'A',
    link,
    date: '01/10/2026',
    time: '11:10',
    patientName: 'Paciente sintético',
    origin: 'TEST',
    exams: ['CULTIVO CORRIENTE', 'QUIMICA/ORINA'],
  };
  const base = {
    section: 'BIOQUIMICA',
    analysis: 'Glucosa',
    result: '90',
    unit: 'mg/dL',
    refValue: '',
  };
  vi.mocked(fetchSyslabExamDetails).mockResolvedValue({
    success: true,
    data: [{ url: link, findings: [base] }],
  });
  vi.mocked(fetchSyslabPdfArrayBuffer)
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue(new ArrayBuffer(0));
  vi.mocked(extractPdfText).mockResolvedValue(
    [
      'CULTIVO CORRIENTE 1',
      'Cultivo: Resultado sintético',
      '',
      'QUIMICA/ORINA',
      'Rel. Proteinuria/Creatininuria : 136,2 < 200,0',
    ].join('\n')
  );
  const { result } = renderHook(() =>
    useLabViewerAnalysis({
      examList: [exam],
      selectedExamIds: new Set(['A']),
      selectedRut: 'sintetico',
      isLoading: false,
      setError: vi.fn(),
    })
  );
  await act(() => result.current.analyzeSelected());
  expect(fetchSyslabPdfArrayBuffer).toHaveBeenCalledTimes(1);
  expect(extractPdfText).not.toHaveBeenCalled();
  expect(vi.mocked(saveLabResults).mock.lastCall?.[2][0].findings).toEqual([base]);

  await act(() => result.current.analyzeSelected());
  expect(fetchSyslabPdfArrayBuffer).toHaveBeenCalledTimes(2);
  expect(extractPdfText).toHaveBeenCalledTimes(1);
  expect(vi.mocked(saveLabResults).mock.lastCall?.[2][0].findings).toEqual(
    expect.arrayContaining([
      base,
      expect.objectContaining({ analysis: 'Cultivo', result: 'Resultado sintético' }),
      expect.objectContaining({ analysis: 'Rel. Proteinuria/Creatininuria', result: '136,2' }),
    ])
  );
});
