import React from 'react';
import clsx from 'clsx';
import type { CensusOperationalState } from '@/features/census/controllers/censusOperationalStateController';
import { defaultBrowserWindowRuntime } from '@/shared/runtime/browserWindowRuntimeCore';

interface CensusOperationalStateBannerProps {
  state: CensusOperationalState;
}

export const CensusOperationalStateBanner: React.FC<CensusOperationalStateBannerProps> = ({
  state,
}) => {
  if (!state.shouldShowBanner) {
    return null;
  }

  return (
    <div
      aria-live="polite"
      className={clsx(
        'flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs shadow-sm print:hidden',
        state.severity === 'error' && 'border-red-200 bg-red-50 text-red-800',
        state.severity === 'warning' && 'border-amber-200 bg-amber-50 text-amber-800',
        state.severity === 'info' && 'border-sky-200 bg-sky-50 text-sky-800'
      )}
      data-phase={state.phase}
      data-testid="census-operational-state-banner"
      role="status"
    >
      <div>
        <span className="font-bold">{state.label}</span>
        <span className="ml-2">{state.message}</span>
      </div>
      {state.severity === 'error' && (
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
