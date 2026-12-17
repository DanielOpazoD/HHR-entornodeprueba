import React from 'react';
import type { BedOccupancyCollision } from '../contracts/censusImportDiff';
import { SYNC_TONE, SYNC_TONE_ICON } from './syncTone';
import type { CollisionDraft } from './rayenImportUpdatePresentation';

const DecisionIcon = SYNC_TONE_ICON.action;

interface EquivalentBedCollisionReviewProps {
  collisions: BedOccupancyCollision[];
  reservedTargetBedIds?: string[];
  drafts: Record<string, CollisionDraft>;
  onChange: (drafts: Record<string, CollisionDraft>) => void;
}

export const EquivalentBedCollisionReview: React.FC<EquivalentBedCollisionReviewProps> = ({
  collisions,
  reservedTargetBedIds = [],
  drafts,
  onChange,
}) => {
  const updateDraft = (
    collisionId: string,
    current: CollisionDraft,
    change: Partial<CollisionDraft>
  ): void => {
    onChange({ ...drafts, [collisionId]: { ...current, ...change } });
  };

  const reserved = new Set(reservedTargetBedIds);
  const chosen = new Map<string, string | null>();
  for (const [id, { action, targetBedId }] of Object.entries(drafts)) {
    if (action === 'move' && targetBedId)
      chosen.set(targetBedId, chosen.has(targetBedId) ? null : id);
  }
  return collisions.map(collision => {
    const draft = drafts[collision.id] ?? {
      selectedEpisodeId: '',
      action: '',
      targetBedId: '',
    };
    const other = collision.candidates.find(
      candidate => candidate.clinicalEpisodeId !== draft.selectedEpisodeId
    );
    const availableTargetBedIds = collision.availableAlternativeBedIds.filter(
      id => !reserved.has(id) && (!chosen.has(id) || chosen.get(id) === collision.id)
    );
    return (
      <div
        key={collision.id}
        className={`mt-4 rounded-lg p-4 ${SYNC_TONE.action.surface}`}
        data-testid="equivalent-bed-collision-review"
      >
        <h4 className="flex items-center gap-1.5 text-sm font-semibold">
          <DecisionIcon size={16} className={SYNC_TONE.action.icon} aria-hidden="true" />
          Ocupación simultánea CMA {collision.bedId} / {collision.bedId}
        </h4>
        <p className="mt-1 text-xs leading-relaxed text-slate-700">
          Rayen informa dos episodios para la única cama {collision.bedId} de HHR. Decide quién
          queda antes de confirmar; la decisión es manual y se aplicará como una sola operación.
        </p>
        <fieldset className="mt-3 space-y-2">
          <legend className="text-sm font-medium text-slate-800">
            ¿Quién queda en {collision.bedId}?
          </legend>
          {collision.candidates.map(candidate => (
            <label
              key={candidate.clinicalEpisodeId}
              className="flex items-start gap-2 text-sm text-slate-800"
            >
              <input
                type="radio"
                name={`keeper-${collision.id}`}
                checked={draft.selectedEpisodeId === candidate.clinicalEpisodeId}
                onChange={() =>
                  updateDraft(collision.id, draft, {
                    selectedEpisodeId: candidate.clinicalEpisodeId,
                    action: '',
                    targetBedId: '',
                  })
                }
              />
              <span>
                <strong>{candidate.patient.patientName}</strong> ·{' '}
                {candidate.sourceKind === 'cma'
                  ? `CMA ${collision.bedId}`
                  : `${collision.bedId} médico-quirúrgica`}
                {candidate.currentBedId ? ` · actualmente en ${candidate.currentBedId}` : ''}
              </span>
            </label>
          ))}
        </fieldset>
        {draft.selectedEpisodeId && other && (
          <div className="mt-3">
            <label className="block text-sm font-medium text-slate-800">
              ¿Qué ocurrirá con {other.patient.patientName}?
              <select
                aria-label={`Acción para ${other.patient.patientName}`}
                value={draft.action}
                onChange={event =>
                  updateDraft(collision.id, draft, {
                    action: event.target.value as CollisionDraft['action'],
                    targetBedId: '',
                  })
                }
                className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2"
              >
                <option value="">Seleccionar acción…</option>
                <option value="discharge">Alta</option>
                <option value="transfer">Traslado a otro hospital</option>
                <option value="remove">Eliminar del censo sin movimiento</option>
                <option value="move">Mover a otra cama médico-quirúrgica</option>
              </select>
            </label>
            {draft.action === 'move' && (
              <label className="mt-2 block text-sm font-medium text-slate-800">
                Cama destino
                <select
                  aria-label={`Cama destino para ${other.patient.patientName}`}
                  value={draft.targetBedId}
                  onChange={event =>
                    updateDraft(collision.id, draft, {
                      targetBedId: event.target.value,
                    })
                  }
                  className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2"
                >
                  <option value="">Seleccionar cama disponible…</option>
                  {availableTargetBedIds.map(bedId => (
                    <option key={bedId} value={bedId}>
                      {bedId}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        )}
      </div>
    );
  });
};
