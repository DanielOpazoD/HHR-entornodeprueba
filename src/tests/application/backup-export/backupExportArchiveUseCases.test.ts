import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import { defaultCensusEmailDeliveryPort } from '@/application/ports/censusEmailPort';
import { buildCensusMasterBinary } from '@/services/exporters/censusMasterWorkbook';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  executeBackupHandoffPdf,
  executeBackupCensusExcel,
  executeExportHandoffPdf,
} from '@/application/backup-export/backupExportArchiveUseCases';
import * as dailyRecordStaffing from '@/services/staff/dailyRecordStaffing';
import { defaultDailyRecordReadPort } from '@/application/ports/dailyRecordPort';
import * as criticalFieldsValidator from '@/services/validation/criticalFieldsValidator';

const {
  generateHandoffPdf,
  createHandoffPdfBlob,
  uploadPdfWithResult,
  uploadCudyrExcelWithResult,
  generateCudyrMonthlyExcelBlob,
} = vi.hoisted(() => ({
  generateHandoffPdf: vi.fn(),
  createHandoffPdfBlob: vi.fn(),
  uploadPdfWithResult: vi.fn(),
  uploadCudyrExcelWithResult: vi.fn(),
  generateCudyrMonthlyExcelBlob: vi.fn(),
}));

vi.mock('@/services/exporters/censusMasterWorkbook', () => ({ buildCensusMasterBinary: vi.fn() }));

vi.mock('@/services/pdf/handoffPdfGenerator', () => ({
  generateHandoffPdf,
  createHandoffPdfBlob,
}));

vi.mock('@/services/backup/pdfStorageService', () => ({
  uploadPdfWithResult,
}));

vi.mock('@/services/cudyr/cudyrExportService', () => ({
  generateCudyrMonthlyExcelBlob,
}));

vi.mock('@/services/backup/cudyrStorageService', () => ({
  uploadCudyrExcelWithResult,
}));

const createBackupRecord = (date = '2026-03-29') =>
  ({
    date,
    handoffNovedadesDayShift: '',
    handoffNovedadesNightShift: '',
  }) as never;

describe('backupExportArchiveUseCases', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    generateHandoffPdf.mockReset();
    createHandoffPdfBlob.mockReset();
    uploadPdfWithResult.mockReset();
    uploadCudyrExcelWithResult.mockReset();
    generateCudyrMonthlyExcelBlob.mockReset();

    createHandoffPdfBlob.mockResolvedValue(new Blob(['pdf']));

    vi.spyOn(dailyRecordStaffing, 'resolveHandoffShiftStaff').mockReturnValue({
      delivers: ['Enfermera A'],
      receives: ['Enfermera B'],
    });
    vi.spyOn(criticalFieldsValidator, 'validateCriticalFields').mockReturnValue({
      isValid: true,
      issues: [],
      issueCount: 0,
    });
    uploadPdfWithResult.mockResolvedValue({ status: 'success', data: 'https://pdf.local' });
    uploadCudyrExcelWithResult.mockResolvedValue({
      status: 'success',
      data: 'https://cudyr.local',
    });
    generateCudyrMonthlyExcelBlob.mockResolvedValue(new Blob(['cudyr']));
  });

  it('generates the paginated handoff PDF for local exports', async () => {
    const outcome = await executeExportHandoffPdf({
      record: {
        date: '2026-03-29',
        handoffNovedadesDayShift: '',
        handoffNovedadesNightShift: '',
      } as never,
      selectedShift: 'day',
      isMedical: false,
    });

    expect(generateHandoffPdf).toHaveBeenCalledWith(
      expect.objectContaining({ date: '2026-03-29' }),
      false,
      'day',
      expect.any(Object),
      expect.any(Function)
    );
    expect(outcome.status).toBe('success');
  });

  it('orienta el reintento sin exponer errores internos de impresión o de CUDYR', async () => {
    generateHandoffPdf.mockRejectedValueOnce(new Error('synthetic print failure'));
    const print = await executeExportHandoffPdf({
      record: createBackupRecord(),
      selectedShift: 'day',
    });
    expect(print.issues[0].userSafeMessage).toContain('Imprimir');
    generateCudyrMonthlyExcelBlob.mockRejectedValueOnce(new Error('synthetic excel failure'));
    const backup = await executeBackupHandoffPdf({
      record: createBackupRecord(),
      selectedShift: 'night',
    });
    expect(backup.status).toBe('partial');
    expect(backup.issues[0].userSafeMessage).toMatch(/PDF guardado.*vuelve a guardar.*CUDYR/);
  });

  it('fails gracefully when there is no record to print', async () => {
    const outcome = await executeExportHandoffPdf({
      record: null,
      selectedShift: 'day',
    });

    expect(outcome.status).toBe('failed');
    expect(outcome.reason).toBe('backup_export_handoff_pdf_invalid_input');
    expect(generateHandoffPdf).not.toHaveBeenCalled();
  });

  it('fails fast for invalid handoff export date before generating pdf', async () => {
    const outcome = await executeExportHandoffPdf({
      record: {
        date: '2026/03/29',
        handoffNovedadesDayShift: '',
        handoffNovedadesNightShift: '',
      } as never,
      selectedShift: 'night',
      isMedical: false,
    });

    expect(outcome.status).toBe('failed');
    expect(outcome.reason).toBe('backup_export_handoff_pdf_invalid_input');
    expect(generateHandoffPdf).not.toHaveBeenCalled();
  });

  it('fails fast for invalid handoff backup input before resolving staff or validating fields', async () => {
    const resolveStaffSpy = vi.spyOn(dailyRecordStaffing, 'resolveHandoffShiftStaff');
    const validateCriticalFieldsSpy = vi.spyOn(criticalFieldsValidator, 'validateCriticalFields');

    const outcome = await executeBackupHandoffPdf({
      selectedShift: 'night',
      record: { date: '2026/04/20' } as never,
    });

    expect(outcome.status).toBe('failed');
    expect(outcome.reason).toBe('backup_handoff_pdf_invalid_input');
    expect(resolveStaffSpy).not.toHaveBeenCalled();
    expect(validateCriticalFieldsSpy).not.toHaveBeenCalled();
  });

  it('fails fast for invalid census backup input before reading month records', async () => {
    const monthRecordsSpy = vi.spyOn(defaultDailyRecordReadPort, 'getMonthRecords');

    const outcome = await executeBackupCensusExcel({
      selectedYear: 2026,
      selectedMonth: 12,
      selectedDay: 20,
      currentDateString: '2026-04-20',
      record: null,
    });

    expect(outcome.status).toBe('failed');
    expect(outcome.reason).toBe('backup_census_excel_invalid_input');
    expect(monthRecordsSpy).not.toHaveBeenCalled();
  });

  it.each(['complete', 'gap', 'missing today', 'session', 'selection'])(
    'archives only the complete authorised census (%s)',
    async scenario => {
      const days = [1, 2, 3, 4].map(n => ({ date: '2026-03-0' + n, beds: {} }));
      const records = days.filter(
        (_, i) => !((scenario === 'gap' && i === 1) || (scenario === 'missing today' && i === 2))
      );
      const read = vi
        .spyOn(defaultDailyRecordReadPort, 'getMonthRecords')
        .mockResolvedValue(records as never);
      const upload = vi
        .spyOn(defaultCensusEmailDeliveryPort, 'uploadBackupWithResult')
        .mockResolvedValue({ status: 'success', issues: [], data: undefined });
      let current = true;
      const build = vi
        .mocked(buildCensusMasterBinary)
        .mockReset()
        .mockImplementation(async () => {
          if (scenario === 'session') setSessionGeneration('other');
          if (scenario === 'selection') current = false;
          return new Uint8Array([1]);
        });
      try {
        const result = await executeBackupCensusExcel({
          selectedYear: 2026,
          selectedMonth: 2,
          selectedDay: 3,
          currentDateString: '2026-03-03',
          record: days[2] as never,
          isCurrent: () => current,
        });
        expect(read).toHaveBeenCalledWith(2026, 2, '2026-03-03');
        expect(result.status).toBe(scenario === 'complete' ? 'success' : 'failed');
        expect(upload).toHaveBeenCalledTimes(scenario === 'complete' ? 1 : 0);
        if (scenario === 'complete') expect(build).toHaveBeenCalledWith(days.slice(0, 3));
        if (scenario === 'gap' || scenario === 'missing today') {
          expect(build).not.toHaveBeenCalled();
          expect(result.issues[0].message).toContain(
            scenario === 'gap' ? '02-03-2026' : '03-03-2026'
          );
        }
      } finally {
        setSessionGeneration(null);
      }
    }
  );
  it('prints and archives the same PDF once, without rebuilding it', async () => {
    const pdf = new Blob(['original']);
    generateHandoffPdf.mockResolvedValueOnce(pdf);
    const record = createBackupRecord();
    const result = await executeBackupHandoffPdf({ record, selectedShift: 'day', print: true });
    expect(result.status).toBe('success');
    expect(generateHandoffPdf).toHaveBeenCalledOnce();
    expect(createHandoffPdfBlob).not.toHaveBeenCalled();
    expect(uploadPdfWithResult.mock.calls[0][0]).toBe(pdf);
  });
  it('keeps printing available when staffing blocks the archive', async () => {
    vi.mocked(dailyRecordStaffing.resolveHandoffShiftStaff).mockReturnValueOnce({
      delivers: [],
      receives: [],
    });
    generateHandoffPdf.mockResolvedValueOnce(new Blob(['original']));
    const result = await executeBackupHandoffPdf({
      record: createBackupRecord(),
      selectedShift: 'day',
      print: true,
    });
    expect(result.status).toBe('failed');
    expect(generateHandoffPdf).toHaveBeenCalledOnce();
    expect(uploadPdfWithResult).not.toHaveBeenCalled();
  });
  it('stops before upload if the selected handoff changed during generation', async () => {
    generateHandoffPdf.mockResolvedValueOnce(new Blob(['original']));
    const result = await executeBackupHandoffPdf({
      record: createBackupRecord(),
      selectedShift: 'day',
      print: true,
      canPrint: () => false,
    });
    expect(result.status).toBe('failed');
    expect(uploadPdfWithResult).not.toHaveBeenCalled();
  });
  it('maps PDF backup permission failures to a typed failed outcome', async () => {
    uploadPdfWithResult.mockResolvedValue({
      status: 'permission_denied',
      data: null,
      error: new Error('storage forbidden'),
    });

    const outcome = await executeBackupHandoffPdf({
      selectedShift: 'day',
      record: createBackupRecord(),
    });

    expect(outcome.status).toBe('failed');
    expect(outcome.reason).toBe('backup_handoff_pdf_storage_failed');
    expect(outcome.issues[0]).toEqual(
      expect.objectContaining({
        kind: 'permission',
        code: 'backup/pdf-upload-failed',
        userSafeMessage:
          'Sin permiso para respaldar el PDF. Puedes imprimir la entrega y pedir al administrador que revise tu acceso.',
        retryable: false,
      })
    );
  });

  it('conserva el PDF y evita subir CUDYR si cambia el turno mientras se genera el Excel', async () => {
    let current = true;
    generateCudyrMonthlyExcelBlob.mockImplementationOnce(async () => {
      current = false;
      return new Blob(['demo']);
    });
    const result = await executeBackupHandoffPdf({
      record: createBackupRecord(),
      selectedShift: 'night',
      canPrint: () => current,
    });
    expect(result.status).toBe('partial');
    expect(uploadPdfWithResult).toHaveBeenCalledOnce();
    expect(uploadCudyrExcelWithResult).not.toHaveBeenCalled();
  });

  it('keeps the PDF backup as partial when the night CUDYR companion upload is denied', async () => {
    uploadCudyrExcelWithResult.mockResolvedValue({
      status: 'permission_denied',
      data: null,
      error: new Error('cudyr forbidden'),
    });

    const outcome = await executeBackupHandoffPdf({
      selectedShift: 'night',
      record: createBackupRecord(),
    });

    expect(outcome.status).toBe('partial');
    expect(outcome.data).toEqual({ shift: 'night', createdCudyrBackup: false });
    expect(outcome.issues[0]).toEqual(
      expect.objectContaining({
        kind: 'permission',
        code: 'backup/cudyr-upload-failed',
        userSafeMessage:
          'PDF guardado. Pide al administrador que revise tu permiso para respaldar CUDYR.',
      })
    );
  });
});
