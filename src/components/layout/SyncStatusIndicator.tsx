import { useEffect, useId, useRef } from 'react';
import type { FocusEvent, KeyboardEvent } from 'react';
import { AlertTriangle, Cloud, CloudOff, Database, RefreshCw, WifiOff } from 'lucide-react';
import clsx from 'clsx';
import type { SyncStatus } from '@/context/dailyRecordContextContracts';
import { useDailyRecordStatus } from '@/context/DailyRecordContext';
import { useDatabaseFallbackStatus } from '@/hooks/useDatabaseFallbackStatus';
import { useDropdownMenu } from '@/hooks/useDropdownMenu';
import {
  useSyncQueueAlertCounts,
  type SyncQueueAlertCounts,
} from '@/hooks/useSyncQueueAlertCounts';
import { defaultBrowserWindowRuntime } from '@/shared/runtime/browserWindowRuntimeCore';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import StorageStatusBadge from './StorageStatusBadge';

/** Local navigation disclosures; no shared application or clinical state. */
const useNavbarDisclosure = (scopeKey?: string) => {
  const { isOpen, menuRef, toggle, close } = useDropdownMenu();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    close();
  }, [close, scopeKey]);

  const closeAndRestoreFocus = () => {
    close();
    triggerRef.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && isOpen) {
      event.preventDefault();
      event.stopPropagation();
      closeAndRestoreFocus();
    }
  };

  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
      close();
    }
  };

  return {
    isOpen,
    menuRef,
    triggerRef,
    panelId,
    toggle,
    close,
    closeAndRestoreFocus,
    onKeyDown,
    onBlur,
  };
};

const slot =
  'flex h-8 w-7 sm:w-[88px] shrink-0 items-center justify-center gap-1 rounded-full border text-[10px] font-semibold uppercase';
const issues = {
  error: { icon: AlertTriangle, label: 'Error', detail: 'Guardado sin confirmar' },
  conflict: { icon: AlertTriangle, label: 'Revisar', detail: 'Conflicto pendiente de revisión' },
  fallback: { icon: Database, label: 'Limitado', detail: 'Guardado local limitado' },
  offline: { icon: WifiOff, label: 'Sin red', detail: 'Sin conexión al servidor' },
  local: { icon: CloudOff, label: 'Local', detail: 'Copia local sin confirmar en el servidor' },
};

interface SyncConditions extends SyncQueueAlertCounts {
  fallback: boolean;
  offline: boolean;
}

function primaryIssue(
  status: SyncStatus,
  { failed, conflict, fallback, offline }: SyncConditions
): keyof typeof issues | null {
  if (status === 'error' || failed > 0) return 'error';
  if (conflict > 0) return 'conflict';
  if (fallback) return 'fallback';
  if (offline) return 'offline';
  if (status === 'local') return 'local';
  return null;
}

export function SyncStatusIndicator({
  isFirebaseConnected = true,
}: {
  isFirebaseConnected?: boolean;
}) {
  const { syncStatus, lastSyncTime } = useDailyRecordStatus();
  const counts = useSyncQueueAlertCounts();
  const fallback = useDatabaseFallbackStatus();
  const conditions = { ...counts, fallback, offline: !isFirebaseConnected };
  const issue = primaryIssue(syncStatus, conditions);
  if (issue) return <SyncIssue key={issue} issue={issue} {...conditions} />;

  const saving = syncStatus === 'saving';
  const visible = saving || (syncStatus === 'saved' && Boolean(lastSyncTime));
  const label = saving ? 'Guardando' : 'Guardado';
  const detail = saving ? 'Enviando cambios al servidor…' : 'El servidor confirmó el guardado.';
  const Icon = saving ? RefreshCw : Cloud;

  return (
    <div
      data-testid="sync-status-indicator-slot"
      className={clsx(
        slot,
        !visible && 'invisible',
        saving
          ? 'border-blue-300/40 bg-blue-500/20 text-blue-100'
          : 'border-emerald-300/25 bg-emerald-500/10 text-emerald-100'
      )}
      aria-hidden={!visible}
      role="status"
      title={visible ? detail : undefined}
      aria-label={visible ? `${label}. ${detail}` : undefined}
    >
      {visible && (
        <>
          <Icon
            size={12}
            className={saving ? 'motion-safe:animate-spin' : undefined}
            aria-hidden="true"
          />
          <span className="hidden sm:inline">{label}</span>
        </>
      )}
    </div>
  );
}

interface SyncIssueProps extends SyncConditions {
  issue: keyof typeof issues;
}

function SyncIssue({ issue, failed, conflict, fallback, offline }: SyncIssueProps) {
  const { isOpen, menuRef, triggerRef, panelId, toggle, closeAndRestoreFocus, onKeyDown, onBlur } =
    useNavbarDisclosure();
  const { icon: Icon, label, detail } = issues[issue];
  const error = issue === 'error';
  return (
    <div ref={menuRef} className="relative shrink-0" onKeyDown={onKeyDown} onBlur={onBlur}>
      <span className="sr-only" role={error ? 'alert' : 'status'}>
        {detail}
      </span>
      <button
        type="button"
        data-testid="sync-status-indicator-slot"
        ref={triggerRef}
        className={clsx(
          slot,
          'hover:brightness-110',
          error
            ? 'border-red-200/60 bg-red-800 text-white'
            : 'border-amber-200/60 bg-amber-50 text-amber-950'
        )}
        title={detail}
        aria-label={`${label}. ${detail}`}
        aria-expanded={isOpen}
        aria-controls={isOpen ? panelId : undefined}
        onClick={toggle}
      >
        <Icon size={13} aria-hidden="true" />
        <span className="hidden sm:inline">{label}</span>
      </button>
      {isOpen && (
        <div
          id={panelId}
          role="region"
          aria-label="Estado de sincronización"
          className="fixed inset-x-3 top-full z-10 mt-1 max-h-[75dvh] space-y-2 overflow-auto rounded-lg border border-slate-200 bg-white p-3 text-xs leading-relaxed text-slate-700 shadow-lg sm:absolute sm:left-auto sm:right-0 sm:w-72"
        >
          {error && (
            <p>
              <strong className="text-red-800">Guardado sin confirmar.</strong>{' '}
              {failed > 0 &&
                `Hay ${failed} ${failed === 1 ? 'cambio con error' : 'cambios con error'}. `}
              Revisa los datos antes de reintentar.
            </p>
          )}
          {conflict > 0 && (
            <p>
              <strong>
                {conflict} {conflict === 1 ? 'conflicto pendiente' : 'conflictos pendientes'} de
                revisión.
              </strong>{' '}
              Compara la copia local con la del servidor antes de volver a editar.
            </p>
          )}
          {offline && (
            <p>Sin conexión al servidor. Comprueba la red y espera la confirmación del guardado.</p>
          )}
          {issue === 'local' && (
            <p>
              El cambio está en este equipo. Comprueba la conexión y verifica que se sincronice
              antes de cerrar.
            </p>
          )}
          {fallback && <StorageStatusBadge onClose={closeAndRestoreFocus} />}
          <p className="text-slate-600">Al recargar puedes perder cambios sin guardar.</p>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              className="rounded px-2 py-1 hover:bg-slate-100"
              onClick={closeAndRestoreFocus}
            >
              Cerrar
            </button>
            <button
              type="button"
              className={buttonClassName('primary', 'xs')}
              onClick={() => defaultBrowserWindowRuntime.reload()}
            >
              Recargar
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
