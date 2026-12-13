import React, { useState } from 'react';
import { AlertCircle, Clock3 } from 'lucide-react';
import clsx from 'clsx';
import type { ClinicalEvent, PatientData } from '@/types/domain/patient';
import { calculateOperationalHospitalizedDays } from '@/utils/clinicalDayUtils';
import { calculateDeviceDays } from '@/utils/clinicalStayDayUtils';
import { MedicalBadge } from '@/components/ui/base/MedicalBadge';
import { useDailyRecordStability } from '@/context/DailyRecordContext';
import { DebouncedTextarea } from '@/features/handoff/components/DebouncedTextarea';
import { HandoffPatientCell } from './HandoffPatientCell';
import { HandoffDiagnosisCell } from './HandoffDiagnosisCell';
import { resolveHandoffRowReadOnly } from '@/features/handoff/controllers/handoffViewController';
import { useChangedOnRender } from '@/hooks/useChangedOnRender';

interface HandoffBedCellProps {
  bedName: string;
  isSubRow: boolean;
  daysHospitalized: number | null;
}

export const HandoffBedCell: React.FC<HandoffBedCellProps> = ({
  bedName,
  isSubRow,
  daysHospitalized,
}) => (
  <td className="border-r border-slate-200/60 text-center align-middle print:w-auto print:text-[10px] print:p-1">
    <div className="font-semibold text-slate-800 text-sm print:text-[10px] flex flex-col items-center">
      <span>{!isSubRow && bedName}</span>
      {!isSubRow && daysHospitalized !== null && (
        <span className="hidden print:inline font-normal text-[9px] text-slate-500 leading-none mt-0.5">
          ({daysHospitalized}d)
        </span>
      )}
    </div>
    {!isSubRow && daysHospitalized !== null && (
      <div
        className="mt-0.5 flex items-center justify-center gap-0.5 text-[10px] font-medium tabular-nums text-slate-500 print:hidden"
        title="Días Hospitalizado"
      >
        <Clock3 size={10} aria-hidden="true" />
        {daysHospitalized}d
      </div>
    )}
  </td>
);

interface HandoffDevicesCellProps {
  patient: PatientData;
  reportDate: string;
}

export const HandoffDevicesCell: React.FC<HandoffDevicesCellProps> = ({ patient, reportDate }) => (
  <td className="handoff-devices border-r border-slate-200/60 text-xs align-middle print:w-auto print:text-[9px] print:p-1">
    <div className="flex flex-wrap justify-center gap-1 print:justify-start">
      {patient.devices.length > 0 ? (
        patient.devices.map(d => {
          let deviceDays: number | null = null;
          const details = patient.deviceDetails;
          if (details) {
            const deviceKey = d as keyof typeof details;
            const deviceInfo = details[deviceKey];
            if (deviceInfo?.installationDate) {
              deviceDays = calculateDeviceDays(deviceInfo.installationDate, reportDate);
            }
          }
          return (
            <MedicalBadge
              key={d}
              variant="blue"
              pill={false}
              className="max-w-full leading-3 [overflow-wrap:anywhere]"
            >
              {d}
              {deviceDays !== null && deviceDays > 0 && (
                <span className="ml-0.5 font-medium">({deviceDays}d)</span>
              )}
            </MedicalBadge>
          );
        })
      ) : (
        <span className="text-slate-400 print:text-[9px]">-</span>
      )}
    </div>
  </td>
);

interface HandoffObservationsCellProps {
  noteValue: string;
  onNoteChange: (val: string) => void;
  isFieldReadOnly: boolean;
}

const navigateObservations = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
  if (
    !event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.nativeEvent.isComposing
  )
    return;
  const direction = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
  if (!direction) return;
  const field = event.currentTarget;
  const table = field.closest('table');
  if (!table) return;
  const notes = Array.from(
    table.querySelectorAll<HTMLTextAreaElement>('textarea.handoff-note:enabled:not([readonly])')
  );
  const next = notes[notes.indexOf(field) + direction];
  if (!next) return;
  event.preventDefault();
  next.focus({ preventScroll: true });
  next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
};

export const HandoffObservationsCell: React.FC<HandoffObservationsCellProps> = ({
  noteValue,
  onNoteChange,
  isFieldReadOnly,
}) => (
  <td className="handoff-observations align-middle print:align-top print:text-[8px] print:p-0.5">
    {isFieldReadOnly ? (
      <div className="whitespace-pre-wrap break-words text-slate-800 px-2 py-1 print:p-0 print:text-[8px] print:leading-tight">
        {noteValue || <span className="text-slate-400 italic">Sin observaciones</span>}
      </div>
    ) : (
      <>
        <DebouncedTextarea
          aria-label="Observaciones del paciente"
          aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
          title="Alt + ↑ o ↓ para cambiar de observación"
          onKeyDown={navigateObservations}
          value={noteValue}
          onChangeValue={onNoteChange}
          className="handoff-note print:hidden"
          minRows={2}
          debounceMs={1500}
        />
        <div className="hidden print:block w-full whitespace-pre-wrap break-words text-slate-800 print:text-[8px] print:leading-tight">
          {noteValue}
        </div>
      </>
    )}
  </td>
);

interface HandoffRowClinicalEventActions {
  onAdd?: (event: Omit<ClinicalEvent, 'id' | 'createdAt'>) => void;
  onUpdate?: (eventId: string, data: Partial<ClinicalEvent>) => void;
  onDelete?: (eventId: string) => void;
}

interface HandoffRowProps {
  bedName: string;
  bedType?: string; // Kept for compatibility if needed elsewhere
  patient: PatientData;
  reportDate: string;
  isSubRow?: boolean;
  noteField: keyof PatientData; // Dynamic field
  onNoteChange: (val: string) => void;
  readOnly?: boolean;
  forcedExpand?: boolean;
  clinicalEventActions?: HandoffRowClinicalEventActions;
}

const DENY_ALL_FIELDS = () => false;

export const HandoffRow: React.FC<HandoffRowProps> = React.memo(function HandoffRow({
  bedName,
  patient,
  reportDate,
  isSubRow = false,
  noteField,
  onNoteChange,
  readOnly = false,
  forcedExpand = false,
  clinicalEventActions,
}) {
  const stabilityRules = useDailyRecordStability();
  const [showEvents, setShowEvents] = useState(false);

  // Sync with global expansion
  if (useChangedOnRender([forcedExpand])) setShowEvents(forcedExpand);

  const hasEvents = (patient.clinicalEvents?.length || 0) > 0;

  // If bed is blocked (and not a sub-row), show blocked status
  if (!isSubRow && patient.isBlocked) {
    return (
      <tr className="bg-slate-50 border-b border-slate-200 text-sm print:last:border-b-0 print:text-[10px]">
        <td className="p-2 font-semibold text-slate-700 text-center align-middle border-r border-slate-200 print:p-1">
          {bedName}
        </td>
        <td
          colSpan={4}
          className="p-2 text-slate-600 align-middle print:p-1 print:whitespace-nowrap"
        >
          <span className="inline-flex items-center gap-1.5 print:gap-1">
            <AlertCircle size={14} className="text-slate-500 print:hidden" />
            <span className="font-medium">BLOQUEADA:</span> {patient.blockedReason || 'Sin motivo'}
          </span>
        </td>
      </tr>
    );
  }

  const isEmpty = !patient.patientName;
  if (isEmpty) return null;

  const daysHospitalized = calculateOperationalHospitalizedDays(patient.admissionDate, reportDate);
  const noteValue = (patient[noteField] as string) || '';
  const isFieldReadOnly = resolveHandoffRowReadOnly({
    readOnly,
    noteField,
    canEditField: stabilityRules?.canEditField ?? DENY_ALL_FIELDS,
  });

  return (
    <tr
      data-nested={isSubRow}
      className={clsx(
        'handoff-patient-row border-b border-slate-100/80 transition-colors text-[13px] leading-[18px] print:last:border-b-0',
        isSubRow ? 'bg-pink-50/40 print:!bg-white' : 'bg-white'
      )}
    >
      <HandoffBedCell bedName={bedName} isSubRow={isSubRow} daysHospitalized={daysHospitalized} />

      <HandoffPatientCell patient={patient} isSubRow={isSubRow} />

      <HandoffDiagnosisCell
        patient={patient}
        isSubRow={isSubRow}
        showEvents={showEvents}
        setShowEvents={setShowEvents}
        hasEvents={hasEvents}
        isFieldReadOnly={isFieldReadOnly}
        onClinicalEventAdd={clinicalEventActions?.onAdd}
        onClinicalEventUpdate={clinicalEventActions?.onUpdate}
        onClinicalEventDelete={clinicalEventActions?.onDelete}
      />

      <HandoffDevicesCell patient={patient} reportDate={reportDate} />

      <HandoffObservationsCell
        noteValue={noteValue}
        onNoteChange={onNoteChange}
        isFieldReadOnly={isFieldReadOnly}
      />
    </tr>
  );
});
