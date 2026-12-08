import React, { useState } from 'react';
import { AlertCircle, Clock } from 'lucide-react';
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
  <td className="p-2 border-r border-slate-200/60 text-center w-20 align-middle print:w-auto print:text-[10px] print:p-1">
    <div className="font-bold text-slate-700 text-base print:text-[10px] flex flex-col items-center">
      <span>{!isSubRow && bedName}</span>
      {!isSubRow && daysHospitalized !== null && (
        <span className="hidden print:inline font-normal text-[9px] text-slate-500 leading-none mt-0.5">
          ({daysHospitalized}d)
        </span>
      )}
    </div>
    {!isSubRow && daysHospitalized !== null && (
      <div
        className="flex flex-col items-center justify-center mt-1 text-slate-500 print:hidden"
        title="Días Hospitalizado"
      >
        <Clock size={12} className="print:hidden" />
        <span className="text-[10px] font-bold">{daysHospitalized}d</span>
      </div>
    )}
  </td>
);

interface HandoffDevicesCellProps {
  patient: PatientData;
  reportDate: string;
}

export const HandoffDevicesCell: React.FC<HandoffDevicesCellProps> = ({ patient, reportDate }) => (
  <td className="p-2 border-r border-slate-200/60 w-28 text-xs align-middle print:w-auto print:text-[9px] print:p-1">
    <div className="flex flex-wrap gap-1">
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
            <MedicalBadge key={d} variant="slate" pill={false}>
              {d}
              {deviceDays !== null && deviceDays > 0 && (
                <span className="font-bold ml-0.5">({deviceDays}d)</span>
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

export const HandoffObservationsCell: React.FC<HandoffObservationsCellProps> = ({
  noteValue,
  onNoteChange,
  isFieldReadOnly,
}) => (
  <td className="handoff-observations p-2 w-full min-w-[300px] align-top print:w-auto print:min-w-0 print:text-[8px] print:p-0.5">
    {isFieldReadOnly ? (
      <div className="whitespace-pre-wrap break-words text-sm text-slate-800 p-2 min-h-[50px] print:min-h-0 print:p-0 print:text-[8px] print:leading-tight">
        {noteValue || <span className="text-slate-400 italic">Sin observaciones</span>}
      </div>
    ) : (
      <>
        <div className="print:hidden">
          <DebouncedTextarea
            aria-label="Observaciones del paciente"
            value={noteValue}
            onChangeValue={onNoteChange}
            className="w-full p-2 text-sm border border-slate-300 rounded focus:ring-2 focus:ring-medical-500 focus:outline-none bg-white"
            minRows={2}
            debounceMs={1500}
          />
        </div>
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
        'handoff-patient-row border-b border-slate-100/80 hover:bg-blue-50/30 transition-all duration-150 text-sm print:last:border-b-0',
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
