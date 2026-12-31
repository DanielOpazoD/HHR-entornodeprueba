import { guardAuthoringSession } from '@/services/session/authoringSession';
import {
  createApplicationFailed,
  createApplicationSuccess,
} from '@/shared/contracts/applicationOutcomeFactories';
import type { ApplicationOutcome } from '@/shared/contracts/applicationOutcomeTypes';
import { getShiftSchedule } from '@/utils/clinicalDayUtils';
import {
  type ExportHandoffPdfInput,
  normalizeExportHandoffPdfInput,
  validateExportHandoffPdfInput,
} from './backupExportArchiveContracts';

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
