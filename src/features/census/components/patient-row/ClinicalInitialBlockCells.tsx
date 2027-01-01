import type { PatientData, GinecobstetriciaType } from '@/types/domain/patient';

import { buildPatientRowSaveScopeKey } from '@/features/census/controllers/patientRowInputController';
import React, { useCallback } from 'react';
import { createPortal } from 'react-dom';
import clsx from 'clsx';
import { DiagnosisCodeBadge } from './DiagnosisCodeBadge';
import { Settings2, X } from 'lucide-react';

import type { PatientInputChangeHandlers } from '@/features/census/components/patient-row/inputCellTypes';
import { useObstetricPopover } from './useObstetricPopover';
import {
  buildGinecobstetriciaTypePatch,
  isGinecobstetriciaSpecialty,
  isObstetricGinecobstetricia,
  resolveGinecobstetriciaBadgeClassName,
  resolveGinecobstetriciaBadgeTitle,
} from '@/shared/census/ginecobstetriciaClassification';
import { ClinicalInitialBlockEditor } from './ClinicalInitialBlockEditor';
import { usePatientRowSaveState } from './usePatientRowSaveState';
import { DeliveryRoutePopover } from './DeliveryRoutePopover';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';

interface ClinicalInitialBlockCellsProps {
  data: PatientData;
  currentDateString?: string;
  readOnly?: boolean;
  onMultipleUpdate?: PatientInputChangeHandlers['multiple'];
  onDeliveryRouteChange?: PatientInputChangeHandlers['deliveryRoute'];
}

interface GinecobstetriciaSubtypeControlProps {
  data: PatientData;
  scopeKey: string;
  disabled: boolean;
  onMultipleUpdate?: PatientInputChangeHandlers['multiple'];
}

const GINECOB_SUBTYPE_POPOVER_WIDTH = 240;

const GinecobstetriciaSubtypeControl: React.FC<GinecobstetriciaSubtypeControlProps> = ({
  data,
  scopeKey,
  disabled,
  onMultipleUpdate,
}) => {
  const saveState = usePatientRowSaveState(scopeKey);
  const { isOpen, buttonRef, popoverRef, position, closePopover, togglePopover } =
    useObstetricPopover({
      disabled,
      panelWidth: GINECOB_SUBTYPE_POPOVER_WIDTH,
      offsetY: 8,
    });

  const handleSubtypeSelect = useCallback(
    async (ginecobstetriciaType: GinecobstetriciaType) => {
      if (disabled) return;
      if (
        await saveState.save(() =>
          onMultipleUpdate?.(buildGinecobstetriciaTypePatch(ginecobstetriciaType))
        )
      )
        closePopover();
    },
    [closePopover, disabled, saveState, onMultipleUpdate]
  );

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={togglePopover}
        disabled={disabled || saveState.isSaving}
        className={clsx(
          'absolute right-2 top-1/2 z-10 -translate-y-1/2 rounded-md border p-1 transition-colors',
          disabled && 'cursor-not-allowed opacity-50',
          resolveGinecobstetriciaBadgeClassName()
        )}
        title={resolveGinecobstetriciaBadgeTitle()}
        aria-label={resolveGinecobstetriciaBadgeTitle()}
      >
        <Settings2 size={11} />
      </button>

      {saveState.isSaving && (
        <span role="status" className="text-[10px] text-slate-500">
          Guardando tipo de atención…
        </span>
      )}
      {saveState.failed && (
        <span role="alert" className="text-[10px] text-red-700">
          No se pudo confirmar el tipo de atención.
        </span>
      )}
      {isOpen &&
        createPortal(
          <div
            ref={popoverRef}
            className="fixed"
            style={{ top: position.top, left: position.left, zIndex: LAYER_Z_INDEX.pagePopover }}
            onClick={event => event.stopPropagation()}
          >
            <div className="w-60 rounded-xl border border-slate-200 bg-white shadow-2xl animate-in fade-in slide-in-from-top-1 duration-150">
              <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/60 px-3 py-2 rounded-t-xl">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  Tipo de atención
                </p>
                <button
                  type="button"
                  onClick={closePopover}
                  className="rounded p-0.5 text-slate-400 transition-colors hover:text-slate-600"
                  title="Cerrar"
                >
                  <X size={12} />
                </button>
              </div>

              <div className="space-y-3 p-3">
                <div className="grid grid-cols-2 gap-2">
                  {(['Obstétrica', 'Ginecológica'] as const).map(option => (
                    <button
                      key={option}
                      type="button"
                      disabled={saveState.isSaving}
                      onClick={() => void handleSubtypeSelect(option)}
                      className={clsx(
                        'rounded-lg border px-2 py-2 text-[11px] font-bold transition-all',
                        data.ginecobstetriciaType === option
                          ? option === 'Obstétrica'
                            ? 'border-pink-200 bg-pink-50 text-pink-700 shadow-sm'
                            : 'border-sky-200 bg-sky-50 text-sky-700 shadow-sm'
                          : 'border-slate-100 bg-slate-50 text-slate-600 hover:border-slate-200'
                      )}
                    >
                      {option}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
};

const diagnosisLayout = {
  delivery: { badge: 'right-16', padding: 'pr-14', withCode: 'pr-32' },
  subtype: { badge: 'right-9', padding: 'pr-8', withCode: 'pr-28' },
  plain: { badge: 'right-1', padding: undefined, withCode: 'pr-16' },
};

export const ClinicalInitialBlockCells: React.FC<ClinicalInitialBlockCellsProps> = ({
  data,
  currentDateString,
  readOnly = false,
  onMultipleUpdate,
  onDeliveryRouteChange,
}) => {
  const scopeKey = buildPatientRowSaveScopeKey(currentDateString, data);
  const isGinecobstetricia = isGinecobstetriciaSpecialty(data.specialty);
  const canShowDeliveryRoute =
    isGinecobstetricia && isObstetricGinecobstetricia(data.ginecobstetriciaType);
  const position = canShowDeliveryRoute ? 'delivery' : isGinecobstetricia ? 'subtype' : 'plain';
  const { badge, padding, withCode } = diagnosisLayout[position];

  return (
    <td className="census-diagnosis-cell py-0.5 px-1 border-r border-slate-200 min-w-[160px]">
      <div key={scopeKey} className="relative">
        <ClinicalInitialBlockEditor
          currentDateString={currentDateString}
          data={data}
          diagnosisPaddingClassName={data.cie10Code ? withCode : padding}
          readOnly={readOnly}
          onMultipleUpdate={onMultipleUpdate}
        />
        <DiagnosisCodeBadge
          code={data.cie10Code}
          description={data.cie10Description || data.pathology}
          className={clsx('absolute top-1/2 z-10 -translate-y-1/2', badge)}
        />
        {isGinecobstetricia && (
          <GinecobstetriciaSubtypeControl
            scopeKey={scopeKey}
            data={data}
            disabled={readOnly}
            onMultipleUpdate={onMultipleUpdate}
          />
        )}
        {canShowDeliveryRoute && onDeliveryRouteChange && (
          <div className="absolute right-9 top-1/2 z-10 -translate-y-1/2">
            <DeliveryRoutePopover
              deliveryRoute={data.deliveryRoute}
              deliveryDate={data.deliveryDate}
              deliveryCesareanLabor={data.deliveryCesareanLabor}
              onSave={onDeliveryRouteChange}
              disabled={readOnly}
            />
          </div>
        )}
      </div>
    </td>
  );
};
