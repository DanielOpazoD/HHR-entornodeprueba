import React, { useId } from 'react';
import clsx from 'clsx';
import {
  RECEIVING_CENTERS,
  RECEIVING_CENTER_EXTRASYSTEM,
  RECEIVING_CENTER_OTHER,
} from '@/constants/clinicalMovementConstants';
import type { ReceivingCenterSelection } from '@/constants/clinicalMovementConstants';

interface TransferReceivingSectionProps {
  receivingCenter: ReceivingCenterSelection;
  receivingCenterOther: string;
  receivingCenterError?: string;
  otherCenterError?: string;
  onReceivingCenterChange: (value: string) => void;
  onReceivingCenterOtherChange: (value: string) => void;
}

export const TransferReceivingSection: React.FC<TransferReceivingSectionProps> = ({
  receivingCenter,
  receivingCenterOther,
  receivingCenterError,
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
          aria-invalid={Boolean(receivingCenterError) || undefined}
          className={clsx(
            'h-9 w-full cursor-pointer rounded-lg border bg-white px-2.5 text-sm text-slate-800 transition-colors',
            receivingCenterError ? 'border-red-300' : 'border-slate-200 hover:border-slate-300'
          )}
          value={receivingCenter}
          onChange={event => onReceivingCenterChange(event.target.value)}
        >
          {receivingCenter === '' && <option value="">Sin informar — seleccione centro…</option>}
          {RECEIVING_CENTERS.map(center => (
            <option key={center} value={center}>
              {center}
            </option>
          ))}
        </select>
        {receivingCenterError && (
          <p className="mt-1 text-xs font-medium text-red-600">{receivingCenterError}</p>
        )}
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
