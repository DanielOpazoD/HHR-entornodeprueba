import React, { useMemo, useState } from 'react';
import clsx from 'clsx';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import { ListChecks, RotateCcw } from 'lucide-react';
import { SCORE_DEFINITIONS } from '../../domain/scoreDefinitions';
import { filterVisibleClinicalScores, type ClinicalScoreId } from '../../domain/libraryVisibility';
import { evaluateScore, type ScoreAnswers, type ScoreItem } from '../../domain/scoreEngine';
import { TONE_BADGE_CLASSES, formatClinicalNumber } from '../../controllers/libraryPresentation';
import { ToolFrame, type ToolComponentProps } from './ToolFrame';

const NO_HIDDEN_SCORES: ReadonlyArray<ClinicalScoreId> = [];

const ScoreItemRow: React.FC<{
  scoreId: string;
  item: ScoreItem;
  answer: boolean | string | undefined;
  onAnswer: (itemId: string, value: boolean | string) => void;
}> = ({ scoreId, item, answer, onAnswer }) => {
  if (item.kind === 'boolean') {
    return (
      <label className="flex cursor-pointer items-start gap-2.5 border-b border-slate-100 px-3 py-2 last:border-b-0 hover:bg-slate-50">
        <input
          type="checkbox"
          checked={answer === true}
          onChange={event => onAnswer(item.id, event.target.checked)}
          className="mt-0.5 size-4 shrink-0 accent-medical-600"
        />
        <span className="flex-1 text-[12px] leading-snug text-slate-700">
          {item.label}
          {item.help && <span className="mt-0.5 block text-xs text-slate-400">{item.help}</span>}
        </span>
        <span className="text-xs font-bold tabular-nums text-slate-500">
          +{formatClinicalNumber(item.points)}
        </span>
      </label>
    );
  }
  const groupName = `${scoreId}-${item.id}`;
  return (
    <fieldset className="border-b border-slate-100 px-3 py-2 last:border-b-0">
      <legend className="text-[12px] font-semibold text-slate-700">{item.label}</legend>
      {item.help && <p className="text-xs text-slate-400">{item.help}</p>}
      <div className="mt-1 space-y-0.5">
        {item.options.map(option => (
          <label
            key={option.value}
            className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-[12px] text-slate-700 hover:bg-slate-50"
          >
            <input
              type="radio"
              name={groupName}
              value={option.value}
              checked={answer === option.value}
              onChange={() => onAnswer(item.id, option.value)}
              className="size-3.5 accent-medical-600"
            />
            <span className="flex-1">{option.label}</span>
            <span className="text-xs font-bold tabular-nums text-slate-500">{option.points}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
};

export const ScoresTool: React.FC<ToolComponentProps> = ({
  onBack,
  onClose,
  backLabel,
  closeLabel,
  hiddenScoreIds = NO_HIDDEN_SCORES,
}) => {
  const visibleScores = useMemo(
    () =>
      filterVisibleClinicalScores(SCORE_DEFINITIONS, {
        hiddenEntryIds: [],
        hiddenScoreIds,
      }),
    [hiddenScoreIds]
  );
  const [selectedId, setSelectedId] = useState<string | null>(() => visibleScores[0]?.id ?? null);
  const [hasInteracted, setHasInteracted] = useState(false);
  const [answersById, setAnswersById] = useState<Record<string, ScoreAnswers>>({});

  const selectedVisible = selectedId
    ? visibleScores.find(score => score.id === selectedId)
    : undefined;
  const activeScoreWasHidden = Boolean(
    selectedId && !selectedVisible && hasInteracted && visibleScores.length > 0
  );
  const definition = activeScoreWasHidden ? undefined : (selectedVisible ?? visibleScores[0]);
  const answers = definition ? (answersById[definition.id] ?? {}) : {};
  const evaluation = definition ? evaluateScore(definition, answers) : null;
  const band = evaluation?.band ?? null;

  const selectScore = (nextId: string): void => {
    setHasInteracted(true);
    setSelectedId(nextId);
    if (activeScoreWasHidden && selectedId) {
      setAnswersById(previous => {
        if (!(selectedId in previous)) return previous;
        const next = { ...previous };
        delete next[selectedId];
        return next;
      });
    }
  };

  const setAnswer = (itemId: string, value: boolean | string): void => {
    if (!definition) return;
    setHasInteracted(true);
    setSelectedId(definition.id);
    setAnswersById(previous => ({
      ...previous,
      [definition.id]: { ...(previous[definition.id] ?? {}), [itemId]: value },
    }));
  };
  const reset = (): void => {
    if (!definition) return;
    setAnswersById(previous => ({ ...previous, [definition.id]: {} }));
  };

  return (
    <ToolFrame
      title="Scores clínicos"
      icon={<ListChecks size={16} aria-hidden="true" />}
      onBack={onBack}
      onClose={onClose}
      backLabel={backLabel}
      closeLabel={closeLabel}
      reference={definition?.reference ?? null}
      testId="library-tool-scores"
    >
      {visibleScores.length === 0 ? (
        <div
          role="status"
          className="rounded-lg border border-dashed border-slate-200 bg-white px-4 py-6 text-center"
        >
          <p className="text-[13px] font-medium text-slate-700">
            No hay scores clínicos habilitados por administración.
          </p>
          <button
            type="button"
            onClick={onBack}
            className={buttonClassName('outline', 'sm', 'mt-3')}
          >
            {backLabel ?? 'Volver'}
          </button>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap gap-1" role="group" aria-label="Score">
            {visibleScores.map(item => (
              <button
                key={item.id}
                type="button"
                aria-pressed={item.id === definition?.id}
                onClick={() => selectScore(item.id)}
                className={clsx(
                  'rounded-full border px-2.5 py-1 text-xs font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-medical-600',
                  item.id === definition?.id
                    ? 'border-medical-600 bg-medical-600 text-white'
                    : 'border-slate-200 bg-white text-slate-600 hover:border-medical-300 hover:text-medical-700'
                )}
              >
                {item.shortName}
              </button>
            ))}
          </div>

          {activeScoreWasHidden || !definition || !evaluation ? (
            <div
              role="status"
              data-testid="score-hidden-notice"
              className="mt-3 rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-3 text-xs leading-relaxed text-amber-900"
            >
              El score seleccionado fue ocultado por administración. Selecciona otro score
              disponible arriba para continuar.
            </div>
          ) : (
            <>
              <div className="mt-3 flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h4 className="text-[13px] font-bold text-slate-800">{definition.name}</h4>
                  <p className="mt-0.5 text-xs leading-snug text-slate-500">{definition.purpose}</p>
                </div>
                <button
                  type="button"
                  onClick={reset}
                  className={buttonClassName('secondary', 'xs', 'shrink-0')}
                >
                  <RotateCcw size={12} aria-hidden="true" />
                  Limpiar
                </button>
              </div>

              <div className="mt-2 overflow-hidden rounded-lg border border-slate-200 bg-white">
                {definition.items.map(item => (
                  <ScoreItemRow
                    key={item.id}
                    scoreId={definition.id}
                    item={item}
                    answer={answers[item.id]}
                    onAnswer={setAnswer}
                  />
                ))}
              </div>

              <div
                role="status"
                aria-live="polite"
                data-testid="score-result"
                data-band={band?.label ?? ''}
                className={clsx(
                  'mt-3 rounded-lg border p-3',
                  band ? TONE_BADGE_CLASSES[band.tone] : 'border-slate-200 bg-white text-slate-700'
                )}
              >
                <div className="flex items-baseline justify-between gap-2">
                  <p className="text-xs font-semibold uppercase tracking-wide opacity-70">
                    {definition.shortName}
                  </p>
                  {!definition.hideTotal && (
                    <p className="text-2xl font-bold tabular-nums">
                      {formatClinicalNumber(evaluation.total)}
                      <span className="text-xs font-semibold opacity-60">
                        {' '}
                        / {formatClinicalNumber(evaluation.maxTotal)}
                      </span>
                    </p>
                  )}
                </div>
                {band ? (
                  <>
                    <p className="text-[13px] font-bold">{band.label}</p>
                    <p className="mt-0.5 text-xs leading-snug">{band.detail}</p>
                  </>
                ) : (
                  <p className="text-xs">
                    {evaluation.missingItemIds.length}{' '}
                    {evaluation.missingItemIds.length === 1 ? 'ítem pendiente' : 'ítems pendientes'}
                  </p>
                )}
              </div>

              {definition.notes && definition.notes.length > 0 && (
                <ul className="mt-2 space-y-1 text-xs text-slate-500">
                  {definition.notes.map(note => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>
              )}
            </>
          )}
        </>
      )}
    </ToolFrame>
  );
};
