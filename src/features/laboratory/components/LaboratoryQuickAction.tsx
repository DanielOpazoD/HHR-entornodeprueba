import React from 'react';
import { FlaskConical } from 'lucide-react';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { checkSyslabConnection } from '@/features/laboratory/services/syslabService';
import type { CensusQuickActionPatient } from '@/shared/contracts/censusQuickActionPatient';
import { DATE_STRIP_QUICK_ACTION_BASE_CLASS } from '@/shared/ui/dateStripQuickActionStyles';
import { useChangedOnRender } from '@/hooks/useChangedOnRender';

const LabResultsViewerModal = lazyWithRetry(() =>
  import('./LabResultsViewerModal').then(module => ({ default: module.LabResultsViewerModal }))
);

interface LaboratoryQuickActionProps {
  patients: CensusQuickActionPatient[];
}

export const LaboratoryQuickAction: React.FC<LaboratoryQuickActionProps> = ({ patients }) => {
  const [isLabOpen, setIsLabOpen] = React.useState(false);
  const [connectionStatus, setConnectionStatus] = React.useState<
    'checking' | 'available' | 'unavailable'
  >('checking');
  const [connectionMessage, setConnectionMessage] = React.useState('Verificando conexión Syslab');

  const labPatients = React.useMemo(
    () =>
      patients
        .filter(patient => patient.rut && patient.patientName)
        .map(patient => ({
          bedId: patient.bedId,
          label: patient.label,
          patientName: patient.patientName,
          rut: patient.rut,
          clinicalEpisodeId: patient.clinicalEpisodeId,
          birthDate: patient.birthDate,
          diagnosis: patient.diagnosis,
        })),
    [patients]
  );

  if (useChangedOnRender([labPatients.length])) {
    if (labPatients.length === 0) {
      setConnectionStatus('unavailable');
      setConnectionMessage('No hay pacientes con RUT para consultar Syslab');
    } else {
      setConnectionStatus('checking');
      setConnectionMessage('Verificando conexión Syslab');
    }
  }
  React.useEffect(() => {
    if (labPatients.length === 0) return;
    let active = true;
    void checkSyslabConnection().then(result => {
      if (!active) {
        return;
      }
      setConnectionStatus(result.available ? 'available' : 'unavailable');
      setConnectionMessage(
        result.available
          ? 'Laboratorio / Exámenes Syslab'
          : `Syslab no disponible: ${result.message}`
      );
    });

    return () => {
      active = false;
    };
  }, [labPatients.length]);

  const isDisabled = labPatients.length === 0;
  const buttonTone =
    connectionStatus === 'unavailable' && labPatients.length > 0
      ? 'border-amber-200 bg-amber-50 text-amber-700'
      : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 hover:text-slate-700';

  return (
    <>
      <button
        onClick={() => {
          if (!isDisabled) setIsLabOpen(true);
        }}
        data-testid="lab-quick-action"
        data-census-menu-action
        disabled={isDisabled}
        className={`${DATE_STRIP_QUICK_ACTION_BASE_CLASS} ${buttonTone} transition-colors disabled:cursor-default disabled:opacity-60`}
        title={connectionMessage}
        aria-disabled={isDisabled}
      >
        <FlaskConical size={13} />
        <span className="hidden sm:inline">Laboratorio</span>
      </button>
      {isLabOpen && labPatients.length > 0 && (
        <React.Suspense
          fallback={
            <span role="status" className="text-xs text-slate-600">
              Cargando laboratorio…{' '}
              <button type="button" className="underline" onClick={() => setIsLabOpen(false)}>
                Cancelar apertura
              </button>
            </span>
          }
        >
          <LabResultsViewerModal
            isOpen={isLabOpen}
            onClose={() => setIsLabOpen(false)}
            patients={labPatients}
          />
        </React.Suspense>
      )}
    </>
  );
};
