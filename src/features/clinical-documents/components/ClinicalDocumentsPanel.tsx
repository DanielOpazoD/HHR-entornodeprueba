import type { ClinicalDocumentsWorkspacePatientContract } from '@/features/clinical-documents/contracts/clinicalDocumentsPatientContract';

import React from 'react';
import { FileText } from 'lucide-react';

import { ClinicalDocumentsWorkspace } from '@/features/clinical-documents/components/ClinicalDocumentsWorkspace';

interface ClinicalDocumentsPanelProps {
  patient: ClinicalDocumentsWorkspacePatientContract;
  currentDateString: string;
  bedId: string;
}

export const ClinicalDocumentsPanel: React.FC<ClinicalDocumentsPanelProps> = ({
  patient,
  currentDateString,
  bedId,
}) => {
  const headerActionsId = React.useId();

  return (
    <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-2.5">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-800">
          <FileText size={16} className="text-teal-700" aria-hidden="true" />
          Documentos clínicos
        </h2>
        <div id={headerActionsId} className="flex items-center gap-3" />
      </header>
      <ClinicalDocumentsWorkspace
        patient={patient}
        currentDateString={currentDateString}
        bedId={bedId}
        isActive={true}
        headerActionsContainerId={headerActionsId}
      />
    </section>
  );
};
