import React, { useCallback, type ReactNode } from 'react';
import { ClipboardCheck, ClipboardList, Moon, Pill, Sun } from 'lucide-react';
import clsx from 'clsx';
import type { HandoffDailyRecordContract } from '@/domain/handoff/recordContracts';
import { DebouncedInput } from '@/components/ui/DebouncedInput';
import { HandoffStaffSelector } from './HandoffStaffSelector';
import { HandoffStaffDisplay } from './HandoffStaffDisplay';
import { buildHandoffChecklistSectionViewModel } from '@/features/handoff/controllers/handoffViewController';

interface HandoffChecklistItemProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: ReactNode;
  disabled: boolean;
}

const ChecklistItem = ({ checked, onChange, label, disabled }: HandoffChecklistItemProps) => (
  <label className="handoff-checklist-item inline-flex min-h-6 min-w-0 items-center gap-1.5 print:min-h-0 print:gap-1">
    <span className="relative flex shrink-0 items-center">
      <input
        type="checkbox"
        className="h-3.5 w-3.5 appearance-none rounded-[4px] border border-teal-600/85 bg-white checked:bg-teal-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 disabled:cursor-default print:h-3 print:w-3 print:!bg-white print:border-slate-800"
        checked={checked}
        onChange={event => onChange(event.target.checked)}
        disabled={disabled}
      />
      <svg
        className={`pointer-events-none absolute inset-0 h-3.5 w-3.5 text-white print:text-slate-800 print:h-3 print:w-3 ${checked ? 'opacity-100' : 'opacity-0'}`}
        viewBox="0 0 20 20"
        fill="currentColor"
        aria-hidden="true"
      >
        <path d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" />
      </svg>
    </span>
    <span className="text-xs font-medium leading-4 text-slate-700 whitespace-nowrap print:text-[8px] print:text-black">
      {label}
    </span>
  </label>
);

interface HandoffShiftSwitcherProps {
  selectedShift: 'day' | 'night';
  setSelectedShift: (shift: 'day' | 'night') => void;
}

export const HandoffShiftSwitcher: React.FC<HandoffShiftSwitcherProps> = ({
  selectedShift,
  setSelectedShift,
}) => (
  <div className="handoff-shifts inline-flex min-w-0 shrink-0 bg-slate-100 p-0.5 rounded-lg border border-slate-200">
    <button
      type="button"
      onClick={() => setSelectedShift('day')}
      data-testid="handoff-shift-day-button"
      className={clsx(
        'flex h-7 min-w-0 flex-1 items-center justify-center gap-1.5 px-2.5 rounded-md text-xs font-semibold transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:ring-offset-1',
        selectedShift === 'day'
          ? 'bg-white text-teal-700 border border-slate-200/80'
          : 'text-slate-500 hover:text-slate-700 border border-transparent'
      )}
      aria-pressed={selectedShift === 'day'}
    >
      <Sun size={13} className="shrink-0" aria-hidden="true" />
      Turno Largo
    </button>
    <button
      type="button"
      onClick={() => setSelectedShift('night')}
      data-testid="handoff-shift-night-button"
      className={clsx(
        'flex h-7 min-w-0 flex-1 items-center justify-center gap-1.5 px-2.5 rounded-md text-xs font-semibold transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:ring-offset-1',
        selectedShift === 'night'
          ? 'bg-white text-slate-800 border border-slate-200/80'
          : 'text-slate-500 hover:text-slate-700 border border-transparent'
      )}
      aria-pressed={selectedShift === 'night'}
    >
      <Moon size={13} className="shrink-0" aria-hidden="true" />
      Turno Noche
    </button>
  </div>
);

interface HandoffSharedChecklistProps {
  data: HandoffDailyRecordContract['handoffSharedChecklist'];
  onUpdate: (field: 'crashCartReviewDate' | 'crashCartCode', value: string) => void;
  readOnly: boolean;
  inline?: boolean;
}

const HandoffSharedChecklist: React.FC<HandoffSharedChecklistProps> = ({
  data,
  onUpdate,
  readOnly,
  inline = false,
}) => {
  const [codeError, setCodeError] = React.useState<string | null>(null);
  const inputClass =
    'handoff-review-input h-7 rounded-md border border-slate-200 bg-white px-2 text-xs text-slate-700 disabled:bg-slate-50 disabled:text-slate-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500';

  const validateCrashCartCode = (rawValue: string): string | null =>
    rawValue && !/^[0-9]{8}$/.test(rawValue) ? 'Debe tener 8 dígitos.' : null;

  return (
    <div
      className={`handoff-review flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-slate-600 ${
        inline ? '' : 'pb-1.5 border-b border-slate-100/80'
      }`}
    >
      <label className="handoff-review-field flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-slate-500">
        Última fecha revisión carro de paro
        <input
          type="date"
          value={data?.crashCartReviewDate || ''}
          onChange={event => onUpdate('crashCartReviewDate', event.target.value)}
          disabled={readOnly}
          className={`${inputClass} w-[7.75rem]`}
        />
      </label>
      <label className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
        Código
        <DebouncedInput
          type="text"
          inputMode="numeric"
          autoComplete="off"
          maxLength={8}
          pattern="[0-9]{8}"
          value={data?.crashCartCode || ''}
          flushOnUnmount={false}
          aria-invalid={Boolean(codeError) || undefined}
          onChange={value => {
            const nextError = validateCrashCartCode(value);
            setCodeError(nextError);
            if (!nextError) onUpdate('crashCartCode', value);
          }}
          onInput={event => {
            const input = event.currentTarget;
            const nextError = validateCrashCartCode(input.value);
            setCodeError(nextError);
            input.setCustomValidity(nextError ? 'Ingrese un código de 8 dígitos.' : '');
          }}
          onBlur={event => {
            const input = event.currentTarget;
            setCodeError(validateCrashCartCode(input.value));
            input.reportValidity();
          }}
          placeholder="8 dígitos"
          disabled={readOnly}
          className={clsx(
            inputClass,
            'w-24',
            codeError && 'border-red-400 focus:border-red-500 focus:ring-red-200'
          )}
        />
      </label>
      {codeError && (
        <span role="alert" className="text-[11px] font-medium text-red-700">
          {codeError}
        </span>
      )}
    </div>
  );
};

interface HandoffChecklistDayProps {
  data?: {
    escalaBraden?: boolean;
    escalaRiesgoCaidas?: boolean;
    escalaRiesgoLPP?: boolean;
  };
  onUpdate: (field: string, value: boolean) => void;
  readOnly?: boolean;
}

export const HandoffChecklistDay: React.FC<HandoffChecklistDayProps> = ({
  data = {},
  onUpdate,
  readOnly = false,
}) => (
  <div className="handoff-checklist">
    <div className="flex items-center gap-1 text-slate-400 shrink-0 print:w-auto print:text-sky-700">
      <ClipboardCheck size={13} className="print:w-3 print:h-3" aria-hidden="true" />
      <span className="text-[11px] font-medium print:font-bold print:tracking-normal print:text-black print:text-[9px]">
        Checklist
      </span>
    </div>
    <div className="handoff-checklist-items">
      <ChecklistItem
        checked={!!data.escalaBraden}
        onChange={checked => onUpdate('escalaBraden', checked)}
        label="Escala Braden"
        disabled={readOnly}
      />
      <ChecklistItem
        checked={!!data.escalaRiesgoCaidas}
        onChange={checked => onUpdate('escalaRiesgoCaidas', checked)}
        label="Escala Riesgo Caídas"
        disabled={readOnly}
      />
      <ChecklistItem
        checked={!!data.escalaRiesgoLPP}
        onChange={checked => onUpdate('escalaRiesgoLPP', checked)}
        label="Evaluación LPP"
        disabled={readOnly}
      />
    </div>
  </div>
);

interface HandoffChecklistNightProps {
  data?: {
    estadistica?: boolean;
    categorizacionCudyr?: boolean;
    encuestaUTI?: boolean;
    encuestaMedias?: boolean;
    conteoMedicamento?: boolean;
    conteoMedicamentoProximaFecha?: string;
    conteoNoControlados?: boolean;
    conteoNoControladosProximaFecha?: string;
  };
  onUpdate: (field: string, value: boolean | string) => void;
  readOnly?: boolean;
}

export const HandoffChecklistNight: React.FC<HandoffChecklistNightProps> = ({
  data = {},
  onUpdate,
  readOnly = false,
}) => (
  <div className="handoff-checklist">
    <div className="flex items-center gap-1 text-slate-400 shrink-0 print:w-auto print:text-slate-700">
      <ClipboardList size={13} className="print:w-3 print:h-3" aria-hidden="true" />
      <span className="text-[11px] font-medium print:font-bold print:tracking-normal print:text-black print:text-[9px]">
        Checklist
      </span>
    </div>
    <div className="handoff-checklist-items">
      <ChecklistItem
        checked={!!data.estadistica}
        onChange={checked => onUpdate('estadistica', checked)}
        label="Estadística"
        disabled={readOnly}
      />
      <ChecklistItem
        checked={!!data.categorizacionCudyr}
        onChange={checked => onUpdate('categorizacionCudyr', checked)}
        label="CUDYR"
        disabled={readOnly}
      />
      <ChecklistItem
        checked={!!data.encuestaUTI}
        onChange={checked => onUpdate('encuestaUTI', checked)}
        label="Encuesta camas UTI"
        disabled={readOnly}
      />
      <ChecklistItem
        checked={!!data.encuestaMedias}
        onChange={checked => onUpdate('encuestaMedias', checked)}
        label="Encuesta camas Medias"
        disabled={readOnly}
      />
      <ChecklistItem
        checked={!!data.conteoMedicamento}
        onChange={checked => onUpdate('conteoMedicamento', checked)}
        label={
          <>
            Conteo{' '}
            <Pill
              size={12}
              className="inline align-[-2px] text-slate-500 print:hidden"
              aria-hidden="true"
            />
            <span className="hidden print:inline">💊 </span>controlados
          </>
        }
        disabled={readOnly}
      />

      {/* Conteo Fármacos NO Controlados + Fecha */}
      <div className="inline-flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 print:flex-nowrap print:gap-1">
        <ChecklistItem
          checked={!!data.conteoNoControlados}
          onChange={checked => onUpdate('conteoNoControlados', checked)}
          label={
            <>
              Conteo{' '}
              <Pill
                size={12}
                className="inline align-[-2px] text-slate-500 print:hidden"
                aria-hidden="true"
              />
              <span className="hidden print:inline">💊 </span>no-controlados
            </>
          }
          disabled={readOnly}
        />
        <label className="inline-flex min-w-0 items-center gap-1.5 print:gap-0.5">
          <span className="text-[11px] font-medium text-slate-500 print:tracking-normal print:text-[7px] print:text-black">
            Próx:
          </span>
          <input
            type="date"
            aria-label="Próximo conteo de medicamentos no controlados"
            value={data.conteoNoControladosProximaFecha || ''}
            onChange={e => onUpdate('conteoNoControladosProximaFecha', e.target.value)}
            className="h-7 min-w-0 w-[7.75rem] rounded-md border border-slate-200 bg-white px-2 text-xs text-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500 disabled:bg-slate-50 disabled:text-slate-500 print:hidden"
            disabled={readOnly}
          />
          <span className="hidden print:inline print:text-[8px] print:text-black">
            {data.conteoNoControladosProximaFecha || '-'}
          </span>
        </label>
      </div>
    </div>
  </div>
);

interface HandoffChecklistSectionProps {
  selectedShift: 'day' | 'night';
  setSelectedShift?: (shift: 'day' | 'night') => void;
  record: HandoffDailyRecordContract;
  deliversList: string[];
  receivesList: string[];
  nursesList: string[];
  readOnly: boolean;
  onUpdateReceives: (shift: 'day' | 'night', list: string[]) => void;
  onUpdateChecklist: (
    shift: 'day' | 'night' | 'shared',
    field: string,
    value: boolean | string
  ) => void;
}

const areChecklistSectionPropsEqual = (
  prev: HandoffChecklistSectionProps,
  next: HandoffChecklistSectionProps
): boolean =>
  prev.selectedShift === next.selectedShift &&
  prev.setSelectedShift === next.setSelectedShift &&
  prev.deliversList === next.deliversList &&
  prev.receivesList === next.receivesList &&
  prev.nursesList === next.nursesList &&
  prev.readOnly === next.readOnly &&
  prev.onUpdateReceives === next.onUpdateReceives &&
  prev.onUpdateChecklist === next.onUpdateChecklist &&
  prev.record.date === next.record.date &&
  prev.record.handoffSharedChecklist === next.record.handoffSharedChecklist &&
  prev.record.handoffDayChecklist === next.record.handoffDayChecklist &&
  prev.record.handoffNightChecklist === next.record.handoffNightChecklist;

export const HandoffChecklistSection: React.FC<HandoffChecklistSectionProps> = React.memo(
  function HandoffChecklistSection({
    selectedShift,
    setSelectedShift,
    record,
    deliversList,
    receivesList,
    nursesList,
    readOnly,
    onUpdateReceives,
    onUpdateChecklist,
  }) {
    const checklistSectionViewModel = buildHandoffChecklistSectionViewModel({
      selectedShift,
      readOnly,
      hasShiftSwitcher: Boolean(setSelectedShift),
    });
    const { showShiftSwitcher, isReceivesEditable, activeChecklistShift } =
      checklistSectionViewModel;

    const handleUpdateReceives = useCallback(
      (list: string[]) => onUpdateReceives(selectedShift, list),
      [onUpdateReceives, selectedShift]
    );
    const handleUpdateSharedChecklist = useCallback(
      (field: string, value: boolean | string) => onUpdateChecklist('shared', field, value),
      [onUpdateChecklist]
    );
    const handleUpdateDayChecklist = useCallback(
      (field: string, val: boolean | string) => onUpdateChecklist('day', field, val),
      [onUpdateChecklist]
    );
    const handleUpdateNightChecklist = useCallback(
      (field: string, val: boolean | string) => onUpdateChecklist('night', field, val),
      [onUpdateChecklist]
    );

    const isDayChecklist = activeChecklistShift === 'day';

    return (
      <div className="handoff-header min-w-0 bg-white rounded-lg border border-slate-200 px-3 py-2 print:hidden">
        {/* Band 1: Shift switcher + staff on one compact row on desktop */}
        <div className="handoff-top-bar flex min-w-0 flex-col gap-2 pb-2 border-b border-slate-100 lg:flex-row lg:items-center lg:gap-3">
          {showShiftSwitcher && setSelectedShift && (
            <HandoffShiftSwitcher
              selectedShift={selectedShift}
              setSelectedShift={setSelectedShift}
            />
          )}

          <div className="handoff-staff grid min-w-0 flex-1 grid-cols-1 items-center gap-x-4 gap-y-1.5 sm:grid-cols-2">
            <HandoffStaffDisplay label="Entrega" type="delivers" nurses={deliversList} compact />

            {isReceivesEditable ? (
              <HandoffStaffSelector
                label="Recibe"
                type="receives"
                bgClass=""
                selectedNurses={receivesList}
                availableNurses={nursesList}
                onUpdate={handleUpdateReceives}
                readOnly={false}
                compact
              />
            ) : (
              <HandoffStaffDisplay label="Recibe" type="receives" nurses={receivesList} compact />
            )}
          </div>
        </div>

        {/* Band 2: Shared crash cart review + shift checklist */}
        <div
          className={
            isDayChecklist
              ? 'handoff-checklist-bar handoff-checklist-bar--day flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5 pt-2'
              : 'handoff-checklist-bar handoff-checklist-bar--night flex min-w-0 flex-col gap-1.5 pt-2'
          }
        >
          <HandoffSharedChecklist
            key={record.date}
            data={record.handoffSharedChecklist}
            onUpdate={handleUpdateSharedChecklist}
            readOnly={readOnly}
            inline={isDayChecklist}
          />
          {isDayChecklist && (
            <span
              className="hidden h-4 w-px shrink-0 bg-slate-200/80 lg:block"
              aria-hidden="true"
            />
          )}
          {isDayChecklist ? (
            <HandoffChecklistDay
              data={record.handoffDayChecklist}
              onUpdate={handleUpdateDayChecklist}
              readOnly={readOnly}
            />
          ) : (
            <HandoffChecklistNight
              data={record.handoffNightChecklist}
              onUpdate={handleUpdateNightChecklist}
              readOnly={readOnly}
            />
          )}
        </div>
      </div>
    );
  },
  areChecklistSectionPropsEqual
);
