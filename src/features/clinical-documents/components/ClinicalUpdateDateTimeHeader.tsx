/**
 * ClinicalUpdateDateTimeHeader
 *
 * Inline date/time display for clinical update sections.
 * Shows formatted date and time as text; click toggles to
 * editable date/time inputs.
 */

import { formatClinicalUpdateStamp } from '@/features/clinical-documents/domain/clinicalDocumentPresentation';
import React, { useState } from 'react';
import { Time24Input } from '@/components/ui/Time24Input';

interface ClinicalUpdateDateTimeHeaderProps {
  sectionId: string;
  date?: string;
  time?: string;
  canEdit: boolean;
  onPatchDate?: (sectionId: string, date: string) => void;
  onPatchTime?: (sectionId: string, time: string) => void;
}

export const ClinicalUpdateDateTimeHeader: React.FC<ClinicalUpdateDateTimeHeaderProps> = ({
  sectionId,
  date,
  time,
  canEdit,
  onPatchDate,
  onPatchTime,
}) => {
  const [isEditing, setIsEditing] = useState(false);
  const DisplayTag = canEdit ? 'button' : 'span';

  if (isEditing && canEdit) {
    return (
      <span
        className="inline-flex items-center gap-1.5 ml-3"
        onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setIsEditing(false);
          }
        }}
      >
        <input
          type="date"
          aria-label="Fecha"
          value={date || ''}
          onChange={e => onPatchDate?.(sectionId, e.target.value)}
          className="text-[12px] text-slate-600 border border-slate-200 rounded px-1 py-0.5"
          autoFocus
        />
        <Time24Input
          aria-label="Hora"
          value={time || ''}
          onValueChange={nextTime => onPatchTime?.(sectionId, nextTime)}
          className="text-[12px] tabular-nums text-slate-600 border border-slate-200 rounded px-1 py-0.5 w-[68px]"
        />
      </span>
    );
  }

  const stamp = formatClinicalUpdateStamp(date, time);
  return (
    <DisplayTag
      type={canEdit ? 'button' : undefined}
      aria-label={canEdit ? `Editar fecha y hora: ${stamp}` : undefined}
      className={`ml-3 text-[13px] font-normal text-slate-500 whitespace-nowrap shrink-0 ${canEdit ? 'bg-transparent border-none p-0 text-left cursor-pointer hover:text-slate-700' : ''}`}
      onClick={canEdit ? () => setIsEditing(true) : undefined}
      title={canEdit ? 'Click para editar fecha y hora' : undefined}
    >
      {stamp}
    </DisplayTag>
  );
};
