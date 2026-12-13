import { createScopedLogger } from '@/services/utils/loggerScope';

const censusEmailSendPolicyLogger = createScopedLogger('CensusEmailSendPolicy');

export const assertCensusEmailSendingAllowed = ({
  isDevelopment,
  allowDevelopmentEmailSend,
  disabledMessage,
  endpoint,
}: {
  isDevelopment: boolean;
  allowDevelopmentEmailSend: boolean;
  disabledMessage: string;
  endpoint: string;
}): void => {
  if (isDevelopment && !allowDevelopmentEmailSend) {
    censusEmailSendPolicyLogger.warn('Development mode email sending disabled by default');
    throw new Error(disabledMessage);
  }

  if (isDevelopment && allowDevelopmentEmailSend) {
    censusEmailSendPolicyLogger.warn(
      `Development mode email sending enabled. Endpoint: ${endpoint}`
    );
  }
};
