import type { RefObject } from 'react';
import type { UseCensusEmailDeliveryActionsParams } from '@/features/census/email/hooks/useCensusEmailDeliveryActions';
import { resolveUpcEmailBlockReason } from '@/features/census/domain/upcEvaluationPolicy';
import {
  isApplicationOutcomeNonFailure,
  isApplicationOutcomeSuccess,
  type ApplicationOutcome,
} from '@/shared/contracts/applicationOutcomeTypes';
import {
  joinApplicationIssueMessages,
  resolvePrimaryApplicationIssueMessage,
} from '@/shared/contracts/applicationOutcomeMessage';
import type { OperationalNotice } from '@/shared/feedback/operationalNoticePolicy';
import {
  buildSendCensusConfirmationMessage,
  executeSendCensusEmail,
} from '@/features/census/email/use-cases/sendCensusEmailUseCases';

interface CensusEmailOutcomePresentation {
  nextStatus: 'success' | 'error';
  error: string | null;
  alertTitle?: string;
  alertMessage?: string;
  state?: OperationalNotice['state'];
  actionRequired?: boolean;
}

export const resolveCensusEmailSendOutcomePresentation = <T>(
  result: ApplicationOutcome<T>,
  options: {
    fallbackErrorMessage: string;
    partialTitle: string;
    errorTitle: string;
    validationTitle?: string;
    shouldUseValidationTitle?: boolean;
  }
): CensusEmailOutcomePresentation => {
  if (isApplicationOutcomeSuccess(result)) {
    return {
      nextStatus: 'success',
      error: null,
      state: 'ok',
      actionRequired: false,
    };
  }

  if (isApplicationOutcomeNonFailure(result)) {
    return {
      nextStatus: 'success',
      error: null,
      alertTitle: options.partialTitle,
      alertMessage: joinApplicationIssueMessages(result.issues),
      state: result.status === 'partial' ? 'pending' : 'degraded',
      actionRequired: false,
    };
  }

  const errorMessage = resolvePrimaryApplicationIssueMessage(
    result.issues,
    options.fallbackErrorMessage
  );
  const useValidationTitle =
    options.shouldUseValidationTitle && result.issues[0]?.kind === 'validation';

  return {
    nextStatus: 'error',
    error: errorMessage,
    alertTitle: useValidationTitle ? options.validationTitle : options.errorTitle,
    alertMessage: errorMessage,
    state: 'blocked',
    actionRequired: true,
  };
};

type DeliveryParams = Omit<UseCensusEmailDeliveryActionsParams, 'status' | 'record'> & {
  latestContext: RefObject<
    Pick<UseCensusEmailDeliveryActionsParams, 'record' | 'currentDateString'>
  >;
};

export const deliverCensusEmail = async ({
  currentDateString,
  nurseSignature,
  selectedYear,
  selectedMonth,
  selectedDay,
  user,
  role,
  recipients,
  message,
  testModeEnabled,
  testRecipient,
  isAdminUser,
  setStatus,
  setError,
  confirm,
  alert,
  latestContext,
}: DeliveryParams): Promise<void> => {
  const confirmed = await confirm({
    title: 'Confirmar Envío de Censo',
    message: buildSendCensusConfirmationMessage({
      currentDateString,
      recipients,
      testModeEnabled,
      testRecipient,
      isAdminUser,
    }),
    confirmText: 'Aceptar',
    cancelText: 'Cancelar',
    variant: 'info',
  });
  if (!confirmed) return;
  const latest = latestContext.current;
  const finalBlockReason =
    latest.currentDateString !== currentDateString
      ? 'El censo cambió de fecha. Revisa el día antes de enviar.'
      : resolveUpcEmailBlockReason(latest.record, currentDateString);
  if (finalBlockReason) {
    setError(finalBlockReason);
    setStatus('error');
    await alert(finalBlockReason, 'Envío bloqueado');
    return;
  }

  setError(null);
  setStatus('loading');

  const result = await executeSendCensusEmail({
    record: latest.record,
    currentDateString,
    nurseSignature,
    selectedYear,
    selectedMonth,
    selectedDay,
    user,
    role,
    recipients,
    message,
    testModeEnabled,
    testRecipient,
    isAdminUser,
  });

  const presentation = resolveCensusEmailSendOutcomePresentation(result, {
    fallbackErrorMessage: 'No se pudo enviar el correo.',
    partialTitle: 'Envío completado con advertencias',
    errorTitle: 'Error al enviar',
    validationTitle: 'Modo prueba',
    shouldUseValidationTitle: isAdminUser && testModeEnabled,
  });

  setError(presentation.error);
  setStatus(presentation.nextStatus);
  if (presentation.alertMessage) {
    await alert(presentation.alertMessage, presentation.alertTitle);
  }
};
