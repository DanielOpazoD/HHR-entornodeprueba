// @vitest-environment jsdom
import * as downloadBlobModule from '@/utils/downloadBlob';
import { beforeEach, describe, expect, it, vi, afterEach } from 'vitest';
import { PDFDocument } from 'pdf-lib';

const mockFetchSyslabPdfArrayBuffer = vi.fn();
const mockDownloadExtensionBundle = vi.fn();
const mockDownloadBlob = vi.fn();
const selectedExams = [
  {
    id: '43091284',
    link: 'https://proxy.test/1',
    date: '17/08/2026',
    time: '08:30',
    patientName: 'Paciente Syslab',
    origin: 'HHR',
    exams: ['Hemograma'],
  },
  {
    id: '43091285',
    link: 'https://proxy.test/2',
    date: '24/08/2026',
    time: '09:30',
    patientName: 'Paciente Syslab',
    origin: 'HHR',
    exams: ['Creatinina'],
  },
];

vi.mock('@/features/laboratory/services/syslabService', () => ({
  fetchSyslabPdfArrayBuffer: (...args: unknown[]) => mockFetchSyslabPdfArrayBuffer(...args),
}));

vi.mock('@/features/laboratory/services/syslabExtensionBridge', () => ({
  isSyslabExtensionLink: (link: string) =>
    /^hhr-syslab-extension:\/\/batch\/[0-9a-f-]{36}\/exam\/\d+$/i.test(link),
  downloadSyslabPdfBundleThroughExtension: (...args: unknown[]) =>
    mockDownloadExtensionBundle(...args),
}));
let downloadBlobSpy: ReturnType<typeof vi.spyOn> | undefined;
beforeEach(() => {
  downloadBlobSpy = vi
    .spyOn(downloadBlobModule, 'downloadBlob')
    .mockImplementation(
      (...args: unknown[]) => mockDownloadBlob(...args) as typeof downloadBlobModule.downloadBlob
    );
});
afterEach(() => {
  downloadBlobSpy?.mockRestore();
});

import { downloadCombinedSyslabPdf } from '@/features/laboratory/services/syslabPdfBundleService';

describe('combined Syslab PDF download', () => {
  beforeEach(() => vi.clearAllMocks());

  it('keeps opaque reports inside the authenticated extension transport', async () => {
    const links = [
      'hhr-syslab-extension://batch/123e4567-e89b-12d3-a456-426614174000/exam/43091284',
      'hhr-syslab-extension://batch/123e4567-e89b-12d3-a456-426614174000/exam/43091285',
    ];

    mockDownloadExtensionBundle.mockResolvedValue({
      filename: 'Laboratorio HHR.pdf',
      reportCount: 2,
      pageCount: 3,
    });
    const { signal } = new AbortController();
    await downloadCombinedSyslabPdf({
      signal,
      exams: selectedExams.map((exam, index) => ({ ...exam, link: links[index] })),
      rut: '10.000.115-2',
    });

    expect(mockDownloadExtensionBundle).toHaveBeenCalledWith(links, undefined, signal);
    expect(mockFetchSyslabPdfArrayBuffer).not.toHaveBeenCalled();
    expect(mockDownloadBlob).not.toHaveBeenCalled();
  });

  it('merges every page from legacy web reports into one downloaded PDF', async () => {
    const first = await PDFDocument.create();
    first.addPage();
    const second = await PDFDocument.create();
    second.addPage();
    second.addPage();
    mockFetchSyslabPdfArrayBuffer
      .mockResolvedValueOnce((await first.save()).buffer)
      .mockResolvedValueOnce((await second.save()).buffer);

    const onProgress = vi.fn();
    const result = await downloadCombinedSyslabPdf({
      exams: selectedExams,
      rut: '10.000.115-2',
      onProgress,
    });

    expect(mockDownloadBlob).toHaveBeenCalledWith(
      expect.any(Blob),
      'Laboratorio HHR 17-08-2026 a 24-08-2026, Paciente Syslab, 10.000.115-2.pdf'
    );
    expect(result).toEqual({
      filename: 'Laboratorio HHR 17-08-2026 a 24-08-2026, Paciente Syslab, 10.000.115-2.pdf',
      reportCount: 2,
      pageCount: 3,
    });
    expect(onProgress).toHaveBeenCalledWith({
      phase: 'downloading',
      completed: 2,
      total: 2,
      pageCount: 3,
    });
    const blob = mockDownloadBlob.mock.calls[0][0] as Blob;
    const buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(blob);
    });
    const merged = await PDFDocument.load(buffer);
    expect(merged.getPageCount()).toBe(3);
  });

  it('does not save a web PDF if the viewer closes during the merge', async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage();
    mockFetchSyslabPdfArrayBuffer.mockResolvedValueOnce((await pdf.save()).buffer);
    const viewer = new AbortController();
    const pending = downloadCombinedSyslabPdf({
      exams: selectedExams.slice(0, 1),
      rut: 'synthetic',
      signal: viewer.signal,
      onProgress: ({ phase }) => {
        if (phase === 'merging') viewer.abort();
      },
    });
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockDownloadBlob).not.toHaveBeenCalled();
  });

  it('rejects mixed transports instead of leaking an extension report to the web proxy', async () => {
    await expect(
      downloadCombinedSyslabPdf({
        exams: [
          {
            ...selectedExams[0],
            link: 'hhr-syslab-extension://batch/123e4567-e89b-12d3-a456-426614174000/exam/43091284',
          },
          selectedExams[1],
        ],
        rut: '10.000.115-2',
      })
    ).rejects.toThrow('orígenes distintos');
    expect(mockFetchSyslabPdfArrayBuffer).not.toHaveBeenCalled();
  });
});
