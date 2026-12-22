import { createScopedLogger } from '@/services/utils/loggerScope';

const patientMovementRuntimeLogger = createScopedLogger('PatientMovementRuntime');

export interface PatientMovementRuntime {
  alert: (message: string) => void;
  warn?: (message: string) => void;
}

const warn = (message: string) => patientMovementRuntimeLogger.warn(message);

export const patientMovementBrowserRuntime: PatientMovementRuntime = {
  alert: warn,
  warn,
};
