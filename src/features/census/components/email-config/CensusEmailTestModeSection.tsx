import React from 'react';
import { ChevronRight } from 'lucide-react';

interface CensusEmailTestModeSectionProps {
  isAdminUser: boolean;
  testModeEnabled: boolean;
  setTestModeEnabled: (enabled: boolean) => void;
  testRecipient: string;
  setTestRecipient: (value: string) => void;
}

export const CensusEmailTestModeSection: React.FC<CensusEmailTestModeSectionProps> = ({
  isAdminUser,
  testModeEnabled,
  setTestModeEnabled,
  testRecipient,
  setTestRecipient,
}) => {
  if (!isAdminUser) {
    return null;
  }

  return (
    <details
      open={testModeEnabled || undefined}
      className="group rounded-lg border border-slate-200 bg-slate-50/60"
    >
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-xs font-semibold text-slate-600 hover:text-slate-900 [&::-webkit-details-marker]:hidden">
        <span className="flex items-center gap-1.5">
          <ChevronRight
            size={13}
            aria-hidden="true"
            className="text-slate-400 transition-transform group-open:rotate-90"
          />
          Modo Prueba
        </span>
        {testModeEnabled && (
          <span className="rounded-full bg-teal-100 px-2 py-0.5 text-[10px] font-semibold text-teal-800">
            Activo
          </span>
        )}
      </summary>
      <div className="space-y-2 border-t border-slate-200/80 px-3 py-2.5">
        <div className="flex items-center justify-between gap-3">
          <p className="text-[11px] text-slate-500">Enviar solo a una cuenta de validación.</p>
          <label className="relative inline-flex shrink-0 cursor-pointer items-center">
            <input
              type="checkbox"
              aria-label="Activar modo prueba"
              checked={testModeEnabled}
              onChange={event => setTestModeEnabled(event.target.checked)}
              className="sr-only peer"
            />
            <div className="h-4 w-8 rounded-full bg-slate-200 peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-teal-700 peer-checked:bg-teal-700 after:absolute after:left-[2px] after:top-[2px] after:h-3 after:w-3 after:rounded-full after:border after:border-slate-300 after:bg-white after:transition-transform after:content-[''] peer-checked:after:translate-x-4 peer-checked:after:border-white" />
          </label>
        </div>
        {testModeEnabled && (
          <input
            type="email"
            placeholder="correo.prueba@hospital.cl"
            value={testRecipient}
            onChange={event => setTestRecipient(event.target.value)}
            className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20"
          />
        )}
      </div>
    </details>
  );
};
