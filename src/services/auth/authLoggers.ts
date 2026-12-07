import { createScopedLoggerMap } from '@/services/utils/loggerScope';

export const { authClaimSyncLogger, firebaseStartupWarningLogger } = createScopedLoggerMap({
  authClaimSyncLogger: 'AuthClaimSync',
  firebaseStartupWarningLogger: 'FirebaseStartupWarningRenderer',
});
