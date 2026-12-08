import type { HandoffDailyRecordContract } from '@/domain/handoff/recordContracts';
import type {
  DailyRecordBedLayoutState,
  DailyRecordDateRef,
} from '@/types/domain/dailyRecordSlices';
import type { ClinicalEvent } from '@/types/domain/patient';
import type { PatientData } from '@/types/domain/patient';
import type { ShiftType } from '@/types/domain/dailyRecord';
import { resolveNursingHandoffNovedadesText } from '@/shared/handoff/handoffNovedades';
import { isAdmittedDuringShift } from '@/utils/clinicalDayUtils';
import type { AuditAction } from '@/types/auditActionTypes';
import type { AuditLogEntry } from '@/types/auditLogTypes';

export const resolveHandoffTitle = (selectedShift: ShiftType): string =>
  `Entrega Turno Enfermería - ${selectedShift === 'day' ? 'Día' : 'Noche'} `;

export const resolveHandoffTableHeaderClass = (selectedShift: ShiftType): string =>
  selectedShift === 'day'
    ? 'bg-medical-50 bg-gradient-to-b from-sky-50 to-sky-100/60 text-sky-900 text-[10px] uppercase tracking-[0.06em] font-semibold border-b border-sky-200/60'
    : 'bg-slate-100 bg-gradient-to-b from-slate-50 to-slate-100/80 text-slate-500 text-[10px] uppercase tracking-[0.06em] font-semibold border-b border-slate-200/60';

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

interface BedDescriptor {
  id: string;
  isExtra?: boolean;
}

/** Fixed beds always; an extra bed only while the day has it active. */
export const getVisibleHandoffBeds = <TBed extends BedDescriptor>(
  record: Pick<DailyRecordBedLayoutState, 'activeExtraBeds'> | null,
  beds: TBed[]
): TBed[] => {
  if (!record) return [];

  const activeExtras = record.activeExtraBeds || [];
  return beds.filter(bed => !bed.isExtra || activeExtras.includes(bed.id));
};

/** A blocked bed always shows; an occupied bed shows when its patient was there during the shift. */
export const shouldShowHandoffPatient = (
  record: (DailyRecordDateRef & Pick<DailyRecordBedLayoutState, 'beds'>) | null,
  bedId: string,
  selectedShift: ShiftType
): boolean => {
  if (!record) return false;

  const patient = record.beds[bedId];
  if (!patient) return false;
  if (patient.isBlocked) return true;
  if (!patient.patientName) return false;

  return isAdmittedDuringShift(
    record.date,
    patient.admissionDate,
    patient.admissionTime,
    selectedShift
  );
};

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
    fields:
      selectedShift === 'day'
        ? shouldSeedNight
          ? { handoffNoteDayShift: value, handoffNoteNightShift: value }
          : { handoffNoteDayShift: value }
        : { handoffNoteNightShift: value },
    oldNote: patient?.[noteKey] || '',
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

export const buildAddedClinicalEvent = (
  event: Omit<ClinicalEvent, 'id' | 'createdAt'>,
  createId: () => string,
  nowIso: () => string
): ClinicalEvent => ({
  ...event,
  id: createId(),
  createdAt: nowIso(),
});

export const appendClinicalEvent = (
  patient: Pick<PatientData, 'clinicalEvents'>,
  event: ClinicalEvent
): ClinicalEvent[] => [...(patient.clinicalEvents || []), event];

export const updateClinicalEventList = (
  patient: Pick<PatientData, 'clinicalEvents'>,
  eventId: string,
  data: Partial<ClinicalEvent>
): ClinicalEvent[] =>
  (patient.clinicalEvents || []).map(event =>
    event.id === eventId ? { ...event, ...data } : event
  );

export const removeClinicalEventFromList = (
  patient: Pick<PatientData, 'clinicalEvents'>,
  eventId: string
): { nextEvents: ClinicalEvent[]; deletedEvent: ClinicalEvent | null } => {
  const deletedEvent = (patient.clinicalEvents || []).find(event => event.id === eventId) || null;

  return {
    nextEvents: (patient.clinicalEvents || []).filter(event => event.id !== eventId),
    deletedEvent,
  };
};

export interface ClinicalEventAuditPayload {
  action: AuditAction;
  entityType: AuditLogEntry['entityType'];
  entityId: string;
  details: Record<string, unknown>;
  patientRut?: string;
  recordDate?: string;
  authors?: string;
  waitMs: number;
}

export interface ClinicalEventSuccessFeedback {
  title: string;
  description: string;
}

export const buildClinicalEventAuditPayload = (
  action: 'CLINICAL_EVENT_ADDED' | 'CLINICAL_EVENT_DELETED',
  bedId: string,
  eventName: string,
  recordDate?: string
): ClinicalEventAuditPayload => ({
  action,
  entityType: 'patient',
  entityId: bedId,
  details: { event: eventName },
  patientRut: bedId,
  recordDate,
  authors: undefined,
  waitMs: 10000,
});

export const buildClinicalEventSuccessFeedback = (
  eventName: string
): ClinicalEventSuccessFeedback => ({
  title: 'Evento agregado',
  description: `Se ha registrado el evento: ${eventName}`,
});
