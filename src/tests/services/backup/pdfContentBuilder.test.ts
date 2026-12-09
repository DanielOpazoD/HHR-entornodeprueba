// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHandoffPdfContent } from '@/services/pdf/handoffPdfGenerator';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { ShiftType } from '@/types/domain/dailyRecord';
import { PatientStatus } from '@/types/domain/patientClassification';

describe('renderHandoffPdfContent (unified download & backup PDF layout)', () => {
  type JsPdfDoc = Parameters<typeof renderHandoffPdfContent>[0] & {
    lastAutoTable?: { finalY: number };
  };
  type HandoffRecord = Parameters<typeof renderHandoffPdfContent>[1];
  type AutoTableFn = Parameters<typeof renderHandoffPdfContent>[5];

  let mockDoc: JsPdfDoc;
  let mockAutoTable: ReturnType<typeof vi.fn<AutoTableFn>>;
  const mockRecord: HandoffRecord = DataFactory.createMockDailyRecord('2025-01-01', {
    beds: {
      R1: DataFactory.createMockPatient('R1', {
        patientName: 'John Doe',
        rut: '12.345.678-9',
        admissionDate: '2025-01-01',
        status: PatientStatus.ESTABLE,
        pathology: 'Diagnosis',
        devices: ['VVP#1'],
        handoffNoteDayShift: 'Day note',
      }),
    },
    nursesDayShift: ['Nurse A'],
    handoffDayChecklist: { escalaBraden: true },
  });

  const stubGlobalImage = (mode: 'load' | 'error') => {
    global.Image = class {
      onload?: () => void;
      onerror?: (error?: unknown) => void;
      src: string = '';
      constructor() {
        queueMicrotask(() => {
          if (mode === 'load') this.onload?.();
          else this.onerror?.(new Error('Fail'));
        });
      }
    } as unknown as typeof Image;
  };

  beforeEach(() => {
    vi.resetAllMocks();
    mockDoc = {
      internal: {
        pageSize: { width: 210, height: 297 },
      },
      setFont: vi.fn(),
      setFontSize: vi.fn(),
      setTextColor: vi.fn(),
      text: vi.fn(),
      addImage: vi.fn(),
      addPage: vi.fn(),
      setDrawColor: vi.fn(),
      setFillColor: vi.fn(),
      rect: vi.fn(),
      line: vi.fn(),
      setPage: vi.fn(),
      splitTextToSize: vi.fn(text => [text]),
      lastAutoTable: { finalY: 100 },
      getNumberOfPages: vi.fn(() => 1),
    } as unknown as JsPdfDoc;
    mockAutoTable = vi.fn<AutoTableFn>();

    stubGlobalImage('load');
    Object.defineProperty(global.document, 'createElement', {
      value: vi.fn().mockReturnValue({
        getContext: () => ({ drawImage: vi.fn() }),
        toDataURL: () => 'data:image/png;base64,mock',
      }),
      writable: true,
      configurable: true,
    });
  });

  it('builds nursing day PDF content including patients and movements summary', async () => {
    await renderHandoffPdfContent(
      mockDoc,
      mockRecord,
      false,
      'day' as ShiftType,
      { dayStart: '08:00', dayEnd: '20:00' },
      mockAutoTable
    );

    expect(mockDoc.text).toHaveBeenCalledWith(
      expect.stringContaining('ENTREGA TURNO ENFERMERIA - LARGO'),
      expect.any(Number),
      expect.any(Number)
    );
    const tableBody = mockAutoTable.mock.calls[0]?.[1]?.body as Array<Array<{ content?: string }>>;
    expect(tableBody.some(row => row[1]?.content?.includes('John Doe'))).toBe(true);
    expect(mockDoc.text).toHaveBeenCalledWith(
      'RESUMEN DE MOVIMIENTOS',
      expect.any(Number),
      expect.any(Number)
    );
  });

  it('handles missing logo gracefully', async () => {
    stubGlobalImage('error');
    const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await renderHandoffPdfContent(mockDoc, mockRecord, false, 'day', {}, mockAutoTable);

    expect(consoleSpy).toHaveBeenCalledWith(
      expect.stringContaining('[HandoffPdfLayout] Could not load logo for PDF'),
      expect.any(Error)
    );
    consoleSpy.mockRestore();
  });

  it('renders nursing night shift with CUDYR table parity', async () => {
    const nightRecord: HandoffRecord = {
      ...mockRecord,
      nursesNightShift: ['Nurse B'],
      handoffNightChecklist: { estadistica: true },
      handoffNovedadesNightShift: 'Night news',
    };

    await renderHandoffPdfContent(mockDoc, nightRecord, false, 'night', {}, mockAutoTable);

    expect(mockDoc.text).toHaveBeenCalledWith(
      expect.stringContaining('ENTREGA TURNO ENFERMERIA - NOCHE'),
      expect.any(Number),
      expect.any(Number)
    );
    expect(mockDoc.addPage).toHaveBeenCalled();
    expect(mockDoc.text).toHaveBeenCalledWith(
      expect.stringContaining('CUDYR'),
      expect.any(Number),
      expect.any(Number)
    );
  });

  it('handles empty patient list', async () => {
    const emptyRecord: HandoffRecord = { ...mockRecord, beds: {} };
    await renderHandoffPdfContent(mockDoc, emptyRecord, false, 'day', {}, mockAutoTable);
    const tableBody = mockAutoTable.mock.calls[0]?.[1]?.body as Array<Array<{ content?: string }>>;
    expect(tableBody[0]?.[0]?.content).toBe('No hay pacientes registrados.');
  });

  it('renders night novedades even when the table reaches the bottom of the page', async () => {
    mockDoc.lastAutoTable = { finalY: 280 };

    await renderHandoffPdfContent(
      mockDoc,
      {
        ...mockRecord,
        handoffNovedadesNightShift: 'Novedades noche importantes',
      },
      false,
      'night',
      {},
      mockAutoTable
    );

    expect(mockDoc.addPage).toHaveBeenCalled();
    expect(mockDoc.text).toHaveBeenCalledWith(
      'Novedades & Pendientes',
      expect.any(Number),
      expect.any(Number)
    );
    expect(mockDoc.splitTextToSize).toHaveBeenCalledWith(
      'Novedades noche importantes',
      expect.any(Number)
    );
  });

  it('uses day novedades as fallback in night backup PDFs when the night field is empty', async () => {
    await renderHandoffPdfContent(
      mockDoc,
      {
        ...mockRecord,
        handoffNovedadesDayShift: 'Texto visible por defecto en noche',
        handoffNovedadesNightShift: '',
      },
      false,
      'night',
      {},
      mockAutoTable
    );

    expect(mockDoc.splitTextToSize).toHaveBeenCalledWith(
      'Texto visible por defecto en noche',
      expect.any(Number)
    );
  });

  it('formats device days without losing a day across September DST and omits future or invalid install dates', async () => {
    const previousTz = process.env.TZ;
    process.env.TZ = 'America/Santiago';
    try {
      const dstRecord: HandoffRecord = DataFactory.createMockDailyRecord('2026-09-20', {
        beds: {
          R1: DataFactory.createMockPatient('R1', {
            patientName: 'Paciente DST',
            rut: '12.345.678-9',
            admissionDate: '2026-08-20',
            status: PatientStatus.ESTABLE,
            pathology: 'Diagnóstico',
            devices: ['VVP#1', 'CVC', 'CUP'],
            deviceDetails: {
              'VVP#1': { installationDate: '2026-08-20' },
              CVC: { installationDate: '2026-09-25' },
              CUP: { installationDate: 'invalid-date' },
            },
            handoffNoteDayShift: 'Nota',
          }),
        },
        nursesDayShift: ['Nurse A'],
      });

      await renderHandoffPdfContent(mockDoc, dstRecord, false, 'day', {}, mockAutoTable);

      const tableBody = mockAutoTable.mock.calls[0]?.[1]?.body as Array<Array<string>>;
      expect(tableBody[0]?.[4]).toBe('VVP#1 (32d), CVC, CUP');
    } finally {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
    }
  });
});
