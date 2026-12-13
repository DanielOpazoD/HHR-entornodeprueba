import { guardAuthoringSession } from '@/services/session/authoringSession';
import { censusDatesThrough, censusMonthBlockReason } from '@/shared/census/censusMonthCoverage';
import { formatDateDDMMYYYY as formatDate } from '@/utils/dateDisplayUtils';
import { resolveSendingRecipients } from '@/features/census/email/controllers/censusEmailRecipientsController';
import { buildCensusWorkbookPlan } from '@/services/exporters/censusExcelSheetPlan';
import {
  buildCensusEmailConfirmationText,
  resolveFinalCensusEmailMessage,
} from '@/features/census/email/controllers/censusEmailSendController';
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
import { resolveUpcEmailBlockReason } from '@/shared/census/upcEvaluationPolicy';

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
  const recipientsResult = resolveSendingRecipients({
    recipients: input.recipients,
    shouldUseTestMode: input.isAdminUser && input.testModeEnabled,
    testRecipient: input.testRecipient,
  });

  if (!recipientsResult.ok) return recipientsResult;
  return {
    ok: true,
    message: buildCensusEmailConfirmationText({
      currentDateString: input.currentDateString,
      recipients: recipientsResult.recipients,
      shouldUseTestMode: input.isAdminUser && input.testModeEnabled,
      formatDate,
    }),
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
  const upcBlockReason = resolveUpcEmailBlockReason(input.record, input.currentDateString);
  if (upcBlockReason) {
    return createApplicationFailed(null, [{ kind: 'validation', message: upcBlockReason }]);
  }

  const recipientsResult = resolveSendingRecipients({
    recipients: input.recipients,
    shouldUseTestMode: input.isAdminUser && input.testModeEnabled,
    testRecipient: input.testRecipient,
  });
  if (!recipientsResult.ok) {
    return createApplicationFailed(null, [{ kind: 'validation', message: recipientsResult.error }]);
  }

  const issues: Array<{ kind: 'unknown'; message: string }> = [];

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
    session.check();
    const firstMonthRead = await dailyRecordReadPort.getMonthRecords(
      input.selectedYear,
      input.selectedMonth,
      throughDate
    );
    const presentDates = new Set(firstMonthRead.map(record => record.date));
    let missingAny = false;
    for (let index = 0; index < integrityDates.length; index += 1) {
      const date = integrityDates[index];
      if (!date || presentDates.has(date)) continue;
      session.check();
      missingAny = true;
      const previousDate = index > 0 ? integrityDates[index - 1] : undefined;
      try {
        await dailyRecordReadPort.initializeDay(date, previousDate, {
          requireConfirmedAbsence: true,
        });
      } catch (errorOnInitialize) {
        issues.push({
          kind: 'unknown',
          message:
            errorOnInitialize instanceof Error
              ? `No se pudo inicializar ${date}: ${errorOnInitialize.message}`
              : `No se pudo inicializar ${date}.`,
        });
      }
    }

    if (issues.length > 0) return createApplicationFailed(null, issues);

    const finalMessage = resolveFinalCensusEmailMessage({
      message: input.message,
      currentDateString: input.currentDateString,
      nurseSignature: input.nurseSignature,
    });
    const monthRecords = missingAny
      ? await dailyRecordReadPort.getMonthRecords(
          input.selectedYear,
          input.selectedMonth,
          throughDate
        )
      : firstMonthRead;
    session.check();
    const coverageError = censusMonthBlockReason(monthRecords, throughDate);
    if (coverageError)
      return createApplicationFailed(null, [{ kind: 'validation', message: coverageError }]);
    const presentMonth = new Set(integrityDates);
    const filteredRecords = monthRecords.filter(record => presentMonth.has(record.date));
    const deliveryRecord = filteredRecords.find(record => record.date === input.currentDateString);
    const deliveryBlockReason = deliveryRecord
      ? resolveUpcEmailBlockReason(deliveryRecord, input.currentDateString)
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

    let backupUploaded = true;
    try {
      session.check();
      const workbookPlan = buildCensusWorkbookPlan({
        monthRecords: filteredRecords,
        currentDateString: throughDate,
        now: new Date(sendResult.data ?? fallbackCutoffMs),
      });
      const { buildCensusMasterBinary } = await import('@/services/exporters/censusMasterWorkbook');
      session.check();
      const binary = await buildCensusMasterBinary(workbookPlan.records, {
        sheetDescriptors: workbookPlan.sheetDescriptors,
      });
      const excelBlob = new Blob([binary], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });

      session.check();
      const backupResult = await censusEmailDeliveryPort.uploadBackupWithResult(
        excelBlob,
        input.currentDateString
      );
      if (backupResult.status !== 'success') {
        throw new Error(
          backupResult.issues[0]?.userSafeMessage ||
            backupResult.issues[0]?.message ||
            'No se pudo respaldar la copia en la nube.'
        );
      }
    } catch (backupError) {
      backupUploaded = false;
      issues.push({
        kind: 'unknown',
        message:
          backupError instanceof Error
            ? `No se pudo respaldar la copia en la nube: ${backupError.message}`
            : 'No se pudo respaldar la copia en la nube.',
      });
    }

    const output = {
      recipients: recipientsResult.recipients,
      backupUploaded,
    };

    if (issues.length > 0) {
      return createApplicationPartial(output, issues);
    }

    return createApplicationSuccess(output);
  } catch (error) {
    return createApplicationFailed(null, [
      {
        kind: 'unknown',
        message: error instanceof Error ? error.message : 'No se pudo enviar el correo.',
      },
    ]);
  }
};
