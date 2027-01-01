import { guardAuthoringSession } from '@/services/session/authoringSession';
import {
  createApplicationFailed,
  createApplicationSuccess,
} from '@/shared/contracts/applicationOutcomeFactories';
import type {
  ApplicationIssue,
  ApplicationOutcome,
} from '@/shared/contracts/applicationOutcomeTypes';
import type { DailyRecordHandoffPdfState as HandoffPdfRecord } from '@/types/domain/dailyRecordSlices';
import { getShiftSchedule } from '@/utils/clinicalDayUtils';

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

export const executeExportHandoffPdf = async (
  input: ExportHandoffPdfInput
): Promise<ApplicationOutcome<Blob | null>> => {
  const normalizedInput = normalizeExportHandoffPdfInput(input);
  const inputIssues = validateExportHandoffPdfInput(normalizedInput);
  if (inputIssues.length > 0) {
    return createApplicationFailed(null, inputIssues, {
      reason: 'backup_export_handoff_pdf_invalid_input',
      userSafeMessage: 'Revisa el registro seleccionado antes de exportar el PDF.',
      retryable: false,
      severity: 'info',
    });
  }
  if (!normalizedInput.record) {
    return createApplicationFailed(
      null,
      [
        {
          kind: 'validation',
          code: 'backup/handoff-export-missing-record',
          message: 'No handoff record is available for PDF export.',
        },
      ],
      {
        reason: 'backup_export_handoff_pdf_invalid_input',
        userSafeMessage: 'Revisa el registro seleccionado antes de exportar el PDF.',
        retryable: false,
        severity: 'info',
      }
    );
  }

  try {
    const session = guardAuthoringSession();
    // Handoff local export uses the generated PDF pipeline instead of window.print()
    // so pagination stays stable ("Pagina X de Y") across localhost/Netlify/browser contexts.
    const { generateHandoffPdf } = await import('@/services/pdf/handoffPdfGenerator');
    const schedule = getShiftSchedule(normalizedInput.record.date);
    session.check();
    const pdf = await generateHandoffPdf(
      normalizedInput.record,
      Boolean(normalizedInput.isMedical),
      normalizedInput.selectedShift,
      schedule,
      () => session.isCurrent() && (input.canPrint?.() ?? true)
    );
    return createApplicationSuccess(pdf);
  } catch (error) {
    return createApplicationFailed(null, [
      {
        kind: 'unknown',
        message: error instanceof Error ? error.message : 'Error al generar el PDF.',
        userSafeMessage: 'Verifica la fecha y el turno de la entrega y vuelve a pulsar Imprimir.',
      },
    ]);
  }
};
