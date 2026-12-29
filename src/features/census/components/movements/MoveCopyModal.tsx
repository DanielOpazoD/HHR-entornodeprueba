import React, { useCallback, useMemo, useSyncExternalStore } from 'react';
import { Copy, Move, Calendar } from 'lucide-react';
import clsx from 'clsx';
import { BEDS } from '@/constants/beds';
import { useDailyRecordRecord } from '@/context/DailyRecordContext';
import { BaseModal } from '@/components/shared/BaseModal';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import { useRepositories } from '@/context/RepositoryContext';
import {
  resolveMoveCopyBedOptions,
  resolveMoveCopySourceBedName,
} from '@/features/census/components/movements/moveCopyModalController';
import { useMoveCopyTargetRecord } from '@/features/census/components/movements/useMoveCopyTargetRecord';
import { useMoveCopyModalState } from '@/features/census/components/movements/useMoveCopyModalState';
import type { MoveCopyModalProps } from '@/features/census/types/censusActionModalContracts';

const EMPTY_BED_OPTIONS: ReturnType<typeof resolveMoveCopyBedOptions> = [];
const UNAVAILABLE_AVAILABILITY_MESSAGE = 'No se pudo verificar la disponibilidad de este día.';

const subscribeNetworkStatus = (onStoreChange: () => void): (() => void) => {
  if (typeof window === 'undefined') return () => undefined;
  window.addEventListener('online', onStoreChange);
  window.addEventListener('offline', onStoreChange);
  return () => {
    window.removeEventListener('online', onStoreChange);
    window.removeEventListener('offline', onStoreChange);
  };
};

const getIsOfflineSnapshot = (): boolean =>
  typeof navigator !== 'undefined' && navigator.onLine === false;

const BED_SECTOR_GROUPS = [
  { key: 'intermedios', label: 'Intermedios', match: (id: string) => /^R\d/i.test(id) },
  { key: 'neo', label: 'Neonatología', match: (id: string) => /^NEO/i.test(id) },
  {
    key: 'hospitalizacion',
    label: 'Hospitalización',
    match: (id: string) => !/^R\d|^NEO/i.test(id),
  },
] as const;

export const MoveCopyModal: React.FC<MoveCopyModalProps> = ({
  isOpen,
  type,
  sourceBedId,
  targetBedId,
  onClose,
  onSetTarget,
  onConfirm,
}) => {
  const currentRecord = useDailyRecordRecord();
  const { dailyRecord } = useRepositories();
  const isOffline = useSyncExternalStore(subscribeNetworkStatus, getIsOfflineSnapshot, () => false);
  const sourceBedName = useMemo(
    () => resolveMoveCopySourceBedName(BEDS, sourceBedId),
    [sourceBedId]
  );
  // A failed or unconfirmed null read is never an empty census day (SAVE-01).
  const getVerifiedTargetRecord = useCallback(
    async (date: string) => {
      const result = await dailyRecord.getForDateWithMeta(date, true);
      if (!result.record && (!result.serverConfirmed || result.publication === 'superseded')) {
        throw new Error(UNAVAILABLE_AVAILABILITY_MESSAGE);
      }
      return result.record;
    },
    [dailyRecord]
  );
  const {
    selectedDate,
    dateOptions,
    canConfirm: canConfirmSelection,
    handleDateSelect,
    handleConfirm,
  } = useMoveCopyModalState({
    isOpen,
    type,
    currentRecordDate: currentRecord?.date,
    targetBedId,
    onSetTarget,
    onConfirm,
  });
  const {
    targetRecord: resolvedTargetRecord,
    isLoading: isTargetLoading,
    loadFailed: isTargetLoadFailed,
    retry: retryTargetLoad,
  } = useMoveCopyTargetRecord({
    isOpen,
    selectedDate,
    currentRecord,
    getRecordForDate: getVerifiedTargetRecord,
  });
  const isOnlineLoadFailure = isTargetLoadFailed && !isOffline;
  const isOfflineUnverified = isTargetLoadFailed && isOffline;
  const bedOptions = useMemo(
    () =>
      isOpen && currentRecord && !isOnlineLoadFailure
        ? resolveMoveCopyBedOptions({
            allBeds: BEDS,
            currentRecord,
            targetRecord: resolvedTargetRecord,
            selectedDate,
            sourceBedId,
            targetBedId,
            availabilityUnverified: isOfflineUnverified,
          })
        : EMPTY_BED_OPTIONS,
    [
      isOpen,
      currentRecord,
      isOnlineLoadFailure,
      isOfflineUnverified,
      selectedDate,
      sourceBedId,
      targetBedId,
      resolvedTargetRecord,
    ]
  );
  const groupedBeds = useMemo(
    () =>
      BED_SECTOR_GROUPS.map(group => ({
        ...group,
        beds: bedOptions.filter(bed => group.match(bed.id)),
      })).filter(group => group.beds.length > 0),
    [bedOptions]
  );
  const availableCount = useMemo(
    () => bedOptions.filter(bed => !bed.isDisabled && !bed.isUnverified).length,
    [bedOptions]
  );
  const canConfirm =
    canConfirmSelection &&
    !isTargetLoading &&
    !isOnlineLoadFailure &&
    bedOptions.some(bed => bed.id === targetBedId && !bed.isDisabled);
  const handleConfirmAction = () => {
    if (!canConfirm) {
      return;
    }
    handleConfirm();
  };

  if (!type || !currentRecord) return null;

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      onConfirm={canConfirm ? handleConfirmAction : undefined}
      title={type === 'move' ? 'Mover Paciente' : 'Copiar Paciente'}
      icon={type === 'move' ? <Move size={16} /> : <Copy size={16} />}
      size="lg"
      headerIconColor="text-teal-700"
    >
      <div className="space-y-3.5">
        {/* Date Selection (Only for Copy) */}
        {type === 'copy' && (
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-slate-600">Fecha de destino</label>
            <div className="flex gap-1 rounded-lg border border-slate-200 bg-slate-50/70 p-0.5">
              {dateOptions.map(opt => {
                const isSelected = selectedDate === opt.isoDate;

                return (
                  <button
                    key={opt.isoDate}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => handleDateSelect(opt.isoDate)}
                    className={clsx(
                      'flex flex-1 items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700',
                      isSelected
                        ? 'bg-white font-semibold text-teal-800 shadow-xs ring-1 ring-teal-600/20'
                        : 'text-slate-600 hover:text-slate-800'
                    )}
                  >
                    <Calendar
                      size={13}
                      aria-hidden="true"
                      className={isSelected ? 'text-teal-700' : 'text-slate-400'}
                    />
                    <span>{opt.label}</span>
                    <span
                      className={clsx(
                        'text-[11px] tabular-nums',
                        isSelected ? 'text-teal-700/80' : 'text-slate-400'
                      )}
                    >
                      {opt.displayDate}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="space-y-2">
          <div className="flex items-baseline justify-between gap-2">
            <p className="text-xs text-slate-500">
              Desde <span className="font-semibold text-slate-800">{sourceBedName}</span> hacia cama
              de destino
            </p>
            {!isTargetLoading && !isOnlineLoadFailure && !isOfflineUnverified && (
              <span className="text-[11px] font-medium tabular-nums text-slate-500">
                {availableCount} {availableCount === 1 ? 'libre' : 'libres'}
              </span>
            )}
          </div>

          {isOfflineUnverified && !isTargetLoading && (
            <div
              role="alert"
              className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600"
            >
              <span>{UNAVAILABLE_AVAILABILITY_MESSAGE}</span>
              <button
                type="button"
                onClick={retryTargetLoad}
                className="shrink-0 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
              >
                Reintentar
              </button>
            </div>
          )}

          <div className="max-h-[52vh] space-y-3 overflow-y-auto pr-0.5">
            {isTargetLoading ? (
              <div
                className="py-8 text-center text-xs text-slate-400"
                role="status"
                aria-live="polite"
              >
                Verificando disponibilidad…
              </div>
            ) : isOnlineLoadFailure ? (
              <div
                role="alert"
                className="flex flex-col items-center justify-center gap-2.5 rounded-lg border border-slate-200 bg-slate-50 px-4 py-7 text-center"
              >
                <p className="text-xs font-medium text-slate-600">
                  {UNAVAILABLE_AVAILABILITY_MESSAGE}
                </p>
                <button
                  type="button"
                  onClick={retryTargetLoad}
                  className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  Reintentar
                </button>
              </div>
            ) : (
              groupedBeds.map(group => (
                <div key={group.key} className="space-y-1">
                  <p className="text-[11px] font-medium text-slate-500">{group.label}</p>
                  <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
                    {group.beds.map(bed => (
                      <button
                        key={bed.id}
                        type="button"
                        onClick={() => !bed.isDisabled && onSetTarget(bed.id)}
                        disabled={bed.isDisabled}
                        className={clsx(
                          'flex h-12 flex-col justify-between rounded-lg border px-2.5 py-1.5 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700',
                          bed.isSelected
                            ? 'border-teal-600 bg-teal-50/80 ring-1 ring-teal-600'
                            : bed.isDisabled
                              ? 'cursor-not-allowed border-slate-100 bg-slate-50/70 opacity-65'
                              : 'border-slate-200 bg-white hover:border-teal-400 hover:bg-teal-50/35'
                        )}
                      >
                        <div className="flex w-full items-center justify-between gap-1">
                          <span
                            className={clsx(
                              'truncate text-xs font-semibold',
                              bed.isSelected
                                ? 'text-teal-900'
                                : bed.isDisabled
                                  ? 'text-slate-500'
                                  : 'text-slate-800'
                            )}
                          >
                            {bed.name}
                          </span>
                          <span
                            aria-hidden="true"
                            className={clsx(
                              'size-1.5 shrink-0 rounded-full',
                              bed.isBlocked
                                ? 'bg-rose-400'
                                : bed.isOccupied
                                  ? 'bg-amber-400'
                                  : bed.isUnverified
                                    ? 'bg-slate-400'
                                    : 'bg-emerald-500'
                            )}
                          />
                        </div>
                        <span
                          className={clsx(
                            'text-[10px] font-medium',
                            bed.isSelected ? 'text-teal-700' : 'text-slate-400'
                          )}
                        >
                          {bed.statusLabel}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Footer Actions */}
        <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-3">
          <button type="button" onClick={onClose} className={buttonClassName('ghost', 'sm')}>
            Cancelar
          </button>
          <button
            type="button"
            disabled={!canConfirm}
            onClick={handleConfirmAction}
            className={buttonClassName('primary', 'sm')}
          >
            Confirmar {type === 'move' ? 'Movimiento' : 'Copia'}
          </button>
        </div>
      </div>
    </BaseModal>
  );
};
