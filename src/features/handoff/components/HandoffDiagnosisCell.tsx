import type { PatientData } from '@/types/domain/patient';

import React from 'react';
import type { ClinicalEvent } from '@/types/domain/patient';

import { ChevronDown } from 'lucide-react';
import clsx from 'clsx';
import { PatientStatus } from '@/domain/handoff/patientContracts';
import { ClinicalEventsPanel } from './ClinicalEventsPanel';
import { MedicalBadge } from '@/components/ui/base/MedicalBadge';
import type { MedicalBadgeVariant } from '@/components/ui/base/MedicalBadge';

interface HandoffDiagnosisCellProps {
  patient: PatientData;
  isSubRow: boolean;
  showEvents: boolean;
  setShowEvents: (val: boolean) => void;
  hasEvents: boolean;
  isFieldReadOnly: boolean;
  onClinicalEventAdd?: (event: Omit<ClinicalEvent, 'id' | 'createdAt'>) => void;
  onClinicalEventUpdate?: (eventId: string, data: Partial<ClinicalEvent>) => void;
  onClinicalEventDelete?: (eventId: string) => void;
}

export const HandoffDiagnosisCell: React.FC<HandoffDiagnosisCellProps> = ({
  patient,
  isSubRow,
  showEvents,
  setShowEvents,
  hasEvents,
  isFieldReadOnly,
  onClinicalEventAdd,
  onClinicalEventUpdate,
  onClinicalEventDelete,
}) => {
  const statusVariant: MedicalBadgeVariant =
    patient.status === PatientStatus.GRAVE
      ? 'red'
      : patient.status === PatientStatus.DE_CUIDADO
        ? 'orange'
        : 'green';
  const canToggleEvents = !isSubRow && (Boolean(onClinicalEventAdd) || hasEvents);

  return (
    <td className="p-1.5 border-r border-slate-200/60 text-slate-800 align-middle print:align-top print:w-20 print:text-[10px] print:leading-tight print:p-1">
      <div className="flex flex-col gap-0.5">
        <div className="relative">
          <div className="leading-snug pr-5 [overflow-wrap:anywhere]">{patient.pathology}</div>
          {canToggleEvents && (
            <button
              type="button"
              aria-expanded={showEvents}
              onClick={() => setShowEvents(!showEvents)}
              className={clsx(
                'absolute -top-0.5 -right-0.5 grid size-5 place-items-center rounded transition-colors print:hidden',
                hasEvents
                  ? 'text-teal-700 bg-teal-50 hover:bg-teal-100 shadow-sm'
                  : 'text-slate-400 hover:bg-slate-100 hover:text-slate-700'
              )}
              title={showEvents ? 'Ocultar eventos' : 'Ver eventos clínicos'}
            >
              <ChevronDown
                size={12}
                className={clsx('transition-transform', showEvents && 'rotate-180')}
              />
            </button>
          )}
        </div>

        {patient.status && (
          <div className="flex">
            <MedicalBadge variant={statusVariant} className="text-center leading-3">
              {patient.status}
            </MedicalBadge>
          </div>
        )}

        {showEvents && onClinicalEventAdd && onClinicalEventUpdate && onClinicalEventDelete && (
          <div className="animate-in fade-in slide-in-from-top-2 duration-300">
            <ClinicalEventsPanel
              events={patient.clinicalEvents || []}
              onAdd={onClinicalEventAdd}
              onUpdate={onClinicalEventUpdate}
              onDelete={onClinicalEventDelete}
              readOnly={isFieldReadOnly}
            />
          </div>
        )}
      </div>
    </td>
  );
};
