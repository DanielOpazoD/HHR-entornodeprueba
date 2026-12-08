import type { OperationalRuntimeState } from '@/shared/observability/operationalRuntimeState';

export type OperationalErrorSeverity = 'info' | 'warning' | 'error' | 'critical';

export interface OperationalErrorShape {
  code: string;
  message: string;
  severity: OperationalErrorSeverity;
  runtimeState?: OperationalRuntimeState;
  context?: Record<string, unknown>;
  userSafeMessage?: string;
}

export class OperationalError extends Error implements OperationalErrorShape {
  code: string;
  severity: OperationalErrorSeverity;
  runtimeState?: OperationalRuntimeState;
  context?: Record<string, unknown>;
  userSafeMessage?: string;

  constructor(input: OperationalErrorShape) {
    super(input.message);
    this.name = 'OperationalError';
    this.code = input.code;
    this.severity = input.severity;
    this.runtimeState = input.runtimeState;
    this.context = input.context;
    this.userSafeMessage = input.userSafeMessage;
  }
}

export const createOperationalError = (input: OperationalErrorShape): OperationalError =>
  new OperationalError(input);

export const extractOperationalErrorName = (error: unknown): string | undefined => {
  if (!error || typeof error !== 'object' || !('name' in error)) return undefined;
  const name = (error as { name?: unknown }).name;
  return typeof name === 'string' && name.trim().length > 0 ? name.trim() : undefined;
};

export const extractOperationalErrorCode = (error: unknown): string | undefined => {
  if (!error || typeof error !== 'object' || !('code' in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && code.trim().length > 0 ? code.trim() : undefined;
};

const EXTENSION_SCRIPT_URL_PATTERN = /^(?:chrome|moz|safari|safari-web)-extension:\/\//i;

export const isExternalBrowserNoiseErrorEvent = (event: {
  filename?: unknown;
  message?: unknown;
  error?: unknown;
}): boolean => {
  const filename = typeof event.filename === 'string' ? event.filename : '';
  if (filename && EXTENSION_SCRIPT_URL_PATTERN.test(filename)) {
    return true;
  }
  return event.message === 'Script error.' && !event.error && !filename;
};

export const normalizeOperationalError = (
  error: unknown,
  fallback: OperationalErrorShape
): OperationalError => {
  if (error instanceof OperationalError) {
    return error;
  }

  if (error instanceof Error) {
    return createOperationalError({
      ...fallback,
      message: error.message || fallback.message,
      context: {
        ...fallback.context,
        errorName: error.name,
        originalName: error.name,
      },
    });
  }

  return createOperationalError({
    ...fallback,
    context: {
      ...fallback.context,
      originalValue: String(error),
    },
  });
};
