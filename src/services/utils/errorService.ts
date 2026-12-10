import { ErrorLog, ErrorSeverity, LogLevel } from '@/services/logging/errorLogTypes';
import {
  buildErrorLog,
  classifyErrorForService,
  getUserFriendlyErrorMessage as getUserFriendlyErrorMessageFromController,
  isRetryableError,
  type BuildErrorLogParams,
  type RetryConfig,
} from '@/services/utils/errorServiceController';
import {
  buildDefaultErrorServiceSinks,
  runErrorServiceSinks,
} from '@/services/utils/errorServiceSinks';
import { registerRenderCrashReporter } from '@/services/observability/renderCrashReporter';
import { isExternalBrowserNoiseErrorEvent } from '@/services/observability/operationalError';
import { isChunkLoadError } from '@/utils/chunkLoadError';

const BENIGN_SESSION_ABORT_ERROR_NAMES = new Set([
  'IndexedDbAdmissionSupersededError',
  'ErrorLogSessionChangedError',
  'SyncSessionChangedError',
]);

const isBenignUnhandledRejection = (reason: unknown): boolean => {
  if (isChunkLoadError(reason)) return true;
  if (!reason || typeof reason !== 'object') return false;
  const name = 'name' in reason ? String((reason as { name?: unknown }).name || '') : '';
  return BENIGN_SESSION_ABORT_ERROR_NAMES.has(name);
};

export type { ErrorLog, ErrorSeverity, LogLevel, RetryConfig };
export { isRetryableError };

class ErrorService {
  private static instance: ErrorService;

  private constructor() {
    // Set up global error handlers and register the ErrorBoundary crash sink.
    this.setupGlobalHandlers();
    registerRenderCrashReporter((error, errorInfo) => {
      this.logError({
        // `${error}` keeps the class (`TypeError: …`), which telemetry reports as a code.
        message: `React Error Boundary: ${error}`,
        severity: 'critical',
        error,
        stack: errorInfo.componentStack || undefined,
        context: {
          componentStack: errorInfo.componentStack || undefined,
          errorInfo,
        },
      });
    });
  }

  static getInstance(): ErrorService {
    if (!ErrorService.instance) {
      ErrorService.instance = new ErrorService();
    }
    return ErrorService.instance;
  }

  private setupGlobalHandlers() {
    if (typeof window === 'undefined') return;
    window.addEventListener('unhandledrejection', event => {
      if (isBenignUnhandledRejection(event.reason)) return;
      this.logError({
        message: `Unhandled Promise Rejection: ${event.reason}`,
        severity: 'high',
        stack: event.reason?.stack,
        context: {
          type: 'unhandledrejection',
          reason: event.reason,
        },
      });
    });

    window.addEventListener('error', event => {
      if (isExternalBrowserNoiseErrorEvent(event)) return;
      this.logError({
        message: event.message || 'Unknown error',
        severity: 'high',
        stack: event.error?.stack,
        context: {
          type: 'error',
          filename: event.filename,
          lineno: event.lineno,
          colno: event.colno,
        },
      });
    });
  }

  /**
   * Records an error entry and forwards it to the configured persistence and telemetry sinks.
   */
  logError(params: BuildErrorLogParams): void {
    const errorLog = buildErrorLog(params);

    void runErrorServiceSinks(
      errorLog,
      buildDefaultErrorServiceSinks({ allowDevConsole: import.meta.env.DEV })
    );
  }

  /**
   * Converts a technical error into a human-readable message in Spanish.
   */
  getUserFriendlyMessage(error: unknown): string {
    return (
      classifyErrorForService(error).userFriendlyMessage ||
      getUserFriendlyErrorMessageFromController(error)
    );
  }
}

export const errorService = ErrorService.getInstance();

export const logError = (message: string, error?: Error, context?: Record<string, unknown>) => {
  errorService.logError({ message, error, context });
};

export const getUserFriendlyErrorMessage = (error: unknown): string => {
  return errorService.getUserFriendlyMessage(error);
};
