import React, { useMemo } from 'react';
import clsx from 'clsx';
import { ClipboardList } from 'lucide-react';
import { resolveUpcReviewReason } from '@/features/census/domain/upcEvaluationPolicy';
import { resolveEffectiveUpcState, isUpcEligibleBedId } from '@/shared/census/upcBedPolicy';
import { resolveUpcClassificationLabel } from '@/domain/upc/upcClassification';
import { resolveUpcBadgeColor } from './upcClassificationTone';
import type { UpcChecklistRecord } from '@/domain/upc/upcContracts';
import type { BaseCellProps } from './inputCellTypes';
import { PatientEmptyCell } from './PatientEmptyCell';
import { useUpcClassificationWindowOpener } from './UpcClassificationWindowContext';
import { resolveUpcCellSubjectIdentity } from './upcCellSubjectIdentity';

interface UpcChecklistCellProps extends BaseCellProps {
  currentDateString: string;
  checklist: UpcChecklistRecord | undefined;
}

/**
 * UPC cell of the census row. It shows the classification badge and opens the day-level UPC panel
 * (never an anchored popover) with this bed already focused.
 */
export const UpcChecklistCell: React.FC<UpcChecklistCellProps> = ({
  data,
  currentDateString,
  isSubRow = false,
  isEmpty = false,
  readOnly = false,
  readOnlyReason,
  checklist,
}) => {
  const { openUpcWindow } = useUpcClassificationWindowOpener();
  const eligible = isUpcEligibleBedId(data.bedId);
  const reviewReason = resolveUpcReviewReason(checklist, data.bedId, currentDateString);

  const { label, colors } = useMemo(() => {
    const classification = resolveEffectiveUpcState({
      bedId: data.bedId,
      isUPC: data.isUPC,
      checklist,
    }).classification;
    return {
      label: resolveUpcClassificationLabel(classification),
      colors: resolveUpcBadgeColor(classification),
    };
  }, [checklist, data.bedId, data.isUPC]);

  if (isEmpty && !isSubRow) {
    return <PatientEmptyCell tdClassName="p-0.5 text-center w-[26px]" />;
  }

  if (!eligible) {
    return (
      <td className="p-0.5 text-center w-[26px]" title="UPC disponible solo en R1-R4, Neo 1-2">
        <span className="text-slate-300 text-[9px]">—</span>
      </td>
    );
  }

  return (
    <td className="p-0.5 text-center w-[26px] relative">
      <button
        type="button"
        onClick={event => {
          event.currentTarget.focus();
          openUpcWindow(data.bedId, {
            crib: isSubRow,
            episodeIdentity: resolveUpcCellSubjectIdentity(data),
            triggerElement: event.currentTarget,
          });
        }}
        aria-label={
          readOnly ? 'Consultar clasificación UPC del día' : reviewReason || 'Editar evaluación UPC'
        }
        aria-haspopup="dialog"
        className={clsx(
          'inline-flex min-h-8 flex-col items-center justify-center gap-0.5 rounded-md py-1 text-[10px] font-semibold leading-tight transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-teal-700',
          reviewReason ? 'min-w-8 px-1' : '@container w-full max-w-12',
          readOnly && 'cursor-default',
          !reviewReason && label
            ? clsx(colors.text, colors.bg, !readOnly && 'hover:opacity-80')
            : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
        )}
        title={
          readOnlyReason ||
          reviewReason ||
          (label
            ? `UPC-${label} — Click para editar criterios`
            : 'Sin criterios UPC — Click para revisar la clasificación del día')
        }
      >
        {label && <span>{label}</span>}
        {reviewReason ? (
          <ClipboardList size={15} aria-hidden="true" />
        ) : !label ? (
          <span className="@max-[41px]:text-[9px] @max-[41px]:tracking-tighter">Sin criterios</span>
        ) : null}
      </button>
    </td>
  );
};
