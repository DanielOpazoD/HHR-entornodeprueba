import { onSessionChange } from '@/services/session/sessionStorageTransition';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import type { RefObject } from 'react';
import type { UseCensusEmailDeliveryActionsParams } from '@/features/census/email/hooks/useCensusEmailDeliveryActions';
import {
  resolveCensusEmailAdvisories,
  resolveCensusEmailBlockReason,
} from '@/shared/census/censusEmailPreflightPolicy';
import {
  isApplicationOutcomeNonFailure,
  isApplicationOutcomeSuccess,
  type ApplicationOutcome,
} from '@/shared/contracts/applicationOutcomeTypes';
import {
  joinApplicationIssueMessages,
  resolvePrimaryApplicationIssueMessage,
} from '@/shared/contracts/applicationOutcomeMessage';
import {
  resolveSendCensusConfirmation,
  executeSendCensusEmail,
} from '@/features/census/email/use-cases/sendCensusEmailUseCases';
import { resolveSendingRecipients } from '@/features/census/email/controllers/censusEmailRecipientsController';

type DeliveryParams = Omit<UseCensusEmailDeliveryActionsParams, 'status' | 'record'> & {
  latestContext: RefObject<
    Pick<UseCensusEmailDeliveryActionsParams, 'record' | 'currentDateString'>
  >;
};

function showDeliveryResult(
  result: ApplicationOutcome<unknown>,
  testMode: boolean,
  { setStatus, warning, error }: Pick<DeliveryParams, 'warning' | 'error' | 'setStatus'>
) {
  if (isApplicationOutcomeNonFailure(result)) {
    setStatus('success');
    if (!isApplicationOutcomeSuccess(result)) {
      const message = joinApplicationIssueMessages(result.issues);
      if (message) warning('Envío completado con advertencias', message);
    }
    return;
  }
  const message = resolvePrimaryApplicationIssueMessage(
    result.issues,
    'No se pudo enviar el correo.'
  );
  setStatus('error', message);
  const validation = testMode && result.issues[0]?.kind === 'validation';
  if (validation) warning('Modo prueba', message);
  else error('Error al enviar', message);
}

// Only the date and mode live in this tab. Never retain recipients or the message.
const unconfirmed = new Set<string>();
onSessionChange(() => unconfirmed.clear());

export const deliverCensusEmail = async ({
  currentDateString,
  setStatus,
  confirm,
  confirmWithPreSendReview,
  warning,
  error,
  latestContext,
  ...input
}: DeliveryParams): Promise<void> => {
  const { isAdminUser, testModeEnabled } = input;
  const session = guardAuthoringSession();
  const confirmation = resolveSendCensusConfirmation({ ...input, currentDateString });
  if (!confirmation.ok) {
    setStatus('error', confirmation.error);
    warning('Revisa los destinatarios', confirmation.error);
    return;
  }
  const testMode = isAdminUser && testModeEnabled;
  const recipientsResult = resolveSendingRecipients({
    recipients: input.recipients,
    shouldUseTestMode: testMode,
    testRecipient: input.testRecipient,
  });
  const key = currentDateString + (testMode ? '-test' : '');
  const repeat = unconfirmed.has(key);
  const advisories = resolveCensusEmailAdvisories(latestContext.current.record);
  const confirmed =
    advisories.hasAdvisories && confirmWithPreSendReview
      ? await confirmWithPreSendReview({
          confirmationMessage: confirmation.message,
          recipients: recipientsResult.ok ? recipientsResult.recipients : input.recipients,
          testMode,
          repeat,
        })
      : await confirm({
          title: repeat ? 'Envío anterior sin confirmar' : 'Confirmar envío de censo',
          message: repeat
            ? 'Revisa Enviados antes de continuar. El correo anterior podría haber llegado.\n\n' +
              confirmation.message
            : confirmation.message,
          confirmText: repeat ? 'Ya revisé, reenviar' : 'Aceptar',
          cancelText: 'Cancelar',
          variant: repeat ? 'warning' : 'info',
        });
  if (!confirmed || !session.isCurrent()) return;
  const latest = latestContext.current;
  const finalBlockReason =
    latest.currentDateString !== currentDateString
      ? 'El censo cambió de fecha. Revisa el día antes de enviar.'
      : resolveCensusEmailBlockReason(latest.record, currentDateString);
  if (finalBlockReason) {
    setStatus('error', finalBlockReason);
    warning('Envío bloqueado', finalBlockReason);
    return;
  }

  setStatus('loading');
  const result = await executeSendCensusEmail({
    ...input,
    record: latest.record,
    currentDateString,
  });

  if (!session.isCurrent()) return;
  if (result.issues.some(issue => issue.code === 'delivery_unconfirmed')) unconfirmed.add(key);
  else if (isApplicationOutcomeNonFailure(result)) unconfirmed.delete(key);
  showDeliveryResult(result, testMode, { setStatus, warning, error });
};
