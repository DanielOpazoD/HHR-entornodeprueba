import React from 'react';
import { ClipboardCheck, Loader2 } from 'lucide-react';
import { formatDateTimeCL } from '@/utils/dateDisplayUtils';
import { useHospitalizationReportDownload } from '@/features/census/components/useHospitalizationReportDownload';

/** Tooltip shared by the medical badge and its tests. */
export const MEDICAL_DISCHARGE_DESCRIPTION =
  'Alta médica registrada en Eloísa · egreso pendiente en Gestión de Camas';

/** Tooltip shared by the nursing badge and its tests. */
export const NURSING_DISCHARGE_DESCRIPTION =
  'Alta de enfermería registrada en Eloísa · egreso pendiente en Gestión de Camas';

export interface RayenDischargeVerification {
  medicalEpicrisis: 'confirmed' | 'not-detected' | 'unknown';
  nursingEpicrisis: 'confirmed' | 'not-detected' | 'unknown';
  registeredAt?: string;
}

const badgeButtonClassName =
  'group inline-flex size-6 items-center justify-center rounded-sm bg-transparent leading-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 disabled:opacity-60';

const badgeGlyphClassName =
  'inline-flex size-4 items-center justify-center rounded-[3px] transition-colors';

interface DischargeBadgeProps {
  verification?: RayenDischargeVerification;
  patientName: string;
  patientRun: string;
  patientDocumentType?: 'RUT' | 'Pasaporte';
  clinicalEpisodeId?: string;
  admissionDate?: string;
  censusDate?: string;
}

export const RayenDischargeBadges: React.FC<DischargeBadgeProps> = props => {
  if (
    props.verification?.medicalEpicrisis !== 'confirmed' &&
    props.verification?.nursingEpicrisis !== 'confirmed'
  )
    return null;
  return (
    <DischargeReportButtons
      key={JSON.stringify([props.clinicalEpisodeId, props.patientRun, props.censusDate])}
      {...props}
    />
  );
};

const DischargeReportButtons: React.FC<DischargeBadgeProps> = props => {
  const { verification, clinicalEpisodeId, admissionDate } = props;
  const { download, downloadingKey } = useHospitalizationReportDownload();
  const episode = { encId: clinicalEpisodeId || '', startDate: admissionDate || '' };
  const medicalDescription = verification?.registeredAt
    ? `${MEDICAL_DISCHARGE_DESCRIPTION} · alta registrada ${formatDateTimeCL(verification.registeredAt)}`
    : MEDICAL_DISCHARGE_DESCRIPTION;
  const badges = [
    {
      type: 'epicrisis' as const,
      state: verification?.medicalEpicrisis,
      description: medicalDescription,
      label: 'Descargar epicrisis médica',
      textColor: 'text-emerald-700',
      glyphTint: 'bg-emerald-50/75 group-hover:bg-emerald-100',
    },
    {
      type: 'nursing-epicrisis' as const,
      state: verification?.nursingEpicrisis,
      description: NURSING_DISCHARGE_DESCRIPTION,
      label: 'Descargar epicrisis de enfermería',
      textColor: 'text-sky-700',
      glyphTint: 'bg-sky-50/75 group-hover:bg-sky-100',
    },
  ];

  return (
    <span
      className="-my-0.5 inline-flex items-center gap-0"
      data-testid="rayen-discharge-badges"
      aria-busy={downloadingKey !== null}
    >
      {badges
        .filter(badge => badge.state === 'confirmed')
        .map(badge => (
          <button
            key={badge.type}
            type="button"
            onClick={() => void download(props, episode, badge.type)}
            disabled={downloadingKey !== null || !/^\d+$/.test(episode.encId)}
            className={`${badgeButtonClassName} ${badge.textColor}`}
            title={`${badge.label} · ${badge.description}`}
            aria-label={`${badge.label} · ${badge.description}`}
          >
            <span className={`${badgeGlyphClassName} ${badge.glyphTint}`}>
              {downloadingKey === `${episode.encId}:${badge.type}` ? (
                <Loader2 size={10} className="animate-spin" aria-hidden="true" />
              ) : (
                <ClipboardCheck size={10} strokeWidth={2.2} aria-hidden="true" />
              )}
            </span>
          </button>
        ))}
    </span>
  );
};
