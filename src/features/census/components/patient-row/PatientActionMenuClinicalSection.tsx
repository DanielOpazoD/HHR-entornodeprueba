import React from 'react';
import type { ClinicalActionConfig } from '@/features/census/components/patient-row/patientActionMenuConfig';
import type { PatientRowAction } from '@/features/census/types/patientRowActionTypes';

interface PatientActionMenuClinicalSectionProps {
  clinicalActions: readonly ClinicalActionConfig[];
  onAction: (action: PatientRowAction) => void;
}

export const PatientActionMenuClinicalSection: React.FC<PatientActionMenuClinicalSectionProps> = ({
  clinicalActions,
  onAction,
}) => (
  <div className="p-1">
    <span className="block px-2 py-1 text-[11px] font-medium text-slate-400">Gestión clínica</span>
    {clinicalActions.map(({ action, icon: Icon, label, iconClassName }) => (
      <button
        role="menuitem"
        key={action}
        type="button"
        onClick={() => onAction(action)}
        className="flex min-h-8 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-slate-700 transition-colors hover:bg-slate-50 focus-visible:bg-teal-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-teal-700"
      >
        <Icon size={14} className={`${iconClassName} shrink-0`} aria-hidden="true" />
        <span className="text-xs font-medium">{label}</span>
      </button>
    ))}
  </div>
);
