import React from 'react';
import { useTableConfig } from '@/context/TableConfigContext';
import { saveTableConfig } from '@/services/storage/tableConfigService';
import type { CensusSwitch } from '@/services/storage/tableConfigDefaults';
import { useNotification } from '@/context/UIContext';

interface CensusSwitchSettingProps {
  switchKey: CensusSwitch;
  icon: React.ReactNode;
  title: string;
  description: string;
  /** Accessible name of the switch. */
  label: string;
}

/**
 * Global census choice, saved in the table configuration that every user already reads; each
 * census receives it through its own subscription.
 */
export const CensusSwitchSetting: React.FC<CensusSwitchSettingProps> = ({
  switchKey,
  icon,
  title,
  description,
  label,
}) => {
  const { config, setCensusSetting } = useTableConfig();
  const { notify } = useNotification();
  const [saving, setSaving] = React.useState(false);
  const visible = config[switchKey] !== false;
  const setVisible = async (next: boolean) => {
    if (saving) return;
    setSaving(true);
    try {
      await (setCensusSetting
        ? setCensusSetting(switchKey, next)
        : saveTableConfig({ ...config, [switchKey]: next }));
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
        <div className="rounded-lg bg-slate-100 p-2 text-slate-600">{icon}</div>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-slate-800">{title}</p>
          <p className="text-xs text-slate-500">{description}</p>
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
        aria-label={label}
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
