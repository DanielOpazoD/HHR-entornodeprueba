import type { PatientData } from '@/types/domain/patient';

import React, { useState } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { Baby, Camera, Loader2 } from 'lucide-react';
import { SectionErrorBoundary } from '@/components/shared/SectionErrorBoundary';

import { formatAge } from '@/utils/ageDisplayUtils';
import { buildClinicalEpisodeKey } from '@/domain/clinical-episode/clinicalEpisode';
import { useActiveFeature } from '@/hooks/useActiveFeature';
import { useWoundCarePhotoCount } from '@/features/wound-care/public';

const LazyWoundCareModalWithBoundary = React.lazy(() =>
  import('@/features/wound-care/components/WoundCareModal').then(module => ({
    default: ({
      patientName,
      ...modalProps
    }: React.ComponentProps<typeof module.WoundCareModal>) => (
      <SectionErrorBoundary
        sectionName={
          patientName ? `el registro fotográfico de ${patientName}` : 'el registro fotográfico'
        }
      >
        <module.WoundCareModal patientName={patientName} {...modalProps} />
      </SectionErrorBoundary>
    ),
  }))
);

interface HandoffPatientCellProps {
  patient: PatientData;
  isSubRow?: boolean;
}

const describePhotoCount = (state: ReturnType<typeof useWoundCarePhotoCount>): string => {
  const label = 'Registro clínico audiovisual';
  switch (state.status) {
    case 'idle':
      return label;
    case 'ready':
      return `${label} (${state.count} foto${state.count === 1 ? '' : 's'})`;
    case 'loading':
    case 'unavailable': {
      const status = state.status === 'loading' ? 'consultando fotos' : 'recuento no disponible';
      const previous =
        state.previousCount === null
          ? ''
          : `; último recuento: ${state.previousCount} foto${state.previousCount === 1 ? '' : 's'}`;
      return `${label}: ${status}${previous}`;
    }
  }
};

export const HandoffPatientCell: React.FC<HandoffPatientCellProps> = ({ patient, isSubRow }) => {
  const [showWoundCare, setShowWoundCare] = useState(false);
  const [photoRefreshToken, setPhotoRefreshToken] = useState(0);
  const woundCareEnabled = useActiveFeature('woundCare');

  const hasValidEpisode = Boolean(patient.rut?.trim()) && Boolean(patient.admissionDate?.trim());
  const episodeKey = hasValidEpisode
    ? buildClinicalEpisodeKey(patient.rut, patient.admissionDate, patient.admissionTime)
    : '';
  const photoCount = useWoundCarePhotoCount(
    woundCareEnabled && hasValidEpisode && !isSubRow ? episodeKey : undefined,
    photoRefreshToken
  );
  const count =
    photoCount.status === 'ready'
      ? photoCount.count
      : 'previousCount' in photoCount
        ? photoCount.previousCount
        : null;
  const hasPhotos = count !== null && count > 0;
  const loading = photoCount.status === 'loading';
  const unavailable = photoCount.status === 'unavailable';
  const photoCountDescription = describePhotoCount(photoCount);

  return (
    <td className="handoff-patient-cell border-r border-slate-200/60 align-middle print:text-[10px] print:p-1">
      <div className="flex items-center gap-1.5">
        {isSubRow && <Baby size={13} className="shrink-0 text-slate-400 print:hidden" />}
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <div className="font-semibold leading-snug text-pretty text-slate-700 print:leading-none print:text-black">
            {isSubRow && <span className="hidden print:inline">(RN) </span>}
            <span>{patient.patientName}</span>
            {patient.age && (
              <span className="ml-1 inline-block text-[11px] font-medium tabular-nums text-slate-600 print:text-[8px]">
                ({formatAge(patient.age)})
              </span>
            )}
          </div>
          <div className="mt-0.5 text-[10.5px] leading-snug tabular-nums text-slate-500 print:text-[9px]">
            {patient.rut}
          </div>
        </div>
        {woundCareEnabled && hasValidEpisode && !isSubRow && (
          <button
            type="button"
            onClick={() => setShowWoundCare(true)}
            className={`ml-auto grid size-6 shrink-0 place-items-center rounded-md transition-colors hover:bg-slate-100 focus-visible:outline-teal-700 print:hidden ${
              unavailable
                ? 'text-amber-600 hover:text-amber-700'
                : hasPhotos
                  ? 'text-teal-700 hover:text-teal-800'
                  : 'text-slate-400 hover:text-teal-700'
            }`}
            title={photoCountDescription}
            aria-label={photoCountDescription}
            aria-busy={loading}
          >
            {loading ? (
              <Loader2 size={13} className="animate-spin" aria-hidden="true" />
            ) : (
              <span className="inline-flex items-center gap-0.5">
                <Camera size={13} aria-hidden="true" />
                {unavailable && (
                  <span className="text-[10px] font-bold" aria-hidden="true">
                    ?
                  </span>
                )}
              </span>
            )}
          </button>
        )}
      </div>

      {woundCareEnabled && showWoundCare && hasValidEpisode && (
        <ErrorBoundary fallback={null}>
          <React.Suspense fallback={null}>
            <LazyWoundCareModalWithBoundary
              isOpen
              onClose={() => {
                setShowWoundCare(false);
                // Photos added or removed in the modal show on the badge right away.
                setPhotoRefreshToken(token => token + 1);
              }}
              patientName={patient.patientName}
              patientRut={patient.rut}
              episodeContext={{
                episodeKey,
                patientRut: patient.rut,
                patientName: patient.patientName,
              }}
            />
          </React.Suspense>
        </ErrorBoundary>
      )}
    </td>
  );
};
