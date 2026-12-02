import React, { Suspense, useCallback, useRef, useState } from 'react';
import clsx from 'clsx';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { buildPatientRowSaveScopeKey } from '@/features/census/controllers/patientRowInputController';
import type { PatientData } from '@/types/domain/patient';
import type { PatientRowPatientPatch } from '@/features/census/components/patient-row/patientRowContracts';
import type { PatientRowSaveResult } from '@/features/census/components/patient-row/inputCellTypes';

const LazyClinicalInitialBlockPopover = lazyWithRetry(() =>
  import('./ClinicalInitialBlockPopover').then(module => ({
    default: module.ClinicalInitialBlockPopover,
  }))
);

interface ClinicalInitialBlockEditorProps {
  data: PatientData;
  currentDateString?: string;
  readOnly?: boolean;
  diagnosisPaddingClassName?: string;
  onMultipleUpdate?: (fields: PatientRowPatientPatch) => PatientRowSaveResult;
}

const clinicalBlockButtonClassName = clsx(
  'census-inline-field min-h-7 w-full rounded border border-slate-200 bg-white px-2 text-left text-[13px] transition-colors',
  'hover:border-medical-300 hover:bg-medical-50/40 focus:outline-none focus:ring-2 focus:ring-medical-500/20'
);

export const ClinicalInitialBlockEditor: React.FC<ClinicalInitialBlockEditorProps> = ({
  data,
  currentDateString,
  readOnly = false,
  diagnosisPaddingClassName,
  onMultipleUpdate,
}) => {
  const triggerLabel = readOnly ? 'Ver diagnóstico' : 'Editar diagnóstico';
  const scopeKey = buildPatientRowSaveScopeKey(currentDateString, data);
  const [isOpen, setIsOpen] = useState(false);
  const [draftScopeKey, setDraftScopeKey] = useState(scopeKey);
  if (draftScopeKey !== scopeKey) {
    setDraftScopeKey(scopeKey);
    setIsOpen(false);
  }
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeEditor = useCallback(() => setIsOpen(false), []);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={clinicalBlockButtonClassName}
        title={triggerLabel}
        aria-label={triggerLabel}
        onClick={event => {
          event.preventDefault();
          event.stopPropagation();
          setIsOpen(true);
        }}
      >
        <span
          className={clsx(
            'break-words leading-snug line-clamp-2',
            data.pathology ? 'text-slate-800' : 'text-slate-400 italic',
            diagnosisPaddingClassName
          )}
        >
          {data.pathology || 'Diagnóstico'}
        </span>
      </button>

      {isOpen && (
        <Suspense fallback={null}>
          <LazyClinicalInitialBlockPopover
            data={data}
            scopeKey={scopeKey}
            readOnly={readOnly}
            triggerRef={triggerRef}
            onClose={closeEditor}
            onMultipleUpdate={onMultipleUpdate}
          />
        </Suspense>
      )}
    </>
  );
};
