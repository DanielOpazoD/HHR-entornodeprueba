import type { DailyRecord } from '@/types/domain/dailyRecord';
import { resolvePrimaryApplicationIssueMessage } from '@/shared/contracts/applicationOutcomeMessage';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { censusDatesThrough, censusMonthBlockReason } from '@/shared/census/censusMonthCoverage';
import { formatDateDDMMYYYY as formatDate } from '@/utils/dateDisplayUtils';
import { resolveSendingRecipients } from '@/features/census/email/controllers/censusEmailRecipientsController';
import { buildCensusWorkbookPlan } from '@/services/exporters/censusExcelSheetPlan';
import { buildCensusEmailBody } from '@/constants/email';
import {
  createApplicationFailed,
  createApplicationPartial,
  createApplicationSuccess,
} from '@/shared/contracts/applicationOutcomeFactories';
import type { ApplicationOutcome } from '@/shared/contracts/applicationOutcomeTypes';

import {
  defaultDailyRecordReadPort,
  type DailyRecordReadPort,
} from '@/application/ports/dailyRecordPort';
import {
  defaultCensusEmailDeliveryPort,
  type CensusEmailDeliveryPort,
} from '@/application/ports/censusEmailPort';
import type { CensusExportRecord } from '@/shared/contracts/censusExportRecord';
import { resolveCensusEmailBlockReason } from '@/shared/census/censusEmailPreflightPolicy';

export interface SendCensusEmailInput {
  currentDateString: string;
  nurseSignature: string;
  record: CensusExportRecord | null;
  recipients: string[];
  message: string;
  selectedYear: number;
  selectedMonth: number;
  selectedDay: number;
  testModeEnabled: boolean;
  testRecipient: string;
  isAdminUser: boolean;
}

export interface SendCensusEmailOutput {
  recipients: string[];
  backupUploaded: boolean;
}

export interface CensusEmailUseCaseDependencies {
  dailyRecordReadPort?: Pick<DailyRecordReadPort, 'initializeDay' | 'getMonthRecords'>;
  censusEmailDeliveryPort?: CensusEmailDeliveryPort;
}

export const resolveSendCensusConfirmation = (
  input: Pick<
    SendCensusEmailInput,
    'currentDateString' | 'recipients' | 'testModeEnabled' | 'testRecipient' | 'isAdminUser'
  >
): { ok: true; message: string } | { ok: false; error: string } => {
  const shouldUseTestMode = input.isAdminUser && input.testModeEnabled;
  const result = resolveSendingRecipients({
    recipients: input.recipients,
    shouldUseTestMode,
    testRecipient: input.testRecipient,
  });
  if (!result.ok) return result;
  return {
    ok: true,
    message: [
      `Enviar correo de censo del ${formatDate(input.currentDateString)}?`,
      `Destinatarios: ${result.recipients.join(', ')}`,
      shouldUseTestMode ? '(Modo prueba activo - solo se enviará al destinatario indicado)' : '',
      '¿Confirmas el envío?',
    ]
      .filter(Boolean)
      .join('\n'),
  };
};

export const executeSendCensusEmail = async (
  input: SendCensusEmailInput,
  dependencies: CensusEmailUseCaseDependencies = {}
): Promise<ApplicationOutcome<SendCensusEmailOutput | null>> => {
  const dailyRecordReadPort = dependencies.dailyRecordReadPort || defaultDailyRecordReadPort;
  const censusEmailDeliveryPort =
    dependencies.censusEmailDeliveryPort || defaultCensusEmailDeliveryPort;
  if (!input.record) {
    return createApplicationFailed(null, [
      { kind: 'validation', message: 'No hay datos del censo para enviar.' },
    ]);
  }
  const preflightBlockReason = resolveCensusEmailBlockReason(input.record, input.currentDateString);
  if (preflightBlockReason) {
    return createApplicationFailed(null, [{ kind: 'validation', message: preflightBlockReason }]);
  }

  const recipientsResult = resolveSendingRecipients({
    recipients: input.recipients,
    shouldUseTestMode: input.isAdminUser && input.testModeEnabled,
    testRecipient: input.testRecipient,
  });
  if (!recipientsResult.ok) {
    return createApplicationFailed(null, [{ kind: 'validation', message: recipientsResult.error }]);
  }

  try {
    const session = guardAuthoringSession();
    const throughDate = input.currentDateString;
    const integrityDates = censusDatesThrough(throughDate);
    if (
      throughDate !==
      [
        input.selectedYear,
        String(input.selectedMonth + 1).padStart(2, '0'),
        String(input.selectedDay).padStart(2, '0'),
      ].join('-')
    ) {
      return createApplicationFailed(null, [
        {
          kind: 'validation',
          message: 'Cambió la fecha del censo. Revisa el día antes de enviar.',
        },
      ]);
    }
    const readMonth = () =>
      dailyRecordReadPort.getMonthRecords(input.selectedYear, input.selectedMonth, throughDate);
    session.check();
    let monthRecords = await readMonth();
    const presentDates = new Set(monthRecords.map(record => record.date));
    let initialized = false;
    const issues: Array<{ kind: 'unknown'; message: string }> = [];
    for (const [index, date] of integrityDates.entries()) {
      if (presentDates.has(date)) continue;
      session.check();
      try {
        initialized = true;
        await dailyRecordReadPort.initializeDay(date, integrityDates[index - 1], {
          requireConfirmedAbsence: true,
        });
      } catch (error) {
        issues.push({
          kind: 'unknown',
          message:
            error instanceof Error
              ? `No se pudo inicializar ${date}: ${error.message}`
              : 'No se pudo inicializar ' + date + '.',
        });
      }
    }
    if (issues.length) return createApplicationFailed(null, issues);
    if (initialized) monthRecords = await readMonth();
    const finalMessage = input.message?.trim()
      ? input.message
      : buildCensusEmailBody(throughDate, input.nurseSignature);
    session.check();
    const coverageError = censusMonthBlockReason(monthRecords, throughDate);
    if (coverageError)
      return createApplicationFailed(null, [{ kind: 'validation', message: coverageError }]);
    const presentMonth = new Set(integrityDates);
    const filteredRecords = monthRecords.filter(record => presentMonth.has(record.date));
    const deliveryRecord = filteredRecords.find(record => record.date === input.currentDateString);
    const deliveryBlockReason = deliveryRecord
      ? resolveCensusEmailBlockReason(deliveryRecord, input.currentDateString)
      : 'No hay datos del día seleccionado para enviar.';
    if (deliveryBlockReason) {
      return createApplicationFailed(null, [{ kind: 'validation', message: deliveryBlockReason }]);
    }

    const fallbackCutoffMs = Date.now();
    const sendResult = await censusEmailDeliveryPort.sendEmailWithResult({
      date: input.currentDateString,
      recipients: recipientsResult.recipients,
      nursesSignature: input.nurseSignature || undefined,
      body: finalMessage,
    });
    if (sendResult.status !== 'success') {
      return createApplicationFailed(null, sendResult.issues, {
        userSafeMessage: sendResult.userSafeMessage,
      });
    }

    const recipients = recipientsResult.recipients;
    try {
      await uploadCensusBackup(
        censusEmailDeliveryPort,
        filteredRecords,
        throughDate,
        sendResult.data ?? fallbackCutoffMs,
        session.check
      );
      return createApplicationSuccess({ recipients, backupUploaded: true });
    } catch (error) {
      return createApplicationPartial({ recipients, backupUploaded: false }, [
        {
          kind: 'unknown',
          message:
            error instanceof Error
              ? `No se pudo respaldar la copia en la nube: ${error.message}`
              : 'No se pudo respaldar la copia en la nube.',
        },
      ]);
    }
  } catch (error) {
    return createApplicationFailed(null, [
      {
        kind: 'unknown',
        message: error instanceof Error ? error.message : 'No se pudo enviar el correo.',
      },
    ]);
  }
};

async function uploadCensusBackup(
  censusEmailDeliveryPort: CensusEmailDeliveryPort,
  filteredRecords: DailyRecord[],
  throughDate: string,
  cutoff: number,
  check: () => void
) {
  check();
  const workbookPlan = buildCensusWorkbookPlan({
    monthRecords: filteredRecords,
    currentDateString: throughDate,
    now: new Date(cutoff),
  });
  const { buildCensusMasterBinary } = await import('@/services/exporters/censusMasterWorkbook');
  check();
  const binary = await buildCensusMasterBinary(workbookPlan.records, {
    sheetDescriptors: workbookPlan.sheetDescriptors,
  });
  const excelBlob = new Blob([binary], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });

  check();
  const backupResult = await censusEmailDeliveryPort.uploadBackupWithResult(excelBlob, throughDate);
  if (backupResult.status !== 'success') {
    throw new Error(
      resolvePrimaryApplicationIssueMessage(
        backupResult.issues,
        'No se pudo respaldar la copia en la nube.'
      )
    );
  }
}
