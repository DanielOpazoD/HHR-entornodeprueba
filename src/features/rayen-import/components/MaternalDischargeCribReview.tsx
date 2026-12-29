import React from 'react';
import {
  formatClinicalInstantISO,
  formatClinicalLocalDateTime,
  resolveClinicalWallClockInstants,
} from '@/shared/census/neonatalHospitalizationPolicy';
import { readClinicalTimestamp } from '@/utils/clinicalTimeZone';
import { useChangedOnRender } from '@/hooks/useChangedOnRender';
import type {
  MaternalDischargeCribAction,
  MaternalDischargeWithActiveCribResolution,
  MaternalDischargeWithActiveCribReview,
} from '../contracts/maternalDischargeCribReview';
import { SYNC_TONE, SYNC_TONE_ICON } from './syncTone';

const DecisionIcon = SYNC_TONE_ICON.action;

interface MaternalDischargeCribReviewProps {
  reviews: readonly MaternalDischargeWithActiveCribReview[];
  choices: readonly MaternalDischargeWithActiveCribResolution[];
  onChange: (choices: MaternalDischargeWithActiveCribResolution[]) => void;
}

const ACTION_OPTIONS: ReadonlyArray<{
  action: MaternalDischargeCribAction;
  label: string;
  description: string;
}> = [
  {
    action: 'hospitalize-rn',
    label: 'Sí, hospitalizar RN (cama MQ)',
    description:
      'Confirma el alta independiente de la madre, pasa al RN a cama médico-quirúrgica y activa recordatorio para Gestión de Camas.',
  },
  {
    action: 'await-joint-discharge',
    label: 'Esperan alta conjunta',
    description:
      'Mantiene temporalmente a madre y RN en el censo con aviso visible mientras esperan egresar juntos.',
  },
  {
    action: 'both-discharged',
    label: 'Ambos ya egresaron',
    description:
      'Registra el alta materna y el egreso individual de la cuna RN en el mismo movimiento.',
  },
  {
    action: 'defer',
    label: 'Revisar después',
    description:
      'No modifica esta cama ni su cuna RN ahora; el resto de la sincronización se aplica normalmente.',
  },
];

export const MaternalDischargeCribReview: React.FC<MaternalDischargeCribReviewProps> = ({
  reviews,
  choices,
  onChange,
}) => {
  const [timeModes, setTimeModes] = React.useState<Record<string, 'now' | 'custom'>>({});
  const [localTimes, setLocalTimes] = React.useState<Record<string, string>>({});
  const reviewKey = reviews.map(r => `${r.reviewId}:${r.newbornEpisodeId}`).join('|');
  if (useChangedOnRender([reviewKey])) {
    setTimeModes({});
    setLocalTimes({});
  }

  if (reviews.length === 0) return null;

  const updateChoice = (nextChoice: MaternalDischargeWithActiveCribResolution) => {
    onChange([...choices.filter(c => c.reviewId !== nextChoice.reviewId), nextChoice]);
  };

  return (
    <section
      className={`mt-4 rounded-lg p-3 ${SYNC_TONE.action.surface}`}
      aria-label="Alta materna con cuna RN activa"
      data-testid="maternal-discharge-crib-review"
    >
      <h4 className="flex items-center gap-1.5 text-sm font-semibold text-slate-800">
        <DecisionIcon size={16} className={SYNC_TONE.action.icon} aria-hidden="true" />
        Madre con alta administrativa y RN aún en cuna
      </h4>
      <p className="mt-1 text-xs text-slate-600">
        Confirma el estado real de la cuna RN antes de aplicar el alta materna. Ninguna opción viene
        preseleccionada.
      </p>

      {reviews.map(review => {
        const choice = choices.find(c => c.reviewId === review.reviewId);
        const mode = timeModes[review.reviewId] ?? 'now';
        const selectedStamp = choice?.effectiveAt
          ? readClinicalTimestamp(choice.effectiveAt)
          : undefined;
        const localTime =
          localTimes[review.reviewId] ??
          (selectedStamp
            ? `${selectedStamp.iso}T${selectedStamp.hhmm}`
            : formatClinicalLocalDateTime());
        const dstCandidates = mode === 'custom' ? resolveClinicalWallClockInstants(localTime) : [];

        return (
          <div
            key={review.reviewId}
            data-testid={`maternal-discharge-review-${review.motherBedId}`}
            className="mt-3 space-y-2.5 rounded-md border border-slate-200 bg-white p-3"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-xs font-semibold text-slate-800">
                <span className="mr-1.5 rounded bg-slate-100 px-1.5 py-0.5 tabular-nums text-slate-700">
                  {review.motherBedId}
                </span>
                {review.motherName}
              </p>
              <span className={`text-[11px] font-medium ${SYNC_TONE.review.text}`}>
                Cuna activa: {review.newbornName}
              </span>
            </div>

            <p className="text-[11px] text-slate-600">
              {review.isLocalOnlyCrib
                ? 'Esta cuna solo existe en HHR (sin episodio en Eloísa): confirma si el RN egresó con su madre o queda hospitalizado.'
                : review.newbornHasMedicalEpicrisis && review.newbornHasNursingEpicrisis
                  ? 'El RN ya registra epicrisis médica y de enfermería en Eloísa, pero aún sin alta administrativa.'
                  : review.newbornHasMedicalEpicrisis
                    ? 'El RN registra epicrisis médica, pero aún sin alta de enfermería ni administrativa.'
                    : 'El RN aún no registra epicrisis de alta en Eloísa.'}
            </p>

            <div
              className="grid grid-cols-1 gap-1.5 sm:grid-cols-2"
              role="radiogroup"
              aria-label={`Decisión para ${review.motherName}`}
            >
              {ACTION_OPTIONS.map(option => {
                const selected = choice?.action === option.action;
                return (
                  <button
                    key={option.action}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => {
                      if (option.action === 'hospitalize-rn') {
                        const effectiveAt =
                          mode === 'now'
                            ? formatClinicalInstantISO(new Date())
                            : dstCandidates.length === 1
                              ? dstCandidates[0]
                              : undefined;
                        updateChoice({
                          reviewId: review.reviewId,
                          action: 'hospitalize-rn',
                          targetBedId: choice?.targetBedId || review.suggestedTargetBedId,
                          effectiveAt,
                        });
                        return;
                      }
                      updateChoice({ reviewId: review.reviewId, action: option.action });
                    }}
                    className={`rounded-md border px-2.5 py-2 text-left transition-colors ${
                      selected
                        ? 'border-teal-600 bg-teal-50/70 ring-1 ring-teal-600'
                        : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    <span className="block text-xs font-semibold text-slate-800">
                      {option.label}
                    </span>
                    <span className="mt-0.5 block text-[11px] leading-snug text-slate-600">
                      {option.description}
                    </span>
                  </button>
                );
              })}
            </div>

            {choice?.action === 'hospitalize-rn' && (
              <div className="space-y-2 border-t border-slate-100 pt-2.5">
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-slate-600">
                      Cama médico-quirúrgica para el RN
                    </span>
                    <select
                      aria-label={`Cama médico-quirúrgica para ${review.newbornName}`}
                      value={choice.targetBedId || review.suggestedTargetBedId}
                      onChange={event =>
                        updateChoice({
                          ...choice,
                          targetBedId: event.target.value,
                        })
                      }
                      className="h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-800 focus:border-teal-600 focus:outline-none focus:ring-1 focus:ring-teal-600"
                    >
                      {review.availableBeds.map(bedId => (
                        <option key={bedId} value={bedId}>
                          {bedId}
                          {bedId === review.motherBedId ? ' (cama actual de la madre)' : ''}
                        </option>
                      ))}
                    </select>
                  </label>

                  <div className="space-y-1">
                    <span className="block text-[11px] font-medium text-slate-600">
                      Inicio hospitalización (hora isla)
                    </span>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setTimeModes(prev => ({ ...prev, [review.reviewId]: 'now' }));
                          updateChoice({
                            ...choice,
                            effectiveAt: formatClinicalInstantISO(new Date()),
                          });
                        }}
                        className={`h-8 flex-1 rounded-md border px-2 text-xs font-medium ${
                          mode === 'now'
                            ? 'border-teal-600 bg-teal-50 text-teal-800'
                            : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        Desde ahora
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setTimeModes(prev => ({ ...prev, [review.reviewId]: 'custom' }));
                          const nextLocal =
                            localTimes[review.reviewId] ?? formatClinicalLocalDateTime();
                          setLocalTimes(prev => ({ ...prev, [review.reviewId]: nextLocal }));
                          const candidates = resolveClinicalWallClockInstants(nextLocal);
                          updateChoice({
                            ...choice,
                            effectiveAt: candidates.length === 1 ? candidates[0] : undefined,
                          });
                        }}
                        className={`h-8 flex-1 rounded-md border px-2 text-xs font-medium ${
                          mode === 'custom'
                            ? 'border-teal-600 bg-teal-50 text-teal-800'
                            : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        Otra hora
                      </button>
                    </div>
                  </div>
                </div>

                {mode === 'custom' && (
                  <div className="space-y-1.5">
                    <input
                      type="datetime-local"
                      aria-label={`Hora efectiva de hospitalización para ${review.newbornName}`}
                      value={localTime}
                      onChange={event => {
                        const value = event.target.value;
                        setLocalTimes(prev => ({ ...prev, [review.reviewId]: value }));
                        const candidates = resolveClinicalWallClockInstants(value);
                        updateChoice({
                          ...choice,
                          effectiveAt: candidates.length === 1 ? candidates[0] : undefined,
                        });
                      }}
                      className="h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-xs tabular-nums text-slate-800 focus:border-teal-600 focus:outline-none focus:ring-1 focus:ring-teal-600"
                    />
                    {dstCandidates.length > 1 && (
                      <div className="flex flex-wrap gap-1.5">
                        {dstCandidates.map(iso => (
                          <button
                            key={iso}
                            type="button"
                            onClick={() => updateChoice({ ...choice, effectiveAt: iso })}
                            className={`rounded border px-2 py-0.5 text-[11px] tabular-nums ${
                              choice.effectiveAt === iso
                                ? 'border-teal-600 bg-teal-50 font-semibold text-teal-800'
                                : 'border-slate-200 bg-white text-slate-600'
                            }`}
                          >
                            {iso}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
};
