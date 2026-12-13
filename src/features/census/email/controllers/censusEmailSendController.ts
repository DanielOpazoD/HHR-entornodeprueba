import { buildCensusEmailBody } from '@/constants/email';

interface BuildConfirmationTextParams {
  currentDateString: string;
  recipients: string[];
  shouldUseTestMode: boolean;
  formatDate: (date: string) => string;
}

export const buildCensusEmailConfirmationText = ({
  currentDateString,
  recipients,
  shouldUseTestMode,
  formatDate,
}: BuildConfirmationTextParams): string =>
  [
    `Enviar correo de censo del ${formatDate(currentDateString)}?`,
    `Destinatarios: ${recipients.join(', ')}`,
    shouldUseTestMode ? '(Modo prueba activo - solo se enviará al destinatario indicado)' : '',
    '',
    '¿Confirmas el envío?',
  ]
    .filter(Boolean)
    .join('\n');

export const resolveFinalCensusEmailMessage = ({
  message,
  currentDateString,
  nurseSignature,
}: {
  message: string;
  currentDateString: string;
  nurseSignature: string;
}): string => (message?.trim() ? message : buildCensusEmailBody(currentDateString, nurseSignature));
