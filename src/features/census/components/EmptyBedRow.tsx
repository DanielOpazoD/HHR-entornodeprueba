import React, { useState } from 'react';
import { BedDefinition } from '@/types/domain/beds';
import { LoaderCircle, Lock, Plus } from 'lucide-react';
import type { TableColumnConfig } from '@/context/TableConfigContext';
import { BedBlockReasonEditor } from './BedBlockReasonEditor';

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

  const totalWidth = Object.values(columns).reduce((sum, width) => sum + width, 0);
  // "Tipo de cama" está oculto (rediseño 2026): la fila vacía ya no muestra la clasificación UTI/Media.
  const fixedColumnsWidth = columns.actions + columns.bed;
  const remainingWidth = totalWidth - fixedColumnsWidth;
  const canBlockInline = !readOnly && !isPendingClear && !bed.isExtra && Boolean(onBlockBed);

  return (
    <tr
      className={`border-b border-slate-100/70 bg-slate-50/35 hover:bg-[var(--hhr-table-row-hover)] focus-within:bg-teal-50/60 transition-colors group ${
        isBlocking ? 'bg-slate-50/90' : 'h-7'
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
        <span className="whitespace-nowrap text-slate-400 group-hover:text-slate-700 font-semibold text-xs transition-colors">
          {bed.name}
        </span>
      </td>

      <td
        colSpan={Math.max(1, visibleColumnCount - 2)}
        style={{ width: remainingWidth }}
        className={isBlocking ? 'py-1 pl-3 pr-2' : 'py-0 pl-3'}
      >
        {!readOnly && !isPendingClear ? (
          isBlocking && canBlockInline && onBlockBed ? (
            <BedBlockReasonEditor
              inputLabel={`Motivo de bloqueo para cama ${bed.name}`}
              submitLabel="Confirmar"
              onSubmit={reason => {
                onBlockBed(bed.id, reason);
                setIsBlocking(false);
              }}
              onCancel={() => setIsBlocking(false)}
            />
          ) : (
            <div className="inline-flex items-center gap-1.5">
              <button
                type="button"
                className="hhr-reveal inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-slate-500 hover:bg-medical-50 hover:text-medical-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
                onClick={() => onActivate(bed.id)}
              >
                <Plus size={12} aria-hidden="true" />
                <span>Agregar paciente</span>
              </button>
              {canBlockInline ? (
                <button
                  type="button"
                  aria-label={`Bloquear cama ${bed.name}`}
                  className="hhr-reveal inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-slate-500 hover:bg-amber-50 hover:text-amber-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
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
