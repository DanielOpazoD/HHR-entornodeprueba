/**
 * SyncStatusIndicator - Visual indicator for data synchronization status
 * Shows saving, saved, and error states with animations
 */

import React from 'react';
import { Cloud, CloudOff, RefreshCw, AlertTriangle } from 'lucide-react';
import clsx from 'clsx';
import { useDailyRecordStatus } from '@/context/DailyRecordContext';
import { CLINICAL_TIME_ZONE } from '@/utils/clinicalTimeZone';
import { requestOpenLocalSyncQueue } from '@/shared/runtime/localSyncQueueEvent';

const SYNC_STATUS_IDLE_SLOT_CLASS =
  'hidden sm:flex h-8 w-[88px] items-center justify-center gap-1.5 rounded-full border border-transparent px-0 py-0 text-[10px] font-semibold uppercase tracking-wider invisible';

const SYNC_STATUS_ACTIVE_SLOT_CLASS =
  'flex h-8 w-7 sm:w-[88px] shrink-0 items-center justify-center gap-1.5 rounded-full border px-0 py-0 text-[10px] font-semibold uppercase tracking-normal transition-colors duration-200';

export const SyncStatusIndicator: React.FC = () => {
  const { syncStatus, lastSyncTime } = useDailyRecordStatus();

  if (syncStatus === 'idle' || (syncStatus === 'saved' && !lastSyncTime)) {
    return (
      <div
        className={SYNC_STATUS_IDLE_SLOT_CLASS}
        data-testid="sync-status-indicator-slot"
        aria-hidden="true"
      />
    );
  }

  const getStatusConfig = () => {
    switch (syncStatus) {
      case 'saved':
        return {
          icon: Cloud,
          text: 'Guardado',
          bgColor: 'bg-emerald-500/10',
          borderColor: 'border-emerald-300/25',
          textColor: 'text-emerald-100',
          iconColor: 'text-emerald-200',
          animate: false,
        };
      case 'saving':
        return {
          icon: RefreshCw,
          text: 'Guardando',
          bgColor: 'bg-blue-500/20',
          borderColor: 'border-blue-400/50',
          textColor: 'text-blue-200',
          iconColor: 'text-blue-300',
          animate: true,
        };
      case 'local':
        return {
          icon: CloudOff,
          text: 'Pendiente',
          bgColor: 'bg-amber-500/20',
          borderColor: 'border-amber-400/50',
          textColor: 'text-amber-100',
          iconColor: 'text-amber-200',
          animate: false,
        };
      case 'error':
        return {
          icon: AlertTriangle,
          text: 'Error',
          bgColor: 'bg-red-500/20',
          borderColor: 'border-red-400/50',
          textColor: 'text-red-200',
          iconColor: 'text-red-300',
          animate: false,
        };
      default:
        return {
          icon: Cloud,
          text: 'Estado',
          bgColor: 'bg-white/[0.06]',
          borderColor: 'border-white/[0.1]',
          textColor: 'text-white/50',
          iconColor: 'text-white/40',
          animate: false,
        };
    }
  };

  const config = getStatusConfig();
  const Icon = config.icon;

  const timeString =
    syncStatus === 'local'
      ? 'Guardado en este equipo. Falta confirmar el envío.'
      : syncStatus === 'saved'
        ? 'El servidor confirmó el guardado.'
        : syncStatus === 'saving'
          ? 'Enviando cambios al servidor…'
          : lastSyncTime
            ? `Última sync: ${lastSyncTime.toLocaleTimeString('es-CL', { timeZone: CLINICAL_TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}`
            : 'Esperando conexión…';

  const isActionable = syncStatus === 'local' || syncStatus === 'error';
  const ariaLabel = isActionable
    ? `${config.text}: ${timeString} Abrir cola local de sincronización`
    : `${config.text}: ${timeString}`;

  if (isActionable) {
    return (
      <button
        type="button"
        onClick={requestOpenLocalSyncQueue}
        className={clsx(
          SYNC_STATUS_ACTIVE_SLOT_CLASS,
          'cursor-pointer hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80',
          config.bgColor,
          config.borderColor,
          config.textColor
        )}
        title={`${timeString} Haz clic para revisar la cola local.`}
        aria-label={ariaLabel}
        data-testid="sync-status-indicator-slot"
      >
        <Icon size={12} className={clsx(config.iconColor, config.animate && 'animate-spin')} />
        <span className="hidden sm:inline">{config.text}</span>
      </button>
    );
  }

  return (
    <div
      className={clsx(
        SYNC_STATUS_ACTIVE_SLOT_CLASS,
        config.bgColor,
        config.borderColor,
        config.textColor
      )}
      title={timeString}
      role="status"
      aria-label={ariaLabel}
      data-testid="sync-status-indicator-slot"
    >
      <Icon size={12} className={clsx(config.iconColor, config.animate && 'animate-spin')} />
      <span className="hidden sm:inline">{config.text}</span>
    </div>
  );
};
