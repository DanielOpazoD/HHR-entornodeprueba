import { beforeEach, describe, expect, it, vi } from 'vitest';
import { executeExportHandoffPdf } from '@/application/backup-export/backupExportArchiveUseCases';

const { generateHandoffPdf } = vi.hoisted(() => ({
  generateHandoffPdf: vi.fn(),
}));

vi.mock('@/services/pdf/handoffPdfGenerator', () => ({
  generateHandoffPdf,
}));

const createHandoffRecord = (date = '2026-03-29') =>
  ({
    date,
    handoffNovedadesDayShift: '',
    handoffNovedadesNightShift: '',
  }) as never;

describe('backupExportArchiveUseCases', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    generateHandoffPdf.mockReset();
    generateHandoffPdf.mockResolvedValue(new Blob(['pdf']));
  });

  it('generates the paginated handoff PDF for local exports', async () => {
    const outcome = await executeExportHandoffPdf({
      record: createHandoffRecord('2026-03-29'),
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

  it('guides retry without exposing internal print failures', async () => {
    generateHandoffPdf.mockRejectedValueOnce(new Error('synthetic print failure'));
    const print = await executeExportHandoffPdf({
      record: createHandoffRecord(),
      selectedShift: 'day',
    });
    expect(print.status).toBe('failed');
    expect(print.issues[0].userSafeMessage).toContain('Imprimir');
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
      record: createHandoffRecord('2026/03/29'),
      selectedShift: 'night',
      isMedical: false,
    });

    expect(outcome.status).toBe('failed');
    expect(outcome.reason).toBe('backup_export_handoff_pdf_invalid_input');
    expect(generateHandoffPdf).not.toHaveBeenCalled();
  });
});
