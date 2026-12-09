import type { PatientData } from '@/types/domain/patient';

import React, { useState } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { Baby, Camera, Loader2 } from 'lucide-react';
import { SectionErrorBoundary } from '@/components/shared/SectionErrorBoundary';

import { buildClinicalEpisodeKey } from '@/domain/clinical-episode/clinicalEpisode';
import { useWoundCarePhotoCount } from '@/features/wound-care/public';

const LazyWoundCareModalWithBoundary = React.lazy(() =>
  import('@/features/wound-care/modal').then(module => ({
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

  const hasValidEpisode = Boolean(patient.rut?.trim()) && Boolean(patient.admissionDate?.trim());
  const episodeKey = hasValidEpisode
    ? buildClinicalEpisodeKey(patient.rut, patient.admissionDate, patient.admissionTime)
    : '';
  const photoCount = useWoundCarePhotoCount(
    hasValidEpisode && !isSubRow ? episodeKey : undefined,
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
    <td className="handoff-patient-cell p-2 border-r border-slate-200/60 min-w-[150px] align-middle print:min-w-0 print:w-auto print:text-[10px] print:p-1">
      <div className="font-medium text-slate-800 flex flex-col gap-0.5 leading-snug print:leading-none">
        <div className="flex items-center gap-1 flex-wrap">
          {isSubRow && <Baby size={14} className="text-pink-400 print:hidden" />}
          {isSubRow && (
            <span className="hidden print:inline text-[8px] text-pink-600 font-bold">(RN)</span>
          )}
          <span className="font-bold text-slate-900">{patient.patientName}</span>
          {hasValidEpisode && !isSubRow && (
            <button
              type="button"
              onClick={() => setShowWoundCare(true)}
              className={`transition-colors print:hidden ${
                unavailable
                  ? 'text-amber-600 hover:text-amber-700'
                  : hasPhotos
                    ? 'text-sky-500 hover:text-sky-600'
                    : 'text-slate-300 hover:text-sky-500'
              }`}
              title={photoCountDescription}
              aria-label={photoCountDescription}
              aria-busy={loading}
            >
              {loading ? (
                <Loader2 size={14} className="animate-spin" aria-hidden="true" />
              ) : (
                <span className="inline-flex items-center gap-0.5">
                  <Camera size={14} aria-hidden="true" />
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
        <div className="font-mono text-[10px] text-slate-500 leading-none mt-1">{patient.rut}</div>
        {patient.age && (
          <div className="text-slate-400 font-normal text-[10px] print:text-[8px] mt-0.5">
            ({patient.age})
          </div>
        )}
      </div>

      {showWoundCare && hasValidEpisode && (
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
