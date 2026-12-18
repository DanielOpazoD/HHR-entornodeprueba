import React from 'react';
import clsx from 'clsx';
import { defaultBrowserWindowRuntime } from '@/shared/runtime/browserWindowRuntimeCore';

export interface OperationalSyncBannerProps {
  visible: boolean;
  label: string;
  message: string;
  severity: 'info' | 'warning' | 'error';
  phase?: string;
  testId?: string;
}

export const OperationalSyncBanner: React.FC<OperationalSyncBannerProps> = ({
  visible,
  label,
  message,
  severity,
  phase,
  testId = 'census-operational-state-banner',
}) => {
  if (!visible) {
    return null;
  }

  const isError = severity === 'error';

  return (
    <div
      aria-live={isError ? 'assertive' : 'polite'}
      className={clsx(
        'flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs shadow-sm print:hidden',
        severity === 'error' && 'border-red-200 bg-red-50 text-red-800',
        severity === 'warning' && 'border-amber-200 bg-amber-50 text-amber-800',
        severity === 'info' && 'border-sky-200 bg-sky-50 text-sky-800'
      )}
      data-phase={phase}
      data-testid={testId}
      role={isError ? 'alert' : 'status'}
    >
      <div>
        <span className="font-bold">{label}</span>
        <span className="ml-2">{message}</span>
      </div>
      {isError && (
        <button
          type="button"
          onClick={() => defaultBrowserWindowRuntime.reload()}
          className="rounded-md border border-red-300 bg-white px-2.5 py-1 text-xs font-semibold text-red-800 transition-colors hover:bg-red-100"
        >
          Recargar
        </button>
      )}
    </div>
  );
};
