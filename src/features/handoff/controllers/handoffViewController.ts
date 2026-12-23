import type { HandoffDailyRecordContract } from '@/domain/handoff/recordContracts';
import type { PatientData } from '@/types/domain/patient';
import type { ShiftType } from '@/types/domain/dailyRecord';
import { resolveNursingHandoffNovedadesText } from '@/shared/handoff/handoffNovedades';
import type { AuditAction } from '@/types/auditActionTypes';

export const resolveHandoffTitle = (selectedShift: ShiftType): string =>
  `Entrega Turno Enfermería - ${selectedShift === 'day' ? 'Día' : 'Noche'} `;

/**
 * Paper only: on screen `.handoff-patients th` (nursingHandoff.css) paints the shared table head.
 * Print size and weight come from the header cells themselves.
 */
export const resolveHandoffTableHeaderClass = (selectedShift: ShiftType): string =>
  selectedShift === 'day'
    ? 'print:bg-slate-50 print:text-slate-600 print:border-b print:border-slate-200'
    : 'print:bg-slate-100 print:text-slate-600 print:border-b print:border-slate-200';

interface ResolveHandoffNovedadesValueParams {
  selectedShift: ShiftType;
  record: Pick<
    HandoffDailyRecordContract,
    'handoffNovedadesDayShift' | 'handoffNovedadesNightShift'
  >;
}

export const resolveHandoffNovedadesValue = ({
  selectedShift,
  record,
}: ResolveHandoffNovedadesValueParams): string =>
  resolveNursingHandoffNovedadesText({
    selectedShift,
    handoffNovedadesDayShift: record.handoffNovedadesDayShift,
    handoffNovedadesNightShift: record.handoffNovedadesNightShift,
  });

export const shouldShowNightCudyrActions = (selectedShift: ShiftType): boolean =>
  selectedShift === 'night';

export const resolveHandoffAuditDescriptor = (
  selectedShift: ShiftType
): {
  action: AuditAction;
  details: {
    view: 'nursing_handoff';
    shift: ShiftType;
  };
} => ({
  action: 'VIEW_NURSING_HANDOFF',
  details: {
    view: 'nursing_handoff',
    shift: selectedShift,
  },
});

interface HandoffChecklistSectionViewModel {
  showShiftSwitcher: boolean;
  isReceivesEditable: boolean;
  activeChecklistShift: ShiftType;
}

export const buildHandoffChecklistSectionViewModel = ({
  selectedShift,
  readOnly,
  hasShiftSwitcher,
}: {
  selectedShift: ShiftType;
  readOnly: boolean;
  hasShiftSwitcher: boolean;
}): HandoffChecklistSectionViewModel => ({
  showShiftSwitcher: hasShiftSwitcher,
  isReceivesEditable: !readOnly && selectedShift === 'night',
  activeChecklistShift: selectedShift,
});

interface HandoffNovedadesBindings {
  value: string;
  readOnly: boolean;
  onChange: (value: string) => void;
}

export const buildHandoffNovedadesBindings = ({
  selectedShift,
  record,
  readOnly,
  onUpdateHandoffNovedades,
}: {
  selectedShift: ShiftType;
  record: Pick<
    HandoffDailyRecordContract,
    'handoffNovedadesDayShift' | 'handoffNovedadesNightShift'
  >;
  readOnly: boolean;
  onUpdateHandoffNovedades: (shift: ShiftType, value: string) => void;
}): HandoffNovedadesBindings => ({
  value: resolveHandoffNovedadesValue({ selectedShift, record }),
  readOnly,
  onChange: value => onUpdateHandoffNovedades(selectedShift, value),
});

type NursingNoteField = 'handoffNoteDayShift' | 'handoffNoteNightShift';

export const resolveNursingNoteField = (selectedShift: ShiftType): NursingNoteField =>
  selectedShift === 'day' ? 'handoffNoteDayShift' : 'handoffNoteNightShift';

/**
 * The fields one nursing note edit writes. A day note seeds the night shift only while the night
 * note is still empty or identical to the day note; once night has its own text, day edits never
 * overwrite it. `oldNote` is the edited shift's note before the change.
 */
export const buildNursingNoteChange = ({
  selectedShift,
  patient,
  value,
}: {
  selectedShift: ShiftType;
  patient: Pick<PatientData, NursingNoteField> | undefined;
  value: string;
}): { noteKey: NursingNoteField; fields: Partial<PatientData>; oldNote: string } => {
  const noteKey = resolveNursingNoteField(selectedShift);
  const prevDay = patient?.handoffNoteDayShift || '';
  const prevNight = patient?.handoffNoteNightShift || '';
  const shouldSeedNight = selectedShift === 'day' && (!prevNight.trim() || prevNight === prevDay);
  return {
    noteKey,
    fields: shouldSeedNight
      ? { handoffNoteDayShift: value, handoffNoteNightShift: value }
      : { [noteKey]: value },
    oldNote: selectedShift === 'day' ? prevDay : prevNight,
  };
};

export const resolveHandoffRowReadOnly = ({
  readOnly,
  noteField,
  canEditField,
}: {
  readOnly: boolean;
  noteField: keyof PatientData;
  canEditField: (field: string) => boolean;
}): boolean => readOnly || !canEditField(noteField as string);
