import React, { useEffect, useMemo, useState } from 'react';
import { Check, FlaskConical, Puzzle, RotateCcw, ShieldCheck } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useNotification } from '@/context/UIContext';
import { isAdminAppRole } from '@/shared/access/operationalAccessPolicy';
import { Button } from '@/components/ui/base/Button';
import {
  CONSERVATIVE_ELOISA_EXTENSION_POLICY,
  DEFAULT_ELOISA_EXTENSION_POLICY,
  ELOISA_EXTENSION_MODULES,
  pushEloisaExtensionPolicyToBridge,
  readLocalAdminPilotPreference,
  saveEloisaExtensionPolicy,
  subscribeToEloisaExtensionPolicy,
  writeLocalAdminPilotPreference,
  type EloisaExtensionModuleKey,
  type EloisaExtensionPolicy,
  type EloisaExtensionRoleKey,
} from '@/services/storage/eloisaExtensionPolicyService';

const ROLE_COLUMNS: ReadonlyArray<{
  key: EloisaExtensionRoleKey;
  label: string;
  hint: string;
}> = [
  { key: 'medical', label: 'Médico', hint: 'Rol médico verificado' },
  { key: 'nursing', label: 'Enfermería', hint: 'Rol enfermería verificado' },
  { key: 'unknown', label: 'Rol no identificado', hint: 'Perfil conservador' },
];

const policiesEqual = (a: EloisaExtensionPolicy, b: EloisaExtensionPolicy): boolean =>
  ROLE_COLUMNS.every(({ key: role }) =>
    ELOISA_EXTENSION_MODULES.every(({ key: mod }) => a[role][mod] === b[role][mod])
  );

export const EloisaExtensionPolicyPanel: React.FC = () => {
  const { role, authorizedUser } = useAuth();
  const { notify } = useNotification();
  const isAdmin = isAdminAppRole(role);
  const adminUid = authorizedUser?.uid || '';

  const [savedPolicy, setSavedPolicy] = useState<EloisaExtensionPolicy>(
    DEFAULT_ELOISA_EXTENSION_POLICY
  );
  const [draft, setDraft] = useState<EloisaExtensionPolicy>(DEFAULT_ELOISA_EXTENSION_POLICY);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [localAdminPilot, setLocalAdminPilot] = useState<boolean>(() =>
    readLocalAdminPilotPreference()
  );

  useEffect(() => {
    const unsubscribe = subscribeToEloisaExtensionPolicy(policy => {
      setSavedPolicy(policy);
      setDraft(prev => (policiesEqual(prev, savedPolicy) || loading ? policy : prev));
      setLoading(false);
    });
    return unsubscribe;
    // Subscribe once; draft sync keeps unsaved admin edits intact unless clean/initial.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const isDirty = useMemo(() => !policiesEqual(draft, savedPolicy), [draft, savedPolicy]);

  if (!isAdmin) return null;

  const toggleModule = (roleKey: EloisaExtensionRoleKey, moduleKey: EloisaExtensionModuleKey) => {
    setDraft(prev => ({
      ...prev,
      [roleKey]: {
        ...prev[roleKey],
        [moduleKey]: !prev[roleKey][moduleKey],
      },
    }));
  };

  const applyPreset = (preset: 'default' | 'conservative') => {
    const source =
      preset === 'default' ? DEFAULT_ELOISA_EXTENSION_POLICY : CONSERVATIVE_ELOISA_EXTENSION_POLICY;
    setDraft(prev => ({
      ...prev,
      medical: { ...source.medical },
      nursing: { ...source.nursing },
      unknown: { ...source.unknown },
    }));
  };

  const handleSave = async () => {
    if (!adminUid || saving) return;
    setSaving(true);
    try {
      const persisted = await saveEloisaExtensionPolicy(
        {
          medical: draft.medical,
          nursing: draft.nursing,
          unknown: draft.unknown,
          minVersion: draft.minVersion,
        },
        adminUid
      );
      setSavedPolicy(persisted);
      setDraft(persisted);
      pushEloisaExtensionPolicyToBridge(persisted, {
        isAdmin: true,
        adminPilotAllOn: localAdminPilot,
      });
      notify({
        type: 'success',
        title: 'Política de extensión actualizada',
        message: `Revisión v${persisted.revision} publicada para el hospital.`,
      });
    } catch {
      notify({
        type: 'error',
        title: 'No se pudo guardar la política',
        message: 'Verifica tu sesión de administrador y conexión antes de reintentar.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleAdminPilotToggle = () => {
    const next = !localAdminPilot;
    setLocalAdminPilot(next);
    writeLocalAdminPilotPreference(next);
    pushEloisaExtensionPolicyToBridge(savedPolicy, {
      isAdmin: true,
      adminPilotAllOn: next,
    });
    notify({
      type: 'info',
      title: next ? 'Piloto administrador activado' : 'Piloto administrador desactivado',
      message: next
        ? 'Solo en este navegador todos los módulos quedarán activos para tus pruebas.'
        : 'Este navegador aplicará la misma política por rol que el resto del hospital.',
    });
  };

  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-slate-200 bg-white shadow-sm">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="rounded-lg bg-teal-50 p-2 text-teal-700">
              <Puzzle size={16} aria-hidden="true" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-bold text-slate-800">
                  Módulos de la extensión Eloísa por rol
                </h2>
                <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-slate-600">
                  Rev. {savedPolicy.revision}
                </span>
              </div>
              <p className="text-xs text-slate-500">
                Activa o apaga módulos completos por perfil clínico (0-PHI). Un módulo apagado no se
                carga ni interviene Eloísa para esos usuarios.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => applyPreset('default')}
              disabled={saving}
            >
              Estándar por rol
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => applyPreset('conservative')}
              disabled={saving}
            >
              Conservador
            </Button>
            {isDirty && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setDraft(savedPolicy)}
                disabled={saving}
                icon={<RotateCcw size={13} />}
              >
                Deshacer
              </Button>
            )}
            <Button
              variant="primary"
              size="sm"
              onClick={() => void handleSave()}
              disabled={!isDirty || saving || loading}
              icon={<Check size={14} />}
            >
              {saving ? 'Guardando…' : 'Guardar política'}
            </Button>
          </div>
        </header>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50/70">
                <th className="px-5 py-2.5 text-xs font-semibold text-slate-600">Módulo</th>
                {ROLE_COLUMNS.map(col => (
                  <th key={col.key} className="px-4 py-2.5 text-center">
                    <div className="text-xs font-semibold text-slate-700">{col.label}</div>
                    <div className="text-[10px] font-normal text-slate-400">{col.hint}</div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {ELOISA_EXTENSION_MODULES.map(mod => (
                <tr key={mod.key} className="hover:bg-slate-50/50">
                  <td className="px-5 py-3">
                    <p className="text-xs font-semibold text-slate-800">{mod.label}</p>
                    <p className="text-[11px] text-slate-500">{mod.description}</p>
                  </td>
                  {ROLE_COLUMNS.map(col => {
                    const enabled = draft[col.key][mod.key];
                    return (
                      <td key={col.key} className="px-4 py-3 text-center">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={enabled}
                          aria-label={`${mod.label} para ${col.label}`}
                          disabled={loading || saving}
                          onClick={() => toggleModule(col.key, mod.key)}
                          className={`relative inline-flex h-5 w-10 items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 ${
                            enabled ? 'bg-teal-700' : 'bg-slate-300'
                          }`}
                        >
                          <span
                            className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow-sm transition-transform ${
                              enabled ? 'translate-x-5' : 'translate-x-1'
                            }`}
                          />
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <footer className="flex items-start gap-2 border-t border-slate-100 bg-slate-50/60 px-5 py-3 text-[11px] text-slate-600">
          <ShieldCheck size={14} className="mt-0.5 shrink-0 text-teal-700" aria-hidden="true" />
          <p>
            Siempre protegidos y fuera de esta matriz: sincronización con Hospitalizados HHR,
            validación de episodio e identidad, guardas de escritura clínica y el interruptor
            maestro <strong>OFF</strong> (precedencia absoluta).
          </p>
        </footer>
      </section>

      <section className="flex items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white px-5 py-3.5 shadow-sm">
        <div className="flex min-w-0 items-center gap-3">
          <div className="rounded-lg bg-amber-50 p-2 text-amber-700">
            <FlaskConical size={16} aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-semibold text-slate-800">
              Modo piloto administrador en este equipo
            </p>
            <p className="text-[11px] text-slate-500">
              Mantiene activos los 7 módulos solo en este navegador mientras tu sesión admin de HHR
              esté abierta, para probar secciones apagadas para el resto del servicio.
            </p>
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={localAdminPilot}
          aria-label="Activar modo piloto administrador en este equipo"
          onClick={handleAdminPilotToggle}
          className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 ${
            localAdminPilot ? 'bg-amber-600' : 'bg-slate-300'
          }`}
        >
          <span
            className={`inline-block h-4 w-4 rounded-full bg-white shadow-sm transition-transform ${
              localAdminPilot ? 'translate-x-6' : 'translate-x-1'
            }`}
          />
        </button>
      </section>
    </div>
  );
};
