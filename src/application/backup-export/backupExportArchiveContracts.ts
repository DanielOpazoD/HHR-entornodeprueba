import type { ApplicationIssue } from '@/shared/contracts/applicationOutcomeTypes';
import type { CensusExportRecord } from '@/shared/contracts/censusExportRecord';
import type { DailyRecordHandoffPdfState as HandoffPdfRecord } from '@/types/domain/dailyRecordSlices';
import type { DailyRecordCriticalValidationState } from '@/types/domain/dailyRecordSlices';
import type { DailyRecordCudyrExportState } from '@/types/domain/dailyRecordSlices';

type HandoffBackupRecord = HandoffPdfRecord &
  DailyRecordCriticalValidationState &
  DailyRecordCudyrExportState;

export interface BackupCensusExcelInput {
  isCurrent?: () => boolean;
  selectedYear: number;
  selectedMonth: number;
  selectedDay: number;
  currentDateString: string;
  record: CensusExportRecord | null;
}

export interface ExportHandoffPdfInput {
  canPrint?: () => boolean;
  record: HandoffPdfRecord | null;
  selectedShift: 'day' | 'night';
  isMedical?: boolean;
}

export interface BackupHandoffPdfInput {
  print?: boolean;
  canPrint?: () => boolean;
  record: HandoffBackupRecord | null;
  selectedShift: 'day' | 'night';
}

export interface BackupHandoffPdfOutput {
  shift: 'day' | 'night';
  createdCudyrBackup: boolean;
}

const MIN_SUPPORTED_YEAR = 2000;
const MAX_SUPPORTED_YEAR = 2100;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const FALLBACK_HANDOFF_SHIFT = 'day' as const;

const toSafeInteger = (value: number): number => {
  if (!Number.isFinite(value)) return 0;
  return Math.trunc(value);
};

const toSafeString = (value: unknown): string =>
  typeof value === 'string' ? value : String(value ?? '');

const normalizeHandoffShift = (value: unknown): 'day' | 'night' =>
  value === 'night' || value === 'day' ? value : FALLBACK_HANDOFF_SHIFT;

const normalizeRecordDate = <T extends { date?: unknown }>(record: T): T => ({
  ...record,
  date: toSafeString(record.date).trim(),
});

const hasIsoDateFormat = (value: string): boolean => ISO_DATE_PATTERN.test(value);

export const normalizeBackupCensusExcelInput = (
  input: BackupCensusExcelInput
): BackupCensusExcelInput => ({
  ...input,
  selectedYear: toSafeInteger(input.selectedYear),
  selectedMonth: toSafeInteger(input.selectedMonth),
  selectedDay: toSafeInteger(input.selectedDay),
  currentDateString: input.currentDateString.trim(),
});

const buildExpectedDateFromSelection = (input: BackupCensusExcelInput): string =>
  `${input.selectedYear}-${String(input.selectedMonth + 1).padStart(2, '0')}-${String(
    input.selectedDay
  ).padStart(2, '0')}`;

export const validateBackupCensusExcelInput = (
  input: BackupCensusExcelInput
): ApplicationIssue[] => {
  const issues: ApplicationIssue[] = [];

  if (input.selectedYear < MIN_SUPPORTED_YEAR || input.selectedYear > MAX_SUPPORTED_YEAR) {
    issues.push({
      kind: 'validation',
      code: 'backup/census-invalid-year',
      message: 'Selected year is outside supported range.',
    });
  }

  if (input.selectedMonth < 0 || input.selectedMonth > 11) {
    issues.push({
      kind: 'validation',
      code: 'backup/census-invalid-month',
      message: 'Selected month must be between 0 and 11.',
    });
  }

  if (input.selectedDay < 1 || input.selectedDay > 31) {
    issues.push({
      kind: 'validation',
      code: 'backup/census-invalid-day',
      message: 'Selected day must be between 1 and 31.',
    });
  }

  if (!ISO_DATE_PATTERN.test(input.currentDateString)) {
    issues.push({
      kind: 'validation',
      code: 'backup/census-invalid-date-format',
      message: 'Current date must follow ISO format YYYY-MM-DD.',
    });
  }

  if (issues.length > 0) {
    return issues;
  }

  const expectedDate = buildExpectedDateFromSelection(input);
  if (input.currentDateString !== expectedDate) {
    issues.push({
      kind: 'validation',
      code: 'backup/census-date-mismatch',
      message: 'Selected date fields do not match the active date string.',
    });
  }

  if (input.record && input.record.date !== input.currentDateString) {
    issues.push({
      kind: 'validation',
      code: 'backup/census-record-date-mismatch',
      message: 'Record date does not match the active export date.',
    });
  }

  return issues;
};

const validateHandoffPdfInput = (
  record: { date?: unknown } | null,
  prefix: 'handoff-export' | 'handoff-backup',
  missingMessage: string,
  invalidDateMessage: string
): ApplicationIssue[] => {
  if (!record) {
    return [
      { kind: 'validation', code: `backup/${prefix}-missing-record`, message: missingMessage },
    ];
  }
  if (!hasIsoDateFormat(toSafeString(record.date))) {
    return [
      { kind: 'validation', code: `backup/${prefix}-invalid-date`, message: invalidDateMessage },
    ];
  }
  return [];
};

export const normalizeExportHandoffPdfInput = (
  input: ExportHandoffPdfInput
): ExportHandoffPdfInput => ({
  ...input,
  selectedShift: normalizeHandoffShift(input.selectedShift),
  isMedical: Boolean(input.isMedical),
  record: input.record ? normalizeRecordDate(input.record) : null,
});

export const validateExportHandoffPdfInput = (input: ExportHandoffPdfInput): ApplicationIssue[] =>
  validateHandoffPdfInput(
    input.record,
    'handoff-export',
    'No handoff record is available for PDF export.',
    'Handoff record date must follow ISO format YYYY-MM-DD.'
  );

export const normalizeBackupHandoffPdfInput = (
  input: BackupHandoffPdfInput
): BackupHandoffPdfInput => ({
  ...input,
  selectedShift: normalizeHandoffShift(input.selectedShift),
  record: input.record ? normalizeRecordDate(input.record) : null,
});

export const validateBackupHandoffPdfInput = (input: BackupHandoffPdfInput): ApplicationIssue[] =>
  validateHandoffPdfInput(
    input.record,
    'handoff-backup',
    'No handoff record is available for backup.',
    'Handoff backup record date must follow ISO format YYYY-MM-DD.'
  );
