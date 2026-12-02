import { dispatchOperationalTelemetryExternally } from '@/services/observability/operationalTelemetryExternalAdapter';
import { createCachedRuntimeLoader } from '@/services/runtime/createCachedRuntimeLoader';
import type { ErrorLog } from '@/services/logging/errorLogTypes';
import { createScopedLogger } from '@/services/utils/loggerScope';

const errorServiceSinksLogger = createScopedLogger('ErrorServiceSinks');

export const loadIndexedDbErrorLogService = createCachedRuntimeLoader(
  () => import('@/services/storage/indexeddb/indexedDbErrorLogService')
);

export type ErrorServiceSink = (errorLog: ErrorLog) => Promise<void> | void;

export interface ErrorServiceSinkOptions {
  allowDevConsole?: boolean;
}

export const createDevConsoleErrorSink =
  (enabled: boolean): ErrorServiceSink =>
  errorLog => {
    if (!enabled) return;
    errorServiceSinksLogger.error('Captured error service log', errorLog);
  };

export const indexedDbErrorSink: ErrorServiceSink = async errorLog => {
  // Defer IndexedDB/Dexie chunk until an error is persisted or the offline save path warms it.
  const { saveErrorLog } = await loadIndexedDbErrorLogService();
  await saveErrorLog(errorLog);
};

const mapSeverityToTelemetryStatus = (severity: ErrorLog['severity']): 'degraded' | 'failed' =>
  severity === 'critical' || severity === 'high' ? 'failed' : 'degraded';

export const externalTelemetryErrorSink: ErrorServiceSink = async errorLog => {
  await dispatchOperationalTelemetryExternally({
    category: 'sync',
    status: mapSeverityToTelemetryStatus(errorLog.severity),
    operation: 'error_service_log',
    timestamp: errorLog.timestamp,
    issues: [errorLog.message],
    // Raw on purpose: the lazily loaded privacy gate turns it into codes before anything leaves.
    context: errorLog.context,
  });
};

export const createSafeErrorServiceSink = (
  label: string,
  sink: ErrorServiceSink
): ErrorServiceSink => {
  return async errorLog => {
    try {
      await sink(errorLog);
    } catch (error) {
      errorServiceSinksLogger.error(`Failed in sink ${label}`, error);
    }
  };
};

export const buildDefaultErrorServiceSinks = (
  options: ErrorServiceSinkOptions = {}
): ErrorServiceSink[] => [
  createDevConsoleErrorSink(Boolean(options.allowDevConsole)),
  createSafeErrorServiceSink('indexeddb', indexedDbErrorSink),
  // Errors are not clinical traceability: they stay in the local error log and telemetry.
  createSafeErrorServiceSink('external-telemetry', externalTelemetryErrorSink),
];

export const runErrorServiceSinks = async (
  errorLog: ErrorLog,
  sinks: ErrorServiceSink[]
): Promise<void> => {
  for (const sink of sinks) {
    await sink(errorLog);
  }
};
