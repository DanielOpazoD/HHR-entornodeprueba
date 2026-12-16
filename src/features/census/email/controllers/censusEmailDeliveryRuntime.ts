import { onSessionChange } from '@/services/session/sessionStorageTransition';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import type { RefObject } from 'react';
import type { UseCensusEmailDeliveryActionsParams } from '@/features/census/email/hooks/useCensusEmailDeliveryActions';
import { resolveUpcEmailBlockReason } from '@/shared/census/upcEvaluationPolicy';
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

type DeliveryParams = Omit<UseCensusEmailDeliveryActionsParams, 'status' | 'record'> & {
  latestContext: RefObject<
    Pick<UseCensusEmailDeliveryActionsParams, 'record' | 'currentDateString'>
  >;
};

async function showDeliveryResult(
  result: ApplicationOutcome<unknown>,
  testMode: boolean,
  { setStatus, alert }: Pick<DeliveryParams, 'alert' | 'setStatus'>
) {
  if (isApplicationOutcomeNonFailure(result)) {
    setStatus('success');
    if (!isApplicationOutcomeSuccess(result)) {
      const warning = joinApplicationIssueMessages(result.issues);
      if (warning) await alert(warning, 'Envío completado con advertencias');
    }
    return;
  }
  const message = resolvePrimaryApplicationIssueMessage(
    result.issues,
    'No se pudo enviar el correo.'
  );
  setStatus('error', message);
  const validation = testMode && result.issues[0]?.kind === 'validation';
  if (message) await alert(message, validation ? 'Modo prueba' : 'Error al enviar');
}

// Only the date and mode live in this tab. Never retain recipients or the message.
const unconfirmed = new Set<string>();
onSessionChange(() => unconfirmed.clear());

export const deliverCensusEmail = async ({
  currentDateString,
  setStatus,
  confirm,
  alert,
  latestContext,
  ...input
}: DeliveryParams): Promise<void> => {
  const { isAdminUser, testModeEnabled } = input;
  const session = guardAuthoringSession();
  const confirmation = resolveSendCensusConfirmation({ ...input, currentDateString });
  if (!confirmation.ok) {
    setStatus('error', confirmation.error);
    await alert(confirmation.error, 'Revisa los destinatarios');
    return;
  }
  const testMode = isAdminUser && testModeEnabled;
  const key = currentDateString + (testMode ? '-test' : '');
  const repeat = unconfirmed.has(key);
  const confirmed = await confirm({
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
      : resolveUpcEmailBlockReason(latest.record, currentDateString);
  if (finalBlockReason) {
    setStatus('error', finalBlockReason);
    await alert(finalBlockReason, 'Envío bloqueado');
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
  await showDeliveryResult(result, testMode, { setStatus, alert });
};
