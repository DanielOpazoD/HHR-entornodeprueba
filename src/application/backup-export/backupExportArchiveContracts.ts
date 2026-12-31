import type { ApplicationIssue } from '@/shared/contracts/applicationOutcomeTypes';
import type { DailyRecordHandoffPdfState as HandoffPdfRecord } from '@/types/domain/dailyRecordSlices';

export interface ExportHandoffPdfInput {
  canPrint?: () => boolean;
  record: HandoffPdfRecord | null;
  selectedShift: 'day' | 'night';
  isMedical?: boolean;
}

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const FALLBACK_HANDOFF_SHIFT = 'day' as const;

const toSafeString = (value: unknown): string =>
  typeof value === 'string' ? value : String(value ?? '');

const normalizeHandoffShift = (value: unknown): 'day' | 'night' =>
  value === 'night' || value === 'day' ? value : FALLBACK_HANDOFF_SHIFT;

const normalizeRecordDate = <T extends { date?: unknown }>(record: T): T => ({
  ...record,
  date: toSafeString(record.date).trim(),
});

export const normalizeExportHandoffPdfInput = (
  input: ExportHandoffPdfInput
): ExportHandoffPdfInput => ({
  ...input,
  selectedShift: normalizeHandoffShift(input.selectedShift),
  isMedical: Boolean(input.isMedical),
  record: input.record ? normalizeRecordDate(input.record) : null,
});

export const validateExportHandoffPdfInput = (input: ExportHandoffPdfInput): ApplicationIssue[] => {
  if (!input.record) {
    return [
      {
        kind: 'validation',
        code: 'backup/handoff-export-missing-record',
        message: 'No handoff record is available for PDF export.',
      },
    ];
  }
  if (!ISO_DATE_PATTERN.test(toSafeString(input.record.date))) {
    return [
      {
        kind: 'validation',
        code: 'backup/handoff-export-invalid-date',
        message: 'Handoff record date must follow ISO format YYYY-MM-DD.',
      },
    ];
  }
  return [];
};
