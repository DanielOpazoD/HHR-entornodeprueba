import React, { useState } from 'react';
import { BedDefinition } from '@/types/domain/beds';
import { LoaderCircle, Lock, Plus } from 'lucide-react';
import type { TableColumnConfig } from '@/context/TableConfigContext';
import {
  BED_BLOCK_QUICK_REASONS,
  validateBedManagerReason,
} from '@/features/census/controllers/bedManagerModalController';

interface EmptyBedRowProps {
  bed: BedDefinition;
  columns: TableColumnConfig;
  visibleColumnCount: number;
  onActivate: (bedId: string) => void;
  onBlockBed?: (bedId: string, reason: string) => void;
  readOnly?: boolean;
  isPendingClear?: boolean;
}

const EmptyBedRowComponent: React.FC<EmptyBedRowProps> = ({
  bed,
  columns,
  visibleColumnCount,
  onActivate,
  onBlockBed,
  readOnly = false,
  isPendingClear = false,
}) => {
  const [isBlocking, setIsBlocking] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  const totalWidth = Object.values(columns).reduce((sum, width) => sum + width, 0);
  // "Tipo de cama" está oculto (rediseño 2026): la fila vacía ya no muestra la clasificación UTI/Media.
  const fixedColumnsWidth = columns.actions + columns.bed;
  const remainingWidth = totalWidth - fixedColumnsWidth;
  const canBlockInline = !readOnly && !isPendingClear && !bed.isExtra && Boolean(onBlockBed);

  const cancelBlocking = () => {
    setIsBlocking(false);
    setReason('');
    setError(null);
  };

  const confirmBlocking = () => {
    if (!onBlockBed) return;
    const validation = validateBedManagerReason(reason);
    if (!validation.ok) {
      setError(validation.error.message);
      return;
    }
    onBlockBed(bed.id, validation.value);
    cancelBlocking();
  };

  return (
    <tr
      className={`border-b border-slate-100/60 hover:bg-teal-50/60 focus-within:bg-teal-50/60 transition-colors group ${
        isBlocking ? 'bg-amber-50/50' : 'h-7'
      } ${isPendingClear ? 'bg-amber-50/60' : ''}`}
      aria-busy={isPendingClear}
      data-bed-id={bed.id}
      data-clear-pending={isPendingClear || undefined}
    >
      <td
        style={{ width: columns.actions }}
        className="py-0 px-1 border-r border-slate-100 text-center print:hidden"
      >
        {isPendingClear ? (
          <span
            className="inline-flex items-center justify-center text-amber-600"
            role="status"
            aria-label="Guardando limpieza de la cama"
          >
            <LoaderCircle size={13} className="animate-spin" aria-hidden="true" />
          </span>
        ) : null}
      </td>

      <td
        style={{ width: columns.bed }}
        className="py-0 px-1 border-r border-slate-100 text-center"
      >
        <span className="whitespace-nowrap text-slate-600 font-semibold text-xs">{bed.name}</span>
      </td>

      <td
        colSpan={Math.max(1, visibleColumnCount - 2)}
        style={{ width: remainingWidth }}
        className={isBlocking ? 'py-1.5 pl-3 pr-2' : 'py-0 pl-3'}
      >
        {!readOnly && !isPendingClear ? (
          isBlocking && canBlockInline ? (
            <div
              className="flex flex-wrap items-center gap-1.5"
              onKeyDown={event => {
                if (event.key === 'Escape') {
                  event.stopPropagation();
                  cancelBlocking();
                }
              }}
            >
              {BED_BLOCK_QUICK_REASONS.map(preset => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => {
                    setReason(preset);
                    setError(null);
                  }}
                  className={`rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors ${
                    reason.trim() === preset
                      ? 'border-amber-500 bg-amber-100 text-amber-900'
                      : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  {preset}
                </button>
              ))}
              <input
                type="text"
                autoFocus
                maxLength={100}
                value={reason}
                aria-label={`Motivo de bloqueo para cama ${bed.name}`}
                placeholder="Motivo de bloqueo…"
                onChange={event => {
                  setReason(event.target.value);
                  if (error) setError(null);
                }}
                onKeyDown={event => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    confirmBlocking();
                  }
                }}
                className="h-6 w-44 rounded-md border border-slate-300 bg-white px-2 text-[11px] text-slate-700 focus:border-teal-600 focus:outline-none focus:ring-1 focus:ring-teal-600"
              />
              <button
                type="button"
                onClick={confirmBlocking}
                className="h-6 rounded-md bg-amber-600 px-2 text-[11px] font-semibold text-white transition-colors hover:bg-amber-700"
              >
                Confirmar
              </button>
              <button
                type="button"
                onClick={cancelBlocking}
                className="h-6 rounded-md border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-600 transition-colors hover:bg-slate-100"
              >
                Cancelar
              </button>
              {error ? <span className="text-[11px] font-medium text-red-600">{error}</span> : null}
            </div>
          ) : (
            <div className="inline-flex items-center gap-1.5">
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-slate-500 opacity-0 transition-all duration-150 group-hover:opacity-100 focus:opacity-100 group-focus-within:opacity-100 hover:bg-medical-50 hover:text-medical-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
                onClick={() => onActivate(bed.id)}
              >
                <Plus size={12} aria-hidden="true" />
                <span>Agregar paciente</span>
              </button>
              {canBlockInline ? (
                <button
                  type="button"
                  aria-label={`Bloquear cama ${bed.name}`}
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-slate-400 opacity-0 transition-all duration-150 group-hover:opacity-100 focus:opacity-100 group-focus-within:opacity-100 hover:bg-amber-50 hover:text-amber-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-amber-700"
                  onClick={() => setIsBlocking(true)}
                >
                  <Lock size={11} aria-hidden="true" />
                  <span>Bloquear</span>
                </button>
              ) : null}
            </div>
          )
        ) : null}
      </td>
    </tr>
  );
};

export const EmptyBedRow = React.memo(EmptyBedRowComponent);
