import {
  triggerCensusEmail,
  UnconfirmedCensusDelivery,
} from '@/services/integrations/censusEmailService';
import type { CensusEmailSendPayload } from '@/shared/contracts/censusEmail';
import {
  createApplicationFailed,
  createApplicationSuccess,
} from '@/shared/contracts/applicationOutcomeFactories';
import type { ApplicationOutcome } from '@/shared/contracts/applicationOutcomeTypes';

export interface CensusEmailDeliveryPort {
  sendEmailWithResult: (
    payload: CensusEmailSendPayload
  ) => Promise<ApplicationOutcome<number | undefined>>;
}

const toCensusEmailFailure = (fallbackMessage: string, message?: string | null) =>
  createApplicationFailed(undefined, [
    {
      kind: 'unknown',
      message: message || fallbackMessage,
      userSafeMessage: message || fallbackMessage,
    },
  ]);

export const defaultCensusEmailDeliveryPort: CensusEmailDeliveryPort = {
  sendEmailWithResult: async payload => {
    let result;
    try {
      result = await triggerCensusEmail(payload);
    } catch (error) {
      if (!(error instanceof UnconfirmedCensusDelivery)) throw error;
      return createApplicationFailed(undefined, [
        { kind: 'unknown', code: 'delivery_unconfirmed', message: error.message, retryable: false },
      ]);
    }
    if (!result.success) {
      return toCensusEmailFailure('No se pudo enviar el correo de censo.', result.message);
    }
    return createApplicationSuccess(result.workbookCutoffMs);
  },
};
