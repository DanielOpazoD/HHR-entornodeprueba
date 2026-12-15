import { CENSUS_DEFAULT_RECIPIENTS } from '@/constants/email';
import type { CensusEmailSendPayload, CensusEmailResponse } from '@/shared/contracts/censusEmail';
import {
  getDevelopmentSendDisabledMessage,
  resolveCensusEmailRuntimePolicy,
} from '@/services/integrations/censusEmailRuntimePolicy';
import { sendCensusEmailRequest } from '@/services/integrations/censusEmailNetworkClient';
import { buildCensusEmailRequestBody } from '@/services/integrations/censusEmailRequestPayload';
import { assertCensusEmailSendingAllowed } from '@/services/integrations/censusEmailSendPolicy';

export const resolveCensusEmailRecipients = (recipients?: string[]): string[] => {
  const finalRecipients =
    recipients && recipients.length > 0 ? recipients : CENSUS_DEFAULT_RECIPIENTS;

  if (finalRecipients.length === 0) {
    throw new Error(
      'No se especificaron destinatarios para el correo. Configure los destinatarios antes de enviar.'
    );
  }

  return finalRecipients;
};

export const triggerCensusEmail = async (
  params: CensusEmailSendPayload
): Promise<CensusEmailResponse> => {
  const { endpoint, allowDevelopmentEmailSend } = resolveCensusEmailRuntimePolicy({
    isDevelopment: import.meta.env.DEV,
    allowDevEmailSendRaw: import.meta.env.VITE_ALLOW_DEV_EMAIL_SEND,
    endpointRaw: import.meta.env.VITE_CENSUS_EMAIL_ENDPOINT,
  });

  assertCensusEmailSendingAllowed({
    isDevelopment: import.meta.env.DEV,
    allowDevelopmentEmailSend,
    disabledMessage: getDevelopmentSendDisabledMessage(),
    endpoint,
  });

  return sendCensusEmailRequest({
    endpoint,
    body: buildCensusEmailRequestBody({
      ...params,
      recipients: resolveCensusEmailRecipients(params.recipients),
    }),
  });
};
