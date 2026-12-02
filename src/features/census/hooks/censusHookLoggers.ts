import { createScopedLogger } from '@/services/utils/loggerScope';

export const clinicalDocumentPresenceLogger = createScopedLogger(
  'useClinicalDocumentPresenceByBed'
);
