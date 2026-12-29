import React, { useRef, useState } from 'react';
import { Printer, Loader2 } from 'lucide-react';
import { requestClinicalAction } from '@/features/rayen-import/clinical-panel';

export const ClinicalPanelPrescriptionButton: React.FC<{ clinicalEpisodeId: string }> = ({
  clinicalEpisodeId,
}) => {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const print = async (): Promise<void> => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await requestClinicalAction(clinicalEpisodeId, 'prescription');
      if (!result.ok || !result.opened) setError(result.error || 'No se pudo abrir la receta.');
    } catch {
      setError('No se pudo abrir la receta.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  return (
    <>
      <button
        type="button"
        onClick={() => void print()}
        disabled={busy}
        aria-label="Imprimir receta vigente"
        title="Abrir receta completa vigente para imprimir o guardar en PDF"
        className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-200/90 bg-slate-50/80 px-2 py-0.5 text-xs font-medium text-teal-800 transition-colors hover:border-teal-300 hover:bg-teal-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 disabled:cursor-wait disabled:opacity-50"
      >
        {busy ? (
          <Loader2 size={12} className="animate-spin" aria-hidden="true" />
        ) : (
          <Printer size={12} aria-hidden="true" />
        )}
        <span>Receta vigente</span>
      </button>
      {error && (
        <p role="alert" className="basis-full text-xs text-amber-700">
          {error}
        </p>
      )}
    </>
  );
};
