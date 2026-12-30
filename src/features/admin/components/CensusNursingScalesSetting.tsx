import React from 'react';
import { Bandage } from 'lucide-react';
import { useTableConfig } from '@/context/TableConfigContext';
import { saveTableConfig } from '@/services/storage/tableConfigService';
import { useNotification } from '@/context/UIContext';

/**
 * Global census choice, saved in the table configuration that every user already reads; each
 * census receives it through its own subscription.
 */
export const CensusNursingScalesSetting: React.FC = () => {
  const { config, setNursingScalesVisible } = useTableConfig();
  const { notify } = useNotification();
  const [saving, setSaving] = React.useState(false);
  const visible = config.nursingScalesVisible !== false;
  const setVisible = async (nursingScalesVisible: boolean) => {
    if (saving) return;
    setSaving(true);
    try {
      const persist = setNursingScalesVisible
        ? setNursingScalesVisible(nursingScalesVisible)
        : saveTableConfig({ ...config, nursingScalesVisible });
      await persist;
    } catch {
      notify({
        type: 'error',
        title: 'No se guardó el cambio',
        message: 'Revisa la conexión y vuelve a intentarlo.',
      });
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3.5">
      <div className="flex min-w-0 items-center gap-3">
        <div className="rounded-lg bg-slate-100 p-2 text-slate-600">
          <Bandage size={16} aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-slate-800">
            Braden y Downton en el censo diario
          </p>
          <p className="text-xs text-slate-500">
            Para todos los usuarios. Apagado oculta ambas escalas y el botón de escalas por
            reaplicar; CUDYR sigue visible.
          </p>
        </div>
      </div>
      <button
        type="button"
        disabled={saving}
        onClick={() => void setVisible(!visible)}
        className={`relative h-6 w-11 shrink-0 rounded-full transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 disabled:cursor-wait disabled:opacity-60 ${
          visible ? 'bg-teal-700' : 'bg-slate-300'
        }`}
        aria-pressed={visible}
        aria-label="Mostrar Braden y Downton en el censo diario"
      >
        <div
          className={`absolute top-1 h-4 w-4 rounded-full bg-white transition-all ${
            visible ? 'left-6' : 'left-1'
          }`}
        />
      </button>
    </div>
  );
};
