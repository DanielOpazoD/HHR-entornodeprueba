import React, { useId } from 'react';
import clsx from 'clsx';
import {
  RECEIVING_CENTERS,
  RECEIVING_CENTER_EXTRASYSTEM,
  RECEIVING_CENTER_OTHER,
} from '@/constants/clinicalMovementConstants';
import type { ReceivingCenter } from '@/constants/clinicalMovementConstants';

interface TransferReceivingSectionProps {
  receivingCenter: ReceivingCenter;
  receivingCenterOther: string;
  otherCenterError?: string;
  onReceivingCenterChange: (value: string) => void;
  onReceivingCenterOtherChange: (value: string) => void;
}

export const TransferReceivingSection: React.FC<TransferReceivingSectionProps> = ({
  receivingCenter,
  receivingCenterOther,
  otherCenterError,
  onReceivingCenterChange,
  onReceivingCenterOtherChange,
}) => {
  const receivingCenterId = useId();
  const receivingCenterOtherId = useId();

  return (
    <div className="space-y-2">
      <div className="space-y-1">
        <label htmlFor={receivingCenterId} className="block text-[11px] font-medium text-slate-600">
          Centro que Recibe
        </label>
        <select
          id={receivingCenterId}
          className="h-9 w-full cursor-pointer rounded-lg border border-slate-200 bg-white px-2.5 text-sm text-slate-800 transition-colors hover:border-slate-300"
          value={receivingCenter}
          onChange={event => onReceivingCenterChange(event.target.value)}
        >
          {RECEIVING_CENTERS.map(center => (
            <option key={center} value={center}>
              {center}
            </option>
          ))}
        </select>
      </div>

      {(receivingCenter === RECEIVING_CENTER_OTHER ||
        receivingCenter === RECEIVING_CENTER_EXTRASYSTEM) && (
        <div className="space-y-1">
          <label
            htmlFor={receivingCenterOtherId}
            className="block text-[11px] font-medium text-slate-600"
          >
            Especifique Centro
          </label>
          <input
            id={receivingCenterOtherId}
            type="text"
            aria-invalid={Boolean(otherCenterError) || undefined}
            className={clsx(
              'h-9 w-full rounded-lg border bg-white px-2.5 text-sm text-slate-800 transition-colors',
              otherCenterError ? 'border-red-300' : 'border-slate-200 hover:border-slate-300'
            )}
            value={receivingCenterOther}
            onChange={event => onReceivingCenterOtherChange(event.target.value)}
            placeholder="Nombre del centro…"
            autoFocus
          />
          {otherCenterError && (
            <p className="mt-1 text-xs font-medium text-red-600">{otherCenterError}</p>
          )}
        </div>
      )}
    </div>
  );
};
