import React, { useCallback, useState, type ReactNode } from 'react';
import { ChevronDown, ClipboardCheck, ClipboardList, Moon, Pill, Sun } from 'lucide-react';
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
        className="h-3.5 w-3.5 appearance-none rounded-[4px] border border-slate-400 bg-white checked:border-teal-700 checked:bg-teal-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 disabled:cursor-default print:h-3 print:w-3 print:!bg-white print:border-slate-800"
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
    <span className="text-[11.5px] font-medium leading-4 text-slate-700 whitespace-nowrap print:text-[8px] print:text-black">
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
  <div className="handoff-shifts inline-flex min-w-0 rounded-lg bg-slate-100 p-0.5">
    {(['day', 'night'] as const).map(shift => {
      const Icon = shift === 'day' ? Sun : Moon;
      return (
        <button
          key={shift}
          type="button"
          onClick={() => setSelectedShift(shift)}
          data-testid={`handoff-shift-${shift}-button`}
          aria-pressed={selectedShift === shift}
          className="inline-flex flex-auto items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-transparent px-2.5 h-6 text-[11.5px] font-semibold text-slate-500 transition-colors hover:text-slate-700 aria-pressed:border-slate-200 aria-pressed:bg-white aria-pressed:text-teal-800 focus-visible:outline-teal-700"
        >
          <Icon size={13} aria-hidden="true" />
          {shift === 'day' ? 'Turno Largo' : 'Turno Noche'}
        </button>
      );
    })}
  </div>
);

interface HandoffSharedChecklistProps {
  data: HandoffDailyRecordContract['handoffSharedChecklist'];
  onUpdate: (field: 'crashCartReviewDate' | 'crashCartCode', value: string) => void;
  readOnly: boolean;
}

const HandoffSharedChecklist: React.FC<HandoffSharedChecklistProps> = ({
  data,
  onUpdate,
  readOnly,
}) => {
  const [codeError, setCodeError] = React.useState<string | null>(null);
  const validateCrashCartCode = (rawValue: string): string | null =>
    rawValue && !/^[0-9]{8}$/.test(rawValue) ? 'Debe tener 8 dígitos.' : null;

  return (
    <div className="handoff-review flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] font-medium text-slate-600">
      <label className="handoff-review-field flex flex-wrap items-center gap-1.5">
        Última revisión del carro de paro
        <input
          type="date"
          value={data?.crashCartReviewDate || ''}
          onChange={event => onUpdate('crashCartReviewDate', event.target.value)}
          disabled={readOnly}
          className="handoff-review-input w-28"
        />
      </label>
      <label className="flex items-center gap-1.5">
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
          className="handoff-review-input w-[84px]"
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
    <div className="flex items-center gap-1 text-slate-600 shrink-0 print:w-auto print:text-sky-700">
      <ClipboardCheck size={13} className="text-teal-700 print:w-3 print:h-3" aria-hidden="true" />
      <span className="text-[11px] font-semibold print:font-bold print:tracking-normal print:text-black print:text-[9px]">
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
        label="Escala de riesgo de caídas"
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
    <div className="flex items-center gap-1 text-slate-600 shrink-0 print:w-auto print:text-slate-700">
      <ClipboardList size={13} className="text-teal-700 print:w-3 print:h-3" aria-hidden="true" />
      <span className="text-[11px] font-semibold print:font-bold print:tracking-normal print:text-black print:text-[9px]">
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
        label="Encuesta camas medias"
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
              <span className="hidden print:inline">💊 </span>no controlados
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
            className="handoff-review-input min-w-0 w-28 print:hidden"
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
    const [isChecklistCollapsed, setIsChecklistCollapsed] = useState(false);

    const dayChecklist = record.handoffDayChecklist;
    const nightChecklist = record.handoffNightChecklist;
    const completedChecklistCount = isDayChecklist
      ? [
          dayChecklist?.escalaBraden,
          dayChecklist?.escalaRiesgoCaidas,
          dayChecklist?.escalaRiesgoLPP,
        ].filter(Boolean).length
      : [
          nightChecklist?.estadistica,
          nightChecklist?.categorizacionCudyr,
          nightChecklist?.encuestaUTI,
          nightChecklist?.encuestaMedias,
          nightChecklist?.conteoMedicamento,
          nightChecklist?.conteoNoControlados,
        ].filter(Boolean).length;
    const totalChecklistCount = isDayChecklist ? 3 : 6;
    const isChecklistComplete = completedChecklistCount === totalChecklistCount;

    return (
      <div className="handoff-header mx-auto w-full max-w-[1120px] bg-white rounded-lg border border-slate-200 px-3 py-1.5 print:hidden">
        {/* Band 1: Shift switcher + staff on one compact row on desktop */}
        <div
          className={`handoff-top-bar flex min-w-0 flex-col gap-1.5 md:flex-row md:items-center md:gap-3 ${
            isChecklistCollapsed ? '' : 'pb-1.5 border-b border-slate-100'
          }`}
        >
          {showShiftSwitcher && setSelectedShift && (
            <HandoffShiftSwitcher
              selectedShift={selectedShift}
              setSelectedShift={setSelectedShift}
            />
          )}

          <div className="handoff-staff grid min-w-0 flex-1 grid-cols-1 items-center gap-x-4 gap-y-1 sm:grid-cols-2">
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

          <button
            type="button"
            aria-expanded={!isChecklistCollapsed}
            aria-controls="handoff-checklist-panel"
            data-testid="handoff-checklist-toggle"
            onClick={() => setIsChecklistCollapsed(collapsed => !collapsed)}
            title={
              isChecklistCollapsed ? 'Mostrar checklist del turno' : 'Ocultar checklist del turno'
            }
            className={`inline-flex h-6 shrink-0 items-center gap-1 self-start rounded-full border px-2 text-[11px] font-medium tabular-nums transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 md:self-center ${
              isChecklistComplete
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 hover:text-slate-800'
            }`}
          >
            <span>
              Checklist {completedChecklistCount}/{totalChecklistCount}
            </span>
            <ChevronDown
              size={12}
              aria-hidden="true"
              className={`transition-transform ${isChecklistCollapsed ? '' : 'rotate-180'}`}
            />
          </button>
        </div>

        {/* Band 2: Shared crash cart review + shift checklist */}
        <div
          id="handoff-checklist-panel"
          className={`handoff-checklist-bar handoff-checklist-bar--${activeChecklistShift} flex-col gap-x-4 gap-y-1.5 pt-1.5 lg:flex-row lg:items-center ${
            isChecklistCollapsed ? 'hidden print:flex' : 'flex'
          }`}
        >
          <HandoffSharedChecklist
            key={record.date}
            data={record.handoffSharedChecklist}
            onUpdate={handleUpdateSharedChecklist}
            readOnly={readOnly}
          />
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
