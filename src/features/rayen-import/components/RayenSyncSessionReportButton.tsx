import React from 'react';
import { Copy } from 'lucide-react';
import type { RayenSyncEvent } from '@/types/domain/rayenSync';
import { writeClipboardText } from '@/shared/runtime/browserClipboardRuntime';
import { buildRayenSyncDiagnosticReport } from '../domain/rayenSyncDiagnosticReport';

export const RayenSyncSessionReportButton: React.FC<{ history: RayenSyncEvent[] }> = ({
  history,
}) => {
  const [state, setState] = React.useState<'idle' | 'copied' | 'failed'>('idle');
  const copy = async () => {
    try {
      await writeClipboardText(JSON.stringify(buildRayenSyncDiagnosticReport(history), null, 2));
      setState('copied');
    } catch {
      setState('failed');
    }
  };
  return (
    <div className="sticky bottom-0 flex items-center justify-between gap-2 border-t border-slate-200 bg-white py-2 text-[11px] text-slate-500">
      <button
        type="button"
        onClick={() => void copy()}
        aria-label="Copiar informe de sincronización"
        title="Incluye pacientes, documentos y detalle de las incidencias"
        className="order-last inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium text-teal-800 hover:bg-teal-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-600"
      >
        <Copy size={13} aria-hidden="true" /> Copiar resumen
      </button>
      <span role="status">
        {state === 'copied'
          ? 'Resumen copiado'
          : state === 'failed'
            ? 'El resumen todavía no se copió. Vuelve a intentarlo.'
            : 'Incluye datos de pacientes'}
      </span>
    </div>
  );
};
