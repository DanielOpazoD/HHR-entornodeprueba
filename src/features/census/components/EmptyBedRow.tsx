import React from 'react';
import { BedDefinition } from '@/types/domain/beds';
import { LoaderCircle, Plus } from 'lucide-react';
import type { TableColumnConfig } from '@/context/TableConfigContext';

interface EmptyBedRowProps {
  bed: BedDefinition;
  columns: TableColumnConfig;
  visibleColumnCount: number;
  onActivate: (bedId: string) => void;
  readOnly?: boolean;
  isPendingClear?: boolean;
}

const EmptyBedRowComponent: React.FC<EmptyBedRowProps> = ({
  bed,
  columns,
  visibleColumnCount,
  onActivate,
  readOnly = false,
  isPendingClear = false,
}) => {
  const totalWidth = Object.values(columns).reduce((sum, width) => sum + width, 0);
  // "Tipo de cama" está oculto (rediseño 2026): la fila vacía ya no muestra la clasificación UTI/Media.
  const fixedColumnsWidth = columns.actions + columns.bed;
  const remainingWidth = totalWidth - fixedColumnsWidth;

  return (
    <tr
      className={`border-b border-slate-100/60 hover:bg-teal-50/60 focus-within:bg-teal-50/60 transition-colors group h-7 ${
        isPendingClear ? 'bg-amber-50/60' : ''
      }`}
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
        className="py-0 pl-3"
      >
        {!readOnly && !isPendingClear ? (
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-slate-500 opacity-0 transition-all duration-150 group-hover:opacity-100 focus:opacity-100 group-focus-within:opacity-100 hover:bg-medical-50 hover:text-medical-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
            onClick={() => onActivate(bed.id)}
          >
            <Plus size={12} aria-hidden="true" />
            <span>Agregar paciente</span>
          </button>
        ) : null}
      </td>
    </tr>
  );
};

export const EmptyBedRow = React.memo(EmptyBedRowComponent);
