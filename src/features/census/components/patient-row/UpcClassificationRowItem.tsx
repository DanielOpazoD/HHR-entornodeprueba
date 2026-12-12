import React, { useId } from 'react';
import clsx from 'clsx';
import { Check, Clock3, Pencil, X } from 'lucide-react';
import {
  resolveUpcClassification,
  resolveUpcClassificationLabel,
} from '@/domain/upc/upcClassification';
import { resolveUpcBadgeColor } from './upcClassificationTone';
import { readClinicalTimestamp } from '@/utils/dateDisplayUtils';
import type { UpcClassificationRow, UpcRowDraft } from './upcClassificationWindowModel';

interface UpcClassificationRowItemProps {
  row: UpcClassificationRow;
  draft?: UpcRowDraft;
  isSelected: boolean;
  buttonRef?: React.Ref<HTMLButtonElement>;
  canEdit: boolean;
  saving: boolean;
  onToggleMark: (checked: boolean) => void;
  onSelect: (key: string) => void;
}

export const UpcClassificationRowItem: React.FC<UpcClassificationRowItemProps> = ({
  row,
  draft,
  isSelected,
  buttonRef,
  canEdit,
  saving,
  onToggleMark,
  onSelect,
}) => {
  const statusId = useId();
  const isPending = Boolean(row.pendingReason);
  const classification = !draft
    ? row.classification
    : draft.noCriteria
      ? null
      : resolveUpcClassification({ uciCriteria: draft.uci, utiCriteria: draft.uti });
  const level = resolveUpcClassificationLabel(classification);
  const tone = resolveUpcBadgeColor(classification);
  const marked = Boolean(draft && !level);
  const editable = canEdit && (isPending || Boolean(row.classification) || Boolean(draft));
  const control =
    'inline-flex min-h-8 w-[6.5rem] shrink-0 items-center justify-center gap-1.5 rounded-md border text-[11px] font-medium has-focus-visible:ring-2 has-focus-visible:ring-teal-600';
  const time =
    !isPending && !draft && row.evaluatedAt ? readClinicalTimestamp(row.evaluatedAt)?.hhmm : null;
  const Icon = draft ? Pencil : isPending ? Clock3 : Check;
  const status = draft ? 'Borrador' : isPending ? 'Pendiente' : 'Confirmada';
  return (
    <li
      className={clsx(
        'flex items-center gap-2 border-b border-slate-100 pr-3 pl-3.5',
        isSelected ? 'bg-teal-50 shadow-[inset_3px_0_0_var(--color-teal-600)]' : 'hover:bg-slate-50'
      )}
    >
      <button
        ref={buttonRef}
        type="button"
        aria-current={isSelected ? 'true' : undefined}
        aria-labelledby={`${statusId}-name`}
        aria-describedby={statusId}
        disabled={saving}
        onClick={() => onSelect(row.key)}
        className="min-w-0 flex-1 cursor-pointer rounded py-2.5 text-left focus-visible:-outline-offset-2 focus-visible:outline-teal-600 disabled:cursor-wait"
      >
        <span
          id={`${statusId}-name`}
          className="block text-xs leading-snug break-words text-slate-800"
        >
          <strong>{row.bedName}</strong>
          <span aria-hidden="true"> · </span>
          <span className="font-medium">{row.patientName}</span>
        </span>
        <span
          id={statusId}
          aria-live={isSelected ? 'polite' : undefined}
          className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[11px] leading-tight"
        >
          <span
            title={draft ? undefined : (row.pendingReason ?? undefined)}
            className={clsx(
              'inline-flex items-center gap-1 font-medium',
              draft ? 'text-slate-700' : isPending ? 'text-amber-800' : 'text-teal-800'
            )}
          >
            <Icon size={12} aria-hidden="true" />
            {status}{' '}
            {(level || draft || !isPending) && (
              <span className="sr-only">· {level || 'Sin criterios'}</span>
            )}
            {time && <time dateTime={row.evaluatedAt}>· {time}</time>}
          </span>
          {row.rut && <span className="text-slate-500"> {row.rut}</span>}
        </span>
      </button>
      {level ? (
        <span className={clsx(control, tone.bg, tone.border, tone.text)}>
          <strong className="font-semibold">UPC-{level}</strong>
          {editable && (
            <button
              type="button"
              aria-label={`Marcar sin criterios UPC en ${row.bedName}`}
              title="Marcar sin criterios"
              disabled={saving}
              onClick={() => onToggleMark(true)}
              className="-mr-1 inline-grid size-6 cursor-pointer place-items-center rounded hover:bg-white disabled:cursor-wait"
            >
              <X size={14} aria-hidden="true" />
            </button>
          )}
        </span>
      ) : editable ? (
        <label
          className={clsx(
            control,
            marked
              ? 'border-teal-300 bg-teal-100 text-teal-900'
              : 'border-slate-200 bg-white text-slate-700 hover:border-teal-400',
            saving ? 'cursor-wait opacity-60' : 'cursor-pointer'
          )}
        >
          <input
            type="checkbox"
            aria-label={`Sin criterios UPC en ${row.bedName}`}
            checked={marked}
            disabled={saving}
            onChange={event => onToggleMark(event.currentTarget.checked)}
            className="size-3.5 cursor-[inherit] accent-teal-700"
          />
          Sin criterios
        </label>
      ) : (
        !isPending && (
          <span className="w-[6.5rem] shrink-0 text-center text-[11px] font-medium text-slate-600">
            Sin criterios
          </span>
        )
      )}
    </li>
  );
};
