import { createRecoverableRuntimeLoader } from '@/services/runtime/createRecoverableRuntimeLoader';

export const loadDailyRecordOutbox = createRecoverableRuntimeLoader(
  'save-outbox',
  () => import('./dexieDailyRecordOutbox')
);
