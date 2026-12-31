import { describe, expect, it } from 'vitest';
import {
  normalizeExportHandoffPdfInput,
  validateExportHandoffPdfInput,
} from '@/application/backup-export/backupExportArchiveContracts';

describe('backupExportArchiveContracts', () => {
  it('normalizes handoff export input shift, date and medical flag', () => {
    const normalized = normalizeExportHandoffPdfInput({
      selectedShift: 'other' as never,
      isMedical: 1 as never,
      record: { date: ' 2026-04-20 ' } as never,
    });

    expect(normalized.selectedShift).toBe('day');
    expect(normalized.isMedical).toBe(true);
    expect(normalized.record?.date).toBe('2026-04-20');
  });

  it('validates missing handoff export record', () => {
    const issues = validateExportHandoffPdfInput({
      selectedShift: 'day',
      isMedical: false,
      record: null,
    });

    expect(issues.map(issue => issue.code)).toEqual(['backup/handoff-export-missing-record']);
  });

  it('validates handoff export date format', () => {
    const issues = validateExportHandoffPdfInput({
      selectedShift: 'night',
      record: { date: '2026/04/20' } as never,
    });

    expect(issues.map(issue => issue.code)).toEqual(['backup/handoff-export-invalid-date']);
  });
});
