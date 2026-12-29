import React, { Suspense } from 'react';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { FileText, MoreHorizontal, User } from 'lucide-react';
import { Button } from '@/components/ui/base/Button';
import type { CensusAccessProfile } from '@/shared/access/censusAccessProfile';
import { PatientRowMenuPortal } from '@/features/census/components/patient-row/PatientRowMenuPortal';
import type {
  PatientActionMenuActionFilter,
  PatientActionMenuCallbacks,
  PatientActionMenuIndicators,
} from './patientRowContracts';
import type { RowMenuAlign } from './patientRowContracts';
import { usePatientActionMenu } from './usePatientActionMenu';
import { resolvePatientActionMenuDemographicsInteraction } from '@/features/census/controllers/patientActionMenuController';

// Keep census rows compact while widening hit areas to 24×28 px (pointer-coarse inherits 44 px).
const COMPACT_ROW_BUTTON = '!min-h-6 !min-w-7 !border-0 !py-0.5';

const LazyPatientActionMenuPanel = lazyWithRetry(() =>
  import('@/features/census/components/patient-row/PatientActionMenuPanel').then(module => ({
    default: module.PatientActionMenuPanel,
  }))
);

interface PatientActionMenuProps
  extends PatientActionMenuCallbacks, PatientActionMenuIndicators, PatientActionMenuActionFilter {
  isBlocked: boolean;
  readOnly?: boolean;
  clinicalEditingDisabled?: boolean;
  align?: RowMenuAlign;
  showCmaAction?: boolean;
  accessProfile?: CensusAccessProfile;
  hasPatientIdentity?: boolean;
  /** Only an Eloísa episode can be marked «paciente no válido». */
  canMarkInvalid?: boolean;
  /** Optional neonatal crib action: convert nested crib to independent Médico-Quirúrgico bed. */
  onHospitalizeNewborn?: () => void;
}

const PatientActionPrimaryIcon: React.FC<{
  indicators: Required<PatientActionMenuIndicators>;
}> = ({ indicators }) => (
  <span className="relative inline-flex items-center justify-center h-5 w-5">
    {indicators.hasClinicalDocument && (
      <FileText
        size={11}
        className="absolute -left-1 bottom-0 text-slate-400"
        strokeWidth={2.1}
        aria-hidden="true"
      />
    )}
    <User size={16} className="relative z-10" />
    {indicators.isNewAdmission && (
      <span
        className="absolute -top-0.5 -left-0.5 h-2 w-2 rounded-full bg-amber-400 border border-white shadow-sm"
        aria-hidden="true"
      />
    )}
  </span>
);

export const PatientActionMenu: React.FC<PatientActionMenuProps> = ({
  isBlocked,
  hasClinicalDocument = false,
  isNewAdmission = false,
  onAction,
  onViewDemographics,
  onViewClinicalDocuments,
  onViewExamRequest,
  onViewImagingRequest,
  onViewHistory,
  readOnly = false,
  clinicalEditingDisabled = false,
  align = 'top',
  showCmaAction = true,
  accessProfile = 'default',
  hasPatientIdentity = true,
  allowedActions,
  canMarkInvalid = false,
  onHospitalizeNewborn,
}) => {
  const {
    isOpen,
    menuRef,
    binding,
    utilityActions,
    toggle,
    close,
    handleAction,
    handleViewHistory,
  } = usePatientActionMenu({
    isBlocked,
    readOnly,
    clinicalEditingDisabled,
    accessProfile,
    hasPatientIdentity,
    align,
    showCmaAction,
    indicators: {
      hasClinicalDocument,
      isNewAdmission,
    },
    onAction,
    onViewHistory,
    onViewClinicalDocuments,
    onViewExamRequest,
    onViewImagingRequest,
    allowedActions,
  });

  const handleViewDemographics = resolvePatientActionMenuDemographicsInteraction({
    accessProfile,
    onViewDemographics,
  });

  return (
    <div
      className="flex flex-col items-center gap-0.5 relative py-0.5"
      data-patient-actions={(!isBlocked && hasPatientIdentity) || undefined}
      ref={menuRef}
    >
      {binding.availability.showDemographicsAction && (
        <div className="flex items-center gap-0.5">
          <Button
            onClick={handleViewDemographics}
            variant="ghost"
            size="xs"
            className={`${COMPACT_ROW_BUTTON} !px-1.5 rounded-md text-medical-500 hover:text-medical-700`}
            title="Datos del Paciente"
            icon={<PatientActionPrimaryIcon indicators={binding.indicators} />}
          />
        </div>
      )}
      {binding.availability.showMenuTrigger && (
        <Button
          onClick={toggle}
          variant="ghost"
          size="xs"
          className={`${COMPACT_ROW_BUTTON} !px-1 rounded-md text-slate-500 hover:text-slate-800 aria-expanded:bg-slate-100 aria-expanded:text-slate-800`}
          title="Acciones"
          aria-expanded={isOpen}
          aria-haspopup="menu"
          icon={<MoreHorizontal size={10} />}
        />
      )}

      {isOpen ? (
        <Suspense
          fallback={
            <PatientRowMenuPortal anchorRef={menuRef} align={align} onClose={close}>
              <div
                className="w-60 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-500 shadow-xl"
                role="status"
              >
                Cargando acciones…
              </div>
            </PatientRowMenuPortal>
          }
        >
          <LazyPatientActionMenuPanel
            anchorRef={menuRef}
            isOpen={isOpen}
            binding={binding}
            utilityActions={utilityActions}
            allowedActions={allowedActions}
            canMarkInvalid={canMarkInvalid}
            onHospitalizeNewborn={
              onHospitalizeNewborn
                ? () => {
                    close();
                    onHospitalizeNewborn();
                  }
                : undefined
            }
            onClose={close}
            onAction={handleAction}
            onViewHistory={handleViewHistory}
          />
        </Suspense>
      ) : null}
    </div>
  );
};
