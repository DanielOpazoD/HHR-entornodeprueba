import React, { useEffect, useMemo, useState } from 'react';
import { Check, ExternalLink, RotateCcw, ToggleRight } from 'lucide-react';
import clsx from 'clsx';
import { useAuth } from '@/context/AuthContext';
import { useNotification } from '@/context/UIContext';
import { Button } from '@/components/ui/base/Button';
import { isAdminAppRole } from '@/shared/access/operationalAccessPolicy';
import {
  ACTIVE_FEATURES_CATALOG,
  DEFAULT_ACTIVE_FEATURE_STAGES,
  areActiveFeatureStagesEqual,
  isActiveFeatureEnabledForRole,
  type ActiveFeatureKey,
  type ActiveFeatureStage,
  type ActiveFeatureStages,
} from '@/shared/access/activeFeaturesPolicy';
import { getActiveFeaturesPolicySnapshot } from '@/services/storage/activeFeaturesStore';
import {
  ActiveFeaturesConflictError,
  saveActiveFeaturesPolicy,
  subscribeToActiveFeaturesPolicy,
} from '@/services/storage/activeFeaturesPolicyService';

const STAGE_OPTIONS: ReadonlyArray<{
  value: ActiveFeatureStage;
  label: string;
  activeClass: string;
}> = [
  {
    value: 'hidden',
    label: 'Oculta',
    activeClass: 'bg-slate-700 text-white shadow-xs',
  },
  {
    value: 'admin',
    label: 'Solo admin',
    activeClass: 'bg-amber-600 text-white shadow-xs',
  },
  {
    value: 'active',
    label: 'Activa',
    activeClass: 'bg-teal-700 text-white shadow-xs',
  },
];

export const ActiveFeaturesPanel: React.FC = () => {
  const { role, authorizedUser } = useAuth();
  const { notify } = useNotification();
  const isAdmin = isAdminAppRole(role);
  const adminUid = authorizedUser?.uid || '';

  const [panelState, setPanelState] = useState(() => {
    const initial = getActiveFeaturesPolicySnapshot();
    return {
      savedPolicy: initial,
      draft: { ...initial.features },
      draftBaseRevision: initial.revision,
    };
  });
  const [saving, setSaving] = useState(false);

  const { savedPolicy, draft, draftBaseRevision } = panelState;

  useEffect(() => {
    const unsubscribe = subscribeToActiveFeaturesPolicy(policy => {
      setPanelState(prev => {
        const wasClean = areActiveFeatureStagesEqual(prev.draft, prev.savedPolicy.features);
        const matchesIncoming = areActiveFeatureStagesEqual(prev.draft, policy.features);
        if (wasClean || matchesIncoming) {
          return {
            savedPolicy: policy,
            draft: { ...policy.features },
            draftBaseRevision: policy.revision,
          };
        }
        return {
          ...prev,
          savedPolicy: policy,
        };
      });
    });
    return unsubscribe;
  }, []);

  const isDirty = useMemo(
    () => !areActiveFeatureStagesEqual(draft, savedPolicy.features),
    [draft, savedPolicy.features]
  );

  const isDefaultDraft = useMemo(
    () => areActiveFeatureStagesEqual(draft, DEFAULT_ACTIVE_FEATURE_STAGES),
    [draft]
  );

  if (!isAdmin) return null;

  const updateDraft = (updater: (current: ActiveFeatureStages) => ActiveFeatureStages) => {
    setPanelState(prev => {
      const nextDraft = updater(prev.draft);
      const matchesSaved = areActiveFeatureStagesEqual(nextDraft, prev.savedPolicy.features);
      return {
        ...prev,
        draft: nextDraft,
        draftBaseRevision: matchesSaved ? prev.savedPolicy.revision : prev.draftBaseRevision,
      };
    });
  };

  const setStage = (key: ActiveFeatureKey, stage: ActiveFeatureStage) => {
    updateDraft(prev => ({ ...prev, [key]: stage }));
  };

  const handleSave = async () => {
    if (!adminUid || saving) return;
    setSaving(true);
    try {
      const persisted = await saveActiveFeaturesPolicy(draft, adminUid, draftBaseRevision);
      setPanelState({
        savedPolicy: persisted,
        draft: { ...persisted.features },
        draftBaseRevision: persisted.revision,
      });
      notify({
        type: 'success',
        title: 'Funciones activas actualizadas',
        message: `Revisión v${persisted.revision} publicada para el hospital.`,
      });
    } catch (error) {
      if (error instanceof ActiveFeaturesConflictError) {
        const latest = getActiveFeaturesPolicySnapshot();
        setPanelState({
          savedPolicy: latest,
          draft: { ...latest.features },
          draftBaseRevision: latest.revision,
        });
        notify({
          type: 'warning',
          title: 'Configuración modificada en otra sesión',
          message: 'Se cargó la última revisión publicada. Vuelve a revisar antes de guardar.',
        });
      } else {
        notify({
          type: 'error',
          title: 'No se pudo guardar la configuración',
          message: 'Verifica tu sesión de administrador y conexión antes de reintentar.',
        });
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="space-y-4">
      <div className="rounded-xl border border-slate-200/90 bg-white shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <span className="flex size-8 items-center justify-center rounded-lg bg-teal-50 text-teal-700">
              <ToggleRight size={17} aria-hidden="true" />
            </span>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-slate-900">Funciones activas</h2>
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                  v{savedPolicy.revision}
                </span>
              </div>
              <p className="text-xs text-slate-500">
                Controla qué módulos permanecen ocultos, en prueba solo para administración o
                activos para el equipo.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={saving || isDefaultDraft}
              onClick={() => updateDraft(() => ({ ...DEFAULT_ACTIVE_FEATURE_STAGES }))}
            >
              <RotateCcw size={13} className="mr-1.5" aria-hidden="true" />
              Por defecto
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={!isDirty || saving || !adminUid}
              onClick={() => void handleSave()}
            >
              <Check size={14} className="mr-1.5" aria-hidden="true" />
              {saving ? 'Guardando…' : 'Publicar cambios'}
            </Button>
          </div>
        </div>

        <ul className="divide-y divide-slate-100">
          {ACTIVE_FEATURES_CATALOG.map(feature => {
            const currentStage = draft[feature.key];
            const liveEnabledForAdmin = isActiveFeatureEnabledForRole(
              savedPolicy,
              feature.key,
              role
            );

            return (
              <li
                key={feature.key}
                className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-slate-900">{feature.label}</span>
                    {savedPolicy.features[feature.key] !== currentStage && (
                      <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">
                        Sin publicar
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500">{feature.description}</p>
                  {feature.links && liveEnabledForAdmin && (
                    <div className="flex flex-wrap items-center gap-3 pt-0.5">
                      {feature.links.map(link => (
                        <a
                          key={link.href}
                          href={link.href}
                          className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:text-teal-800 hover:underline"
                        >
                          {link.label}
                          <ExternalLink size={11} aria-hidden="true" />
                        </a>
                      ))}
                    </div>
                  )}
                </div>

                <div
                  role="radiogroup"
                  aria-label={`Estado de ${feature.label}`}
                  className="inline-flex shrink-0 rounded-lg border border-slate-200 bg-slate-50 p-0.5"
                >
                  {STAGE_OPTIONS.map(option => {
                    const selected = currentStage === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        disabled={saving}
                        onClick={() => setStage(feature.key, option.value)}
                        className={clsx(
                          'rounded-md px-2.5 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60',
                          selected ? option.activeClass : 'text-slate-600 hover:text-slate-900'
                        )}
                      >
                        {option.label}
                      </button>
                    );
                  })}
                </div>
              </li>
            );
          })}
        </ul>
      </div>

      <p className="px-1 text-[11px] text-slate-400">
        Prototipos externos con despliegue independiente (fuera de esta aplicación):{' '}
        <span className="font-mono text-slate-500">apps/horas-extras</span>.
      </p>
    </section>
  );
};
