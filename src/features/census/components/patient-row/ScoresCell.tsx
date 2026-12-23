/**
 * "Scores" census column: one segmented chip per nursing risk scale synced from Ficha Médico,
 * each with its OWN visual identity (Braden violet · Downton indigo · CUDYR teal) — see
 * `ScaleChip` for the anatomy (identity | value-by-severity | separated reapplication countdown).
 * Hovering a chip shows the sticky note with when it was applied and by whom. Clicking the cell
 * opens the detail modal with the conducta and the unified risk history. Read-only by design:
 * Ficha Médico is the source of truth (ownership `remoteCanonical`).
 */

import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';
import React, { lazy, useMemo, useState } from 'react';
import { Bandage, ClipboardList, Footprints } from 'lucide-react';
import type { BaseCellProps } from './inputCellTypes';
import { PatientEmptyCell } from './PatientEmptyCell';
import { ClinicalDetailLoadBoundary } from './ClinicalDetailLoadBoundary';
import { ScaleChip } from './ScaleChip';
import { buildScoresCellModel } from '@/features/census/controllers/evaluationScoresCellController';
import { useNursingScalesVisible } from '@/features/census/hooks/useCensusViewPreferences';
import { isCudyrBedPatientEligible } from '@/domain/cudyr/cudyrEligibility';
import { isCudyrScoreComplete } from '@/domain/cudyr/cudyrScoreCompletion';
import { resolveCudyrPendingStatus } from '@/domain/cudyr/cudyrPending';

const ScoresDetailModal = lazy(() =>
  import('./ScoresDetailModal').then(module => ({ default: module.ScoresDetailModal }))
);

interface ScoresCellProps extends BaseCellProps {
  currentDateString: string;
}

const latestApplicationDetail = (
  entry: { recordedAt: string; recordedDate: string },
  application: { recordedAt: string; recordedDate: string; archived?: boolean }
): string => {
  const differs =
    application.recordedDate !== entry.recordedDate || application.recordedAt !== entry.recordedAt;
  if (!differs && !application.archived) return '';
  const date = formatDateDDMMYYYY(application.recordedDate);
  return `${differs ? `Última aplicación registrada el ${date}` : 'Aplicación'}${
    application.archived ? ' · oculta del resumen rápido; disponible en Historial' : ''
  }`;
};

export const ScoresCell: React.FC<ScoresCellProps> = ({
  data,
  isSubRow = false,
  isEmpty = false,
  currentDateString,
}) => {
  const [detailModal, setDetailModal] = useState<{
    open: boolean;
    tab?: 'CUDYR' | 'BRADEN' | 'DOWNTON';
  }>({ open: false });
  const nursingScalesVisible = useNursingScalesVisible();
  const model = useMemo(
    () =>
      isEmpty && !isSubRow
        ? null
        : buildScoresCellModel(data, currentDateString, nursingScalesVisible),
    [isEmpty, isSubRow, data, currentDateString, nursingScalesVisible]
  );

  if (!model) {
    return <PatientEmptyCell tdClassName="py-0.5 px-1 border-r border-slate-200 relative" />;
  }
  const hasCompleteManualCudyr = isCudyrScoreComplete(data.cudyr);
  const cudyrPending =
    !model.cudyr &&
    !hasCompleteManualCudyr &&
    isCudyrBedPatientEligible(currentDateString, data, { isClinicalCrib: isSubRow })
      ? resolveCudyrPendingStatus(currentDateString)
      : null;
  const hasCellContent = model.hasAny || cudyrPending != null;
  const scalesDescription = [
    ...(
      [
        ['Braden', model.braden],
        ['Downton', model.downton],
      ] as const
    ).map(
      ([label, scale]) =>
        scale &&
        [
          `${label} ${scale.total}`,
          scale.displayLevel && `Riesgo ${scale.displayLevel}`,
          scale.countdownLabel,
        ]
          .filter(Boolean)
          .join(', ')
    ),
    model.cudyr && `CUDYR ${model.cudyr.category}`,
  ]
    .filter(Boolean)
    .join('; ');
  const accessibleName = `Escalas de enfermería: ${scalesDescription || 'Historial disponible'}. Abrir detalle`;

  return (
    <td className="py-0.5 px-1 border-r border-slate-200 relative">
      {hasCellContent ? (
        <div className="flex w-full flex-col items-stretch gap-0.5">
          {model.hasAny && (
            <button
              type="button"
              onClick={e => {
                e.stopPropagation();
                setDetailModal({ open: true });
              }}
              className="flex w-full cursor-pointer flex-col items-stretch gap-0.5 rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
              aria-label={accessibleName}
            >
              {model.braden && (
                <ScaleChip
                  hue="violet"
                  icon={Bandage}
                  label="Braden"
                  value={String(model.braden.total)}
                  severity={model.braden.displayLevel}
                  countdown={model.braden.chipCountdown}
                  countdownUrgent={model.braden.assessment.reapplication.urgency !== 'ok'}
                  note={{
                    title: model.braden.entry.name,
                    recordedDate: model.braden.entry.recordedDate,
                    recordedAt: model.braden.entry.recordedAt,
                    author: model.braden.entry.author,
                    authorRole: model.braden.entry.authorRole,
                    detail: [
                      model.braden.severityLabel,
                      latestApplicationDetail(model.braden.entry, model.braden.application),
                    ]
                      .filter(Boolean)
                      .join(' · '),
                  }}
                />
              )}
              {model.downton && (
                <ScaleChip
                  hue="indigo"
                  icon={Footprints}
                  label="Downton"
                  value={String(model.downton.total)}
                  severity={model.downton.displayLevel}
                  countdown={model.downton.chipCountdown}
                  countdownUrgent={Boolean(
                    model.downton.reapplication && model.downton.reapplication.urgency !== 'ok'
                  )}
                  note={{
                    title: 'Downton',
                    recordedDate: model.downton.entry.recordedDate,
                    recordedAt: model.downton.entry.recordedAt,
                    author: model.downton.entry.author,
                    authorRole: model.downton.entry.authorRole,
                    detail: [
                      model.downton.severityLabel,
                      latestApplicationDetail(model.downton.entry, model.downton.application),
                    ]
                      .filter(Boolean)
                      .join(' · '),
                  }}
                />
              )}
              {model.cudyr && (
                <ScaleChip
                  hue="teal"
                  icon={ClipboardList}
                  label="CUDYR"
                  value={model.cudyr.category}
                  band={model.cudyr.band}
                  note={{
                    title: 'CUDYR (CRD) — categorización',
                    recordedDate: model.cudyr.entry.recordedDate,
                    recordedAt: model.cudyr.entry.recordedAt,
                    author: model.cudyr.entry.author,
                    authorRole: model.cudyr.entry.authorRole,
                    detail: `Turno noche: ${formatDateDDMMYYYY(model.cudyr.entry.recordedDate)}`,
                  }}
                />
              )}
            </button>
          )}
          {cudyrPending && (
            <button
              type="button"
              onClick={e => {
                e.stopPropagation();
                setDetailModal({ open: true, tab: 'CUDYR' });
              }}
              className="flex min-h-6 w-full cursor-pointer flex-wrap items-center justify-between gap-x-1 rounded border border-transparent px-1.5 py-0.5 text-left text-clinical-2xs text-slate-500 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
              data-testid="cudyr-pending-status"
              title={cudyrPending.detail}
              aria-label={`CUDYR ${cudyrPending.label}. ${cudyrPending.detail}. Abrir detalle`}
            >
              <span className="font-semibold">CUDYR</span> <span>{cudyrPending.label}</span>
            </button>
          )}
        </div>
      ) : (
        <div
          className="text-center text-slate-400 text-clinical-2xs select-none"
          title="Sin escalas sincronizadas"
        >
          —
        </div>
      )}

      {detailModal.open && (
        <ClinicalDetailLoadBoundary
          title={`Escalas de enfermería — ${data.patientName}`}
          onClose={() => setDetailModal({ open: false })}
          size="3xl"
        >
          <ScoresDetailModal
            patientName={data.patientName}
            admissionDate={data.admissionDate}
            censusDate={currentDateString}
            clinicalEpisodeId={data.clinicalEpisodeId}
            cudyrPending={cudyrPending}
            importedCudyr={data.evaluationScores?.cudyr}
            initialTab={detailModal.tab}
            model={model}
            onClose={() => setDetailModal({ open: false })}
          />
        </ClinicalDetailLoadBoundary>
      )}
    </td>
  );
};
