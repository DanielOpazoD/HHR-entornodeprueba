import React from 'react';
import { ExternalLink } from 'lucide-react';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import { calendarDayAtUtcNoon } from '@/utils/clinicalDateUtils';
import type { RayenSourceHealth } from '../bridge/extensionHealthBridge';
import { useRayenExtensionHealth } from '../hooks/useRayenExtensionHealth';
import { ELOISA_SOURCE_PAGES } from './eloisaPageLinks';
import { SYNC_TONE, SYNC_TONE_INFO_VARIANT } from './syncTone';

// Nothing is lost when the copy stops: the message says what did not happen yet and what to do.
const COPY_PENDING = 'El censo anterior todavía no se copió. Vuelve a intentarlo.';
const MIN_SESSION_REMAINING_SECONDS = 240;

type SourceConnectionView = {
  connected: boolean;
  dotClass: string;
  statusLabel: string;
  detail: string;
};

const resolveSourceConnectionView = ({
  source,
  checking,
  canSync,
  offline,
}: {
  source?: RayenSourceHealth;
  checking: boolean;
  canSync: boolean;
  offline: boolean;
}): SourceConnectionView => {
  if (checking) {
    return {
      connected: false,
      dotClass: SYNC_TONE_INFO_VARIANT.progress.dot,
      statusLabel: 'Comprobando…',
      detail: 'Comprobando sesión activa.',
    };
  }
  if (!source) {
    if (canSync) {
      return {
        connected: true,
        dotClass: SYNC_TONE_INFO_VARIANT.ok.dot,
        statusLabel: 'Conectada',
        detail: 'Sesión vigente y disponible.',
      };
    }
    return {
      connected: false,
      dotClass: offline ? SYNC_TONE.info.dot : SYNC_TONE.review.dot,
      statusLabel: 'Sin sesión',
      detail: 'Abre esta página e inicia sesión en Eloísa.',
    };
  }

  const expiring =
    source.expiring === true ||
    (typeof source.remainingSeconds === 'number' &&
      source.remainingSeconds < MIN_SESSION_REMAINING_SECONDS);
  if (source.status === 'ready' && !expiring) {
    return {
      connected: true,
      dotClass: SYNC_TONE_INFO_VARIANT.ok.dot,
      statusLabel: 'Conectada',
      detail: source.message || 'Sesión vigente y disponible.',
    };
  }

  const statusLabel =
    source.status === 'ready' && expiring
      ? 'Por renovar'
      : source.reason === 'tab_missing'
        ? 'Cerrada'
        : 'Sin sesión';

  return {
    connected: false,
    dotClass: SYNC_TONE.review.dot,
    statusLabel,
    detail: source.message || 'Abre esta página e inicia sesión en Eloísa.',
  };
};

interface RayenDayBootstrapButtonProps {
  disabled?: boolean;
  disabledReason?: string;
  copySourceDate: string;
  /** When false (historical days), only copies the prior day without starting Eloísa sync. */
  syncAfterCopy?: boolean;
  onCopyPrevious: () => Promise<boolean>;
  onReady: () => void;
}

/** The empty day offers one action: copy the previous census, then synchronize with Eloísa on today's census. */
export const RayenDayBootstrapButton: React.FC<RayenDayBootstrapButtonProps> = ({
  disabled = false,
  disabledReason,
  copySourceDate,
  syncAfterCopy = true,
  onCopyPrevious,
  onReady,
}) => {
  const extension = useRayenExtensionHealth();
  const connectionDetailId = React.useId();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const handleClick = async (): Promise<void> => {
    if (busy || disabled) return;
    setBusy(true);
    setError(null);
    try {
      const copied = await onCopyPrevious();
      if (!copied) {
        setError(COPY_PENDING);
        return;
      }
      // The request waits in the sync button until both sources answer, so a slow or sleeping
      // Eloísa tab delays the sync instead of dropping it. The first import is still reviewed.
      onReady();
    } catch {
      setError(COPY_PENDING);
    } finally {
      setBusy(false);
    }
  };

  const checking = extension.connection === 'checking';
  const offline = extension.connection === 'offline';
  const connectionLabel = checking
    ? 'Comprobando conexiones…'
    : extension.canSync
      ? 'Listo para sincronizar'
      : offline
        ? 'Sin conexión'
        : 'Conexión incompleta';
  const connectionTone = checking
    ? SYNC_TONE_INFO_VARIANT.progress.dot
    : extension.canSync
      ? SYNC_TONE_INFO_VARIANT.ok.dot
      : offline
        ? SYNC_TONE.info.dot
        : SYNC_TONE.review.dot;
  const connectionDetail = extension.canSync
    ? 'Extensión, Ficha Médico y Gestión de Camas disponibles, con sesiones vigentes.'
    : extension.message;
  const sourceDateLabel = new Intl.DateTimeFormat('es-CL', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(calendarDayAtUtcNoon(copySourceDate));
  return (
    <div className="flex w-full max-w-sm flex-col items-center gap-3">
      <p className="text-sm text-slate-500">
        Copiar censo del{' '}
        <time dateTime={copySourceDate} className="font-semibold text-slate-700">
          {sourceDateLabel}
        </time>
      </p>
      <button
        type="button"
        onClick={() => void handleClick()}
        disabled={disabled || busy}
        className={buttonClassName(
          'primary',
          'lg',
          'group w-full h-auto px-4 py-3.5 flex-col shadow-sm'
        )}
        data-testid="create-from-rayen-btn"
      >
        <div className="flex items-center gap-2 text-base font-semibold">
          <span>
            {busy
              ? 'Copiando censo…'
              : syncAfterCopy
                ? 'Copiar censo y sincronizar'
                : 'Copiar censo anterior'}
          </span>
        </div>
      </button>
      {disabledReason && <p className="text-xs text-slate-500">{disabledReason}</p>}
      {!syncAfterCopy && !disabledReason && (
        <p className="text-xs text-slate-500">
          Solo se copia el censo del día anterior. La sincronización con Eloísa está disponible
          únicamente para el censo de hoy.
        </p>
      )}
      {syncAfterCopy && (
        <div className="w-full rounded-lg border border-slate-200/90 bg-white text-left shadow-[var(--hhr-surface-shadow)]">
          <div className="group relative flex items-center justify-between border-b border-slate-100 px-3 py-1.5 text-xs text-slate-500">
            <div
              tabIndex={0}
              aria-label="Estado conjunto de conexiones"
              aria-describedby={connectionDetailId}
              title={connectionDetail}
              className="flex items-center gap-2 rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
              data-testid="eloisa-bootstrap-status"
              role="status"
              aria-live="polite"
            >
              <span className={`h-2 w-2 rounded-full ${connectionTone}`} aria-hidden="true" />
              <span className="font-medium text-slate-700">{connectionLabel}</span>
            </div>
            <p
              id={connectionDetailId}
              role="tooltip"
              className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-2 hidden w-64 -translate-x-1/2 rounded-lg border border-slate-200 bg-white p-3 text-left shadow-md group-hover:block group-focus-within:block"
            >
              {connectionDetail}
            </p>
          </div>

          <ul className="divide-y divide-slate-100" aria-label="Conexión de páginas de Eloísa">
            {ELOISA_SOURCE_PAGES.map(page => {
              const view = resolveSourceConnectionView({
                source: extension.report?.[page.key],
                checking,
                canSync: extension.canSync,
                offline,
              });
              return (
                <li
                  key={page.key}
                  data-testid={`eloisa-source-status-${page.key}`}
                  className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                  title={view.detail}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${view.dotClass}`}
                      aria-hidden="true"
                    />
                    <span className="truncate font-medium text-slate-700">{page.label}</span>
                  </span>
                  {view.connected ? (
                    <span
                      className={`shrink-0 text-[11px] font-medium ${SYNC_TONE_INFO_VARIANT.ok.text}`}
                    >
                      {view.statusLabel}
                    </span>
                  ) : checking ? (
                    <span className="shrink-0 text-[11px] text-slate-400">{view.statusLabel}</span>
                  ) : (
                    <span className="flex shrink-0 items-center gap-2">
                      <span className="text-[11px] text-slate-500">{view.statusLabel}</span>
                      <a
                        href={page.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`Abrir ${page.label}`}
                        title={`Abrir ${page.label} para iniciar sesión`}
                        className="inline-flex h-6 items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 text-[11px] font-semibold text-teal-700 transition-colors hover:border-teal-300 hover:bg-teal-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
                      >
                        <span>Abrir</span>
                        <ExternalLink size={11} aria-hidden="true" />
                      </a>
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {error && (
        <p role="alert" className={`text-sm ${SYNC_TONE.review.text}`}>
          {error}
        </p>
      )}
    </div>
  );
};
