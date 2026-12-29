import React from 'react';
import { normalizeHealthExpiry } from '../bridge/sourceHealthExpiry';
import { ExternalLink, RefreshCw, Wrench } from 'lucide-react';
import { requestRayenConnectionRepair } from '../bridge/connectionRepairChannel';
import { requestGestionCamasConnect } from '../bridge/gestionCamasConnectChannel';
import { deriveRayenRecoveryAction } from '../bridge/rayenRecoveryAction';
import {
  isRayenExtensionVersion,
  RAYEN_EXTENSION_SYNC_HEALTH_TIMEOUT_MS,
  type RayenExtensionHealthReport,
  type RayenSourceHealth,
} from '../bridge/extensionHealthBridge';
import type {
  RayenExtensionConnectionState,
  RayenExtensionHealthState,
} from '../hooks/useRayenExtensionHealth';
import { ELOISA_SOURCE_HREF, ELOISA_SOURCE_PAGES } from './eloisaPageLinks';
import { SYNC_TONE, SYNC_TONE_INFO_VARIANT } from './syncTone';
import { useChangedOnRender } from '@/hooks/useChangedOnRender';

/**
 * Columna «Eloísa» de la barra del censo: semáforo de conexión + popover con
 * el detalle por fuente (identidad de Ficha Médico, vigencia y verificación de
 * Gestión de Camas, versión y frescura del reporte) y acciones directas —
 * una única acción contextual (conexión dirigida, reparación limpia o reintento).
 * El resultado llega por respuesta correlacionada y por el push de salud. El reporte se
 * mantiene fresco por el latido de la extensión (~1/min), así que los tiempos
 * relativos se recalculan con un tic local de 30 s.
 */

const RELATIVE_TICK_MS = 30_000;

const relativeAgo = (iso: string | number | undefined | null, now: number): string | null => {
  if (iso === undefined || iso === null) return null;
  const stamp = typeof iso === 'number' ? iso : Date.parse(iso);
  if (!Number.isFinite(stamp)) return null;
  const seconds = Math.max(0, Math.round((now - stamp) / 1000));
  if (seconds < 60) return `hace ${seconds} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `hace ${minutes} min`;
  return `hace ${Math.round(minutes / 60)} h`;
};

const remainingLabel = (source: RayenSourceHealth | undefined, now: number): string | null => {
  // Con vencimiento absoluto, la vigencia se recalcula con el tic local (el
  // reporte empujado puede tener hasta 60 s); si no, vale lo que informó.
  const seconds =
    typeof source?.expiresAt === 'number' && Number.isFinite(source.expiresAt)
      ? (source.expiresAt - now) / 1000
      : source?.remainingSeconds;
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return null;
  const minutes = Math.max(0, Math.ceil(seconds / 60));
  if (minutes <= 0) return 'vencida';
  // Sesiones largas (Ficha Médico dura 24 h) se leen mejor en horas.
  return minutes >= 120 ? `vence en ~${Math.round(minutes / 60)} h` : `vence en ~${minutes} min`;
};

export const rayenSourceStateLabel = (
  connection: RayenExtensionConnectionState,
  fichaMedicoReady: boolean,
  working: boolean,
  blockedBy?: RayenExtensionHealthState['blockedBy']
): string => {
  if (connection === 'ready') return 'Conectada';
  if (working) return 'Sincronizando';
  if (connection === 'checking') return 'Comprobando';
  if (connection === 'degraded') return 'Conexión parcial';
  if (connection === 'incompatible') return 'Revisar extensión';
  if (connection === 'blocked') {
    const source = blockedBy ?? (fichaMedicoReady ? 'gestionCamas' : 'fichaMedico');
    return source === 'gestionCamas' ? 'Conectar Gestión de Camas' : 'Revisar Ficha Médico';
  }
  return 'Revisar la extensión';
};

interface SourceRowProps {
  label: string;
  href: string;
  source: RayenSourceHealth;
  blocked: boolean;
  detail?: string | null;
}

const SourceRow: React.FC<SourceRowProps> = ({ label, href, source, blocked, detail }) => {
  const ready = source.status === 'ready';
  const available = ready && !blocked && !source.expiring;
  const tone = available ? SYNC_TONE_INFO_VARIANT.ok : SYNC_TONE.review;
  return (
    <div role="group" aria-label={label}>
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-slate-800">{label}</span>
        <span className="flex shrink-0 items-center gap-1.5">
          <span className={`inline-flex items-center gap-1.5 text-[11px] font-medium ${tone.text}`}>
            <span className={`size-1.5 rounded-full ${tone.dot}`} aria-hidden="true" />
            {available ? 'Disponible' : source.status === 'missing' ? 'Sin conexión' : 'Revisar'}
          </span>
          {!available && (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Abrir ${label}`}
              title={`Abrir ${label} para iniciar sesión`}
              className="inline-flex h-5 items-center gap-0.5 rounded border border-slate-200 bg-slate-50 px-1.5 text-[10.5px] font-semibold text-teal-700 transition-colors hover:border-teal-300 hover:bg-teal-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
            >
              <span>Abrir</span>
              <ExternalLink size={10} aria-hidden="true" />
            </a>
          )}
        </span>
      </div>
      {!ready && <p className="mt-1 text-[11px] leading-snug text-slate-600">{source.message}</p>}
      {detail && <p className="mt-0.5 text-[11px] tabular-nums text-slate-500">{detail}</p>}
    </div>
  );
};

interface RayenConnectionMonitorProps {
  extension: RayenExtensionHealthState & {
    refresh: (options?: {
      timeoutMs?: number;
      showChecking?: boolean;
    }) => Promise<RayenExtensionHealthState>;
    adoptReport: (report: RayenExtensionHealthReport) => RayenExtensionHealthState;
  };
  working: boolean;
  lastSyncLine: React.ReactNode;
  syncQueueDetail?: React.ReactNode;
  /** Estado del popover, controlado por la barra (otros flujos pueden abrirlo). */
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export const RayenConnectionMonitor: React.FC<RayenConnectionMonitorProps> = ({
  extension,
  working,
  lastSyncLine,
  syncQueueDetail,
  open,
  onOpenChange,
}) => {
  const [busy, setBusy] = React.useState<'refresh' | 'connect' | 'repair' | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [now, setNow] = React.useState(() => Date.now());
  const containerRef = React.useRef<HTMLDivElement>(null);
  const autoRefreshEpochRef = React.useRef(0);
  const refreshExtension = extension.refresh;
  const adoptExtensionReport = extension.adoptReport;

  React.useEffect(() => {
    if (!open) return undefined;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the relative times restart from the clock when the detail opens
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), RELATIVE_TICK_MS);
    const onPointerDown = (event: PointerEvent): void => {
      if (!containerRef.current?.contains(event.target as Node)) onOpenChange(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onOpenChange(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      clearInterval(timer);
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onOpenChange]);

  if (useChangedOnRender([refreshExtension, open]) && open) setBusy('refresh');
  React.useEffect(() => {
    if (!open) return;
    const refreshEpoch = ++autoRefreshEpochRef.current;
    // El detalle siempre se abre con evidencia fresca; el latido sigue siendo
    // la vía normal y este chequeo no queda expuesto como paso obligatorio.
    void refreshExtension()
      .then(() => setNow(Date.now()))
      .catch(() => undefined)
      .finally(() => {
        if (autoRefreshEpochRef.current === refreshEpoch) {
          setBusy(current => (current === 'refresh' ? null : current));
        }
      });
    return () => {
      if (autoRefreshEpochRef.current === refreshEpoch) autoRefreshEpochRef.current += 1;
    };
  }, [refreshExtension, open]);

  const report = extension.report ? normalizeHealthExpiry(extension.report, now) : null;
  const expiredSource =
    report?.fichaMedico.reason === 'session_expired'
      ? 'fichaMedico'
      : report?.gestionCamas.reason === 'session_expired'
        ? 'gestionCamas'
        : undefined;
  const connection =
    expiredSource && ['ready', 'degraded', 'blocked'].includes(extension.connection)
      ? 'blocked'
      : extension.connection;
  const fichaMedicoReady = report?.fichaMedico.status === 'ready';
  const gestionCamas = report?.gestionCamas;
  const recoveryAction = deriveRayenRecoveryAction({
    connection,
    report,
    working,
  });

  // Both sources ready: an earlier action error no longer applies.
  if (
    actionError !== null &&
    report?.fichaMedico.status === 'ready' &&
    report.gestionCamas.status === 'ready'
  ) {
    setActionError(null);
  }
  const stateLabel = rayenSourceStateLabel(
    connection,
    fichaMedicoReady,
    working,
    expiredSource ?? extension.blockedBy
  );
  const checking = connection !== 'ready' && (working || connection === 'checking');
  const attention = !checking && connection !== 'ready';

  const handleRefresh = async (): Promise<void> => {
    setBusy('refresh');
    setActionError(null);
    try {
      await refreshExtension();
      setNow(Date.now());
    } finally {
      setBusy(null);
    }
  };

  const handleConnectGestionCamas = async (): Promise<void> => {
    setBusy('connect');
    setActionError(null);
    try {
      const result = await requestGestionCamasConnect({
        renew: recoveryAction.renewGestionCamas === true,
      });
      // El éxito real (sesión capturada y verificada) llega por el push
      // gc-captured del latido; aquí solo reportamos si la ventana no abrió.
      if (!result.ok)
        setActionError(result.error ?? 'Gestión de Camas todavía no se abrió; vuelve a intentar.');
    } finally {
      setBusy(null);
    }
  };

  const handleRepair = async (): Promise<void> => {
    setBusy('repair');
    setActionError(null);
    try {
      const result = await requestRayenConnectionRepair();
      if (!result.ok) {
        setActionError(
          result.requiresLogin
            ? 'Completa el inicio de sesión en las pestañas nuevas de Eloísa.'
            : (result.error ??
                result.message ??
                'La conexión todavía no se verificó; vuelve a intentar.')
        );
      }
      if (result.report) adoptExtensionReport(result.report);
      else await refreshExtension({ timeoutMs: RAYEN_EXTENSION_SYNC_HEALTH_TIMEOUT_MS });
      setNow(Date.now());
    } finally {
      setBusy(null);
    }
  };

  const fichaIdentity = report?.fichaMedico.identity;
  const fichaDetailParts = [
    fichaIdentity?.fullName
      ? `${fichaIdentity.fullName}${fichaIdentity.role ? ` · ${fichaIdentity.role}` : ''}`
      : null,
    remainingLabel(report?.fichaMedico, now),
  ].filter((part): part is string => Boolean(part));
  const fichaDetail = fichaDetailParts.length > 0 ? fichaDetailParts.join(' · ') : null;
  const showGestionExpiry = gestionCamas?.expiring || extension.blockedBy === 'gestionCamas';
  const gestionDetailParts = [
    showGestionExpiry ? null : remainingLabel(gestionCamas, now),
    gestionCamas?.lastVerifiedAt != null
      ? `verificada ${relativeAgo(gestionCamas.lastVerifiedAt, now) ?? ''}`.trim()
      : null,
  ].filter((part): part is string => Boolean(part));
  const reportAgo = relativeAgo(report?.checkedAt ?? null, now);

  const fichaAvailable =
    Boolean(report?.fichaMedico.status === 'ready') &&
    extension.blockedBy !== 'fichaMedico' &&
    !report?.fichaMedico.expiring;
  const gestionAvailable =
    Boolean(report?.gestionCamas.status === 'ready') &&
    extension.blockedBy !== 'gestionCamas' &&
    !report?.gestionCamas.expiring;

  return (
    <div ref={containerRef} className="relative flex min-h-8 min-w-[210px] items-center pl-10">
      <div className="min-w-0 flex-1">
        <button
          type="button"
          onClick={() => onOpenChange(!open)}
          aria-expanded={open}
          aria-controls="rayen-connection-monitor"
          title={
            report
              ? `Ficha Médico: ${fichaAvailable ? 'conectada' : 'requiere sesión'} · Gestión de Camas: ${gestionAvailable ? 'conectada' : 'requiere sesión'}`
              : extension.message
          }
          data-testid="rayen-connection-monitor-trigger"
          className="flex min-h-6 -my-1 w-full min-w-0 items-center gap-1.5 rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600"
        >
          <p className="census-toolbar-title text-slate-700">Eloísa</p>
          <span
            className="inline-flex shrink-0 items-center gap-0.5"
            aria-hidden="true"
            data-testid="rayen-connection-source-dots"
          >
            <span
              className={`size-1.5 rounded-full ${
                checking
                  ? SYNC_TONE_INFO_VARIANT.progress.dot
                  : report
                    ? fichaAvailable
                      ? SYNC_TONE_INFO_VARIANT.ok.dot
                      : SYNC_TONE.review.dot
                    : connection === 'ready'
                      ? SYNC_TONE_INFO_VARIANT.ok.dot
                      : SYNC_TONE.review.dot
              }`}
            />
            <span
              className={`size-1.5 rounded-full ${
                checking
                  ? SYNC_TONE_INFO_VARIANT.progress.dot
                  : report
                    ? gestionAvailable
                      ? SYNC_TONE_INFO_VARIANT.ok.dot
                      : SYNC_TONE.review.dot
                    : connection === 'ready'
                      ? SYNC_TONE_INFO_VARIANT.ok.dot
                      : SYNC_TONE.review.dot
              }`}
            />
          </span>
          <span
            className={`truncate text-[10.5px] font-medium ${
              checking
                ? SYNC_TONE_INFO_VARIANT.progress.text
                : attention
                  ? SYNC_TONE.review.text
                  : 'text-slate-500'
            }`}
          >
            {stateLabel}
          </span>
        </button>
        {attention && (
          <span className="sr-only" role="status">
            {extension.message}
          </span>
        )}
        <div className="mt-0.5 text-[10px] font-medium tabular-nums text-slate-500">
          {lastSyncLine}
        </div>
        {open && (
          <div
            id="rayen-connection-monitor"
            data-testid="rayen-connection-monitor"
            className="absolute left-1/2 top-[calc(100%+0.5rem)] z-50 max-h-[60dvh] w-[min(19rem,calc(100vw-2rem))] -translate-x-1/2 overflow-y-auto overscroll-contain rounded-lg border border-slate-200 bg-white p-3 text-left text-xs shadow-lg"
          >
            {report ? (
              <div className="space-y-2.5">
                <SourceRow
                  label="Ficha Médico"
                  href={ELOISA_SOURCE_HREF.fichaMedico}
                  source={report.fichaMedico}
                  blocked={extension.blockedBy === 'fichaMedico'}
                  detail={fichaDetail}
                />
                <SourceRow
                  label="Gestión de Camas"
                  href={ELOISA_SOURCE_HREF.gestionCamas}
                  source={report.gestionCamas}
                  blocked={extension.blockedBy === 'gestionCamas'}
                  detail={showGestionExpiry ? remainingLabel(gestionCamas, now) : null}
                />
                <details className="border-t border-slate-100 pt-2 text-[11px] text-slate-500">
                  <summary className="cursor-pointer font-medium text-slate-600 hover:text-teal-800">
                    Detalles de conexión
                  </summary>
                  <p className="mt-1 tabular-nums">
                    {isRayenExtensionVersion(report.version)
                      ? `v${report.version}`
                      : 'Versión sin confirmar'}
                    {reportAgo && ` · estado ${reportAgo}`}
                  </p>
                  {gestionDetailParts.length > 0 && (
                    <p>Gestión de Camas · {gestionDetailParts.join(' · ')}</p>
                  )}
                </details>
              </div>
            ) : (
              connection !== 'incompatible' && (
                <div className="space-y-2.5">
                  <p className="text-slate-600">{extension.message}</p>
                  {!checking && (
                    <ul
                      className="divide-y divide-slate-100 rounded-md border border-slate-100"
                      aria-label="Páginas de Eloísa"
                    >
                      {ELOISA_SOURCE_PAGES.map(page => (
                        <li
                          key={page.key}
                          className="flex items-center justify-between gap-2 px-2 py-1.5 text-[11px]"
                        >
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span
                              className={`size-1.5 shrink-0 rounded-full ${SYNC_TONE.review.dot}`}
                              aria-hidden="true"
                            />
                            <span className="truncate font-medium text-slate-700">
                              {page.shortLabel}
                            </span>
                          </span>
                          <a
                            href={page.href}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`Abrir ${page.shortLabel}`}
                            className="inline-flex h-5 shrink-0 items-center gap-0.5 rounded border border-slate-200 bg-slate-50 px-1.5 text-[10.5px] font-semibold text-teal-700 transition-colors hover:border-teal-300 hover:bg-teal-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
                          >
                            <span>Abrir</span>
                            <ExternalLink size={10} aria-hidden="true" />
                          </a>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )
            )}
            {syncQueueDetail}
            {connection === 'incompatible' && (
              <p
                data-testid="rayen-incompatible-extension-notice"
                className="mt-2 text-[11px] leading-snug text-slate-700"
              >
                {extension.message}
              </p>
            )}
            {actionError && (
              <p className={`mt-2 text-[11px] leading-snug ${SYNC_TONE.review.text}`} role="alert">
                {actionError}
              </p>
            )}
            {recoveryAction.kind !== 'none' && (
              <div className="mt-3 flex items-center justify-end">
                {recoveryAction.kind === 'refresh' && (
                  <button
                    type="button"
                    onClick={() => void handleRefresh()}
                    disabled={busy !== null}
                    data-testid="rayen-monitor-refresh"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 transition-colors hover:border-teal-200 hover:bg-teal-50 hover:text-teal-700 disabled:cursor-progress disabled:opacity-60"
                  >
                    <RefreshCw size={11} className={busy === 'refresh' ? 'animate-spin' : ''} />
                    {recoveryAction.label}
                  </button>
                )}
                {recoveryAction.kind === 'connect-gc' && (
                  <button
                    type="button"
                    onClick={() => void handleConnectGestionCamas()}
                    disabled={busy !== null}
                    data-testid="rayen-monitor-connect-gc"
                    className="inline-flex items-center gap-1 rounded-lg bg-teal-700 px-2 py-1 text-[11px] font-semibold text-white transition-colors hover:bg-teal-800 disabled:cursor-progress disabled:opacity-60"
                  >
                    <ExternalLink size={11} />
                    {recoveryAction.label}
                  </button>
                )}
                {recoveryAction.kind === 'repair' && (
                  <button
                    type="button"
                    onClick={() => void handleRepair()}
                    disabled={busy !== null}
                    data-testid="rayen-monitor-repair"
                    className="inline-flex items-center gap-1 rounded-lg bg-teal-700 px-2 py-1 text-[11px] font-semibold text-white transition-colors hover:bg-teal-800 disabled:cursor-progress disabled:opacity-60"
                  >
                    <Wrench size={11} />
                    {recoveryAction.label}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
