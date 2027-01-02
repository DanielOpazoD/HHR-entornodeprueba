/**
 * "Signos vitales" census column — the latest vitals synced from Ficha Médico, shown as a compact
 * PA · FC · SAT · T° grid with fixed positions. Clicking opens the vitals detail
 * modal (FR, EVA, observations). Read-only: Ficha Médico is the source of truth.
 */

import React, { lazy, useMemo, useState } from 'react';
import type { BaseCellProps } from './inputCellTypes';
import { PatientEmptyCell } from './PatientEmptyCell';
import { ClinicalDetailLoadBoundary } from './ClinicalDetailLoadBoundary';
import { useClinicalDerivedDayRevision } from './clinicalDerivedDayContext';
import {
  buildVitalSignsView,
  type VitalReadingView,
} from '@/features/census/controllers/vitalSignsView';
import { resolveVitalSignsProfile } from '@/features/census/domain/vitalSignsProfileResolver';
import { useVitalColorsVisible } from '@/features/census/hooks/useCensusViewPreferences';
import { VITAL_STATUS_TEXT, visibleVitalStatus } from './vitalStatusTone';

const VitalsDetailModal = lazy(() =>
  import('./VitalsDetailModal').then(module => ({ default: module.VitalsDetailModal }))
);

/** The four readings surfaced inline in the census cell (the rest live in the modal). */
const CELL_READINGS: ReadonlyArray<{ key: VitalReadingView['key']; label: string }> = [
  { key: 'pa', label: 'PA' },
  { key: 'fc', label: 'FC' },
  { key: 'spo2', label: 'SAT' },
  { key: 'temp', label: 'T°' },
];

const STATUS_DESCRIPTION: Record<VitalReadingView['status'], string> = {
  neutral: '',
  normal: '',
  warn: ', revisar',
  alert: ', alerta',
};

const GRID_CLASS =
  'census-vitals-grid mx-auto grid w-full max-w-[144px] grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] gap-x-1 gap-y-0.5 px-0.5 text-left text-[10px] leading-tight tabular-nums';
const READING_CLASS =
  'grid min-w-0 grid-cols-[18px_minmax(0,1fr)] items-baseline whitespace-nowrap';

interface VitalsCellProps extends BaseCellProps {
  /** Census day, episode and marker generation: on a split day the window reads its document. */
  date?: string;
  clinicalEpisodeId?: string;
  layoutGeneration?: string;
}

interface VitalsCellDetailModalProps {
  data: VitalsCellProps['data'];
  vitals: ReturnType<typeof buildVitalSignsView>;
  vitalProfile: ReturnType<typeof resolveVitalSignsProfile>;
  date?: string;
  clinicalEpisodeId?: string;
  layoutGeneration?: string;
  onClose: () => void;
}

const VitalsCellDetailModal: React.FC<VitalsCellDetailModalProps> = ({
  data,
  vitals,
  vitalProfile,
  date,
  clinicalEpisodeId,
  layoutGeneration,
  onClose,
}) => {
  const dayRevision = useClinicalDerivedDayRevision();
  const colorsVisible = useVitalColorsVisible();
  return (
    <ClinicalDetailLoadBoundary
      title={`Signos vitales — ${data.patientName}`}
      onClose={onClose}
      size="3xl"
    >
      <VitalsDetailModal
        patientName={data.patientName}
        rut={data.rut}
        encounterId={clinicalEpisodeId ?? data.clinicalEpisodeId}
        admissionDate={data.admissionDate}
        vitals={vitals ?? undefined}
        fluidBalance={data.fluidBalance}
        censusDate={date}
        vitalSignsHistory={data.vitalSignsHistory}
        latestReading={data.vitalSigns}
        episodeDocument={
          date && clinicalEpisodeId && layoutGeneration
            ? { date, clinicalEpisodeId, layoutGeneration, dayRevision }
            : undefined
        }
        age={data.age}
        birthDate={data.birthDate}
        profile={vitalProfile}
        colorsVisible={colorsVisible}
        onClose={onClose}
      />
    </ClinicalDetailLoadBoundary>
  );
};

export const VitalsCell: React.FC<VitalsCellProps> = ({
  data,
  isSubRow = false,
  isEmpty = false,
  date,
  clinicalEpisodeId,
  layoutGeneration,
}) => {
  const [isDetailOpen, setIsDetailOpen] = useState(false);
  const colorsVisible = useVitalColorsVisible();
  const skipVitals = isEmpty && !isSubRow;

  const vitalsSummary = useMemo(() => {
    if (skipVitals) return null;
    const vitalProfile = resolveVitalSignsProfile({
      age: data.age,
      birthDate: data.birthDate,
      referenceDate: data.vitalSigns?.recordedDate,
    });
    const vitals = buildVitalSignsView(data.vitalSigns, vitalProfile);
    const readingsByKey = new Map<VitalReadingView['key'], VitalReadingView>();
    if (vitals) {
      for (const reading of vitals.readings) {
        readingsByKey.set(reading.key, {
          ...reading,
          status: visibleVitalStatus(reading.status, colorsVisible),
        });
      }
    }
    const readingsDescription = CELL_READINGS.map(({ key, label }) => {
      const reading = readingsByKey.get(key);
      return reading
        ? `${label} ${reading.value} ${reading.unit}${STATUS_DESCRIPTION[reading.status]}`
        : `${label} sin informar`;
    }).join('; ');
    return {
      vitalProfile,
      vitals,
      readingsByKey,
      accessibleName: `Signos vitales: ${readingsDescription}. Abrir detalle`,
    };
  }, [skipVitals, data.age, data.birthDate, data.vitalSigns, colorsVisible]);

  if (!vitalsSummary) {
    return <PatientEmptyCell tdClassName="py-0.5 px-1 border-r border-slate-200 relative" />;
  }

  const { vitalProfile, vitals, readingsByKey, accessibleName } = vitalsSummary;
  return (
    <td className="py-0.5 px-1 border-r border-slate-200 relative">
      {vitals || data.fluidBalance ? (
        <button
          type="button"
          onClick={e => {
            e.stopPropagation();
            setIsDetailOpen(true);
          }}
          className="flex w-full cursor-pointer flex-col items-center gap-0.5 rounded-md py-1 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
          aria-label={accessibleName}
        >
          <span className={GRID_CLASS}>
            {CELL_READINGS.map(({ key, label }) => {
              const reading = readingsByKey.get(key);
              return (
                <span key={key} className={READING_CLASS}>
                  <span className="font-medium text-slate-500">{label}</span>
                  <span
                    className={`inline-flex min-w-0 items-center justify-center font-semibold ${reading ? VITAL_STATUS_TEXT[reading.status] : 'text-slate-300'}`}
                  >
                    {reading ? reading.value : '—'}
                  </span>
                </span>
              );
            })}
          </span>
        </button>
      ) : (
        <div className={GRID_CLASS}>
          {CELL_READINGS.map(({ key, label }) => (
            <span key={key} className={READING_CLASS}>
              <span className="font-medium text-slate-600">{label}</span>
              <span className="text-center text-slate-300">—</span>
            </span>
          ))}
        </div>
      )}

      {isDetailOpen && (vitals || data.fluidBalance) && (
        <VitalsCellDetailModal
          data={data}
          vitals={vitals}
          vitalProfile={vitalProfile}
          date={date}
          clinicalEpisodeId={clinicalEpisodeId}
          layoutGeneration={layoutGeneration}
          onClose={() => setIsDetailOpen(false)}
        />
      )}
    </td>
  );
};
