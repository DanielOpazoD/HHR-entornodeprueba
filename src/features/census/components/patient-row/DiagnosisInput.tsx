import type { CesareanLabor, DeliveryRoute, PatientData } from '@/types/domain/patient';

/**
 * Free-text diagnosis input with Eloísa CIE-10 badge.
 */

import React from 'react';
import clsx from 'clsx';
import { RotateCcw } from 'lucide-react';
import { DebouncedInput } from '@/components/ui/DebouncedInput';
import { DeliveryRoutePopover } from './DeliveryRoutePopover';
import { buildRestoreEloisaDiagnosisPatch } from '@/shared/census/diagnosisManualOverridePolicy';
import {
  isGinecobstetriciaSpecialty,
  isObstetricGinecobstetricia,
} from '@/shared/census/ginecobstetriciaClassification';
import { PatientInputSchema } from '@/features/census/domain/inputSchemas';

import { BaseCellProps, DebouncedTextHandler } from './inputCellTypes';
import { PatientEmptyCell } from './PatientEmptyCell';

interface DiagnosisCodeBadgeProps {
  code?: string;
  description?: string;
  className?: string;
}

export const DiagnosisCodeBadge: React.FC<DiagnosisCodeBadgeProps> = ({
  code,
  description,
  className = '',
}) => {
  const normalizedCode = code?.trim();
  if (!normalizedCode) return null;

  const tooltip = [normalizedCode, description?.trim()].filter(Boolean).join(' · ');

  return (
    <span
      className={`inline-flex max-w-14 items-center truncate rounded border border-slate-200/80 bg-slate-50 px-1 py-0.5 font-mono text-clinical-2xs font-medium text-slate-600 ${className}`}
      title={`CIE-10: ${tooltip}`}
      aria-label={`CIE-10 ${tooltip}`}
    >
      {normalizedCode}
    </span>
  );
};

interface DiagnosisInputProps extends BaseCellProps {
  onChange: DebouncedTextHandler;
  onMultipleUpdate?: (fields: Partial<PatientData>) => void;
  onDeliveryRouteChange?: (
    route: DeliveryRoute | undefined,
    date: string | undefined,
    cesareanLabor: CesareanLabor | undefined
  ) => void;
}

export const DiagnosisInput: React.FC<DiagnosisInputProps> = ({
  data,
  isSubRow = false,
  isEmpty = false,
  readOnly = false,
  readOnlyReason,
  onChange,
  onMultipleUpdate,
  onDeliveryRouteChange,
}) => {
  const isGinecobstetricia = isGinecobstetriciaSpecialty(data.specialty);
  const canShowDeliveryRoute =
    isGinecobstetricia && isObstetricGinecobstetricia(data.ginecobstetriciaType);
  const canShowRestoreEloisaDiagnosis =
    !readOnly &&
    isSubRow &&
    !isEmpty &&
    Boolean(data.diagnosisManualOverride) &&
    Boolean(onMultipleUpdate);
  const freeTextRightPadding =
    data.cie10Code && canShowDeliveryRoute
      ? 'pr-24'
      : canShowDeliveryRoute || data.cie10Code || canShowRestoreEloisaDiagnosis
        ? 'pr-16'
        : undefined;
  const hasPathologyError =
    Boolean(data.pathology) &&
    !PatientInputSchema.shape.pathology.safeParse(data.pathology).success;

  if (isEmpty && !isSubRow) {
    return <PatientEmptyCell tdClassName="py-0.5 px-1 border-r border-slate-200 min-w-[160px]" />;
  }

  return (
    <td
      className="census-diagnosis-cell py-0.5 px-1 border-r border-slate-200 min-w-[160px]"
      title={readOnlyReason}
    >
      <div className="relative w-full">
        {isSubRow ? (
          <div
            className={clsx(
              // The frame shows the shared focus ring; the overlaid input does not draw its own.
              'group/diag relative min-h-6 w-full min-w-0 rounded border transition-all duration-200 focus-within:outline-2 focus-within:outline-offset-2',
              hasPathologyError
                ? 'border-red-400 focus-within:border-red-500 focus-within:outline-red-700'
                : 'border-slate-200 focus-within:outline-teal-700',
              'census-inline-field'
            )}
          >
            <DebouncedInput
              type="text"
              id={`diagnosis-${data.bedId}-crib`}
              name={`diagnosis-${data.bedId}-crib`}
              aria-invalid={hasPathologyError || undefined}
              className={clsx(
                'absolute inset-0 h-full w-full rounded border-0 bg-white px-2 text-xs text-slate-800 opacity-0 focus:opacity-100 focus:outline-none',
                freeTextRightPadding
              )}
              placeholder="Diagnóstico (texto libre)"
              value={data.pathology || ''}
              onChange={onChange('pathology')}
              disabled={readOnly}
              title={readOnlyReason}
            />
            <span
              aria-hidden="true"
              className={clsx(
                'block min-w-0 break-words px-2 py-0.5 text-xs leading-snug line-clamp-2 group-focus-within/diag:invisible',
                data.pathology ? 'text-slate-800' : 'italic text-slate-400',
                freeTextRightPadding
              )}
            >
              {data.pathology || 'Diagnóstico (texto libre)'}
            </span>
          </div>
        ) : (
          <DebouncedInput
            type="text"
            id={`diagnosis-${data.bedId}`}
            name={`diagnosis-${data.bedId}`}
            // The app-wide focus ring turns red on an invalid field.
            aria-invalid={hasPathologyError || undefined}
            className={clsx(
              'census-inline-field w-full border rounded transition-all duration-200 text-[13px] h-7 px-2',
              hasPathologyError ? 'border-red-400 focus:border-red-500' : 'border-slate-200',
              freeTextRightPadding
            )}
            placeholder="Diagnóstico (texto libre)"
            value={data.pathology || ''}
            onChange={onChange('pathology')}
            disabled={readOnly}
            title={readOnlyReason}
          />
        )}

        <div className="absolute right-1 top-1/2 -translate-y-1/2 flex items-center gap-1">
          {canShowRestoreEloisaDiagnosis && (
            <button
              type="button"
              data-testid={`diagnosis-restore-eloisa-${data.bedId}`}
              className="rounded border border-slate-200 bg-white p-0.5 text-teal-700 hover:border-teal-300 hover:bg-teal-50"
              title="Diagnóstico editado a mano · volver a sincronizar desde Eloísa"
              aria-label="Sincronizar diagnóstico con Eloísa"
              onClick={() => onMultipleUpdate?.(buildRestoreEloisaDiagnosisPatch())}
            >
              <RotateCcw size={11} />
            </button>
          )}
          <DiagnosisCodeBadge
            code={data.cie10Code}
            description={data.cie10Description || data.pathology}
          />
          {canShowDeliveryRoute && onDeliveryRouteChange && (
            <DeliveryRoutePopover
              deliveryRoute={data.deliveryRoute}
              deliveryDate={data.deliveryDate}
              deliveryCesareanLabor={data.deliveryCesareanLabor}
              onSave={onDeliveryRouteChange}
              disabled={readOnly}
            />
          )}
        </div>
      </div>
    </td>
  );
};
