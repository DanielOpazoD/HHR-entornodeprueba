import React from 'react';
import { FileHeart, Unplug, Clock3, RefreshCw } from 'lucide-react';
import { buttonClassName } from '@/components/ui/base/buttonStyles';

export const ClinicalPanelUnavailable: React.FC<{ message: string; onRetry: () => void }> = ({
  message,
  onRetry,
}) => {
  const cleaned = message.replace(/\s*\[HHR_PANEL_V1;[^\]]*\]/g, '');
  const missingTab = /no hay una pesta[ñn]a/i.test(cleaned);
  const expired =
    !missingTab &&
    /\b(?:http\s*)?401\b(?!\s*ms)|session_expired|sesi[oó]n.*(?:venci|expir|no est[aá] disponible)|sin token/i.test(
      cleaned
    );
  const disconnected =
    missingTab ||
    /extensi[oó]n|tiempo de espera|tiempo esperado|receiving end|could not establish|message (?:channel|port) closed|conexi[oó]n|sin respuesta de la pesta[ñn]a|puente interno|context invalidated/i.test(
      cleaned
    );
  const Icon = expired ? Clock3 : Unplug;
  return (
    <section
      role="status"
      className="mx-auto my-8 max-w-sm rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm"
    >
      <div
        aria-hidden="true"
        className="relative mx-auto mb-5 flex size-20 items-center justify-center rounded-2xl bg-teal-50 text-teal-600"
      >
        <FileHeart size={42} strokeWidth={1.4} />
        <span className="absolute -bottom-2 -right-2 rounded-full border-4 border-white bg-amber-100 p-2 text-amber-700">
          <Icon size={20} />
        </span>
      </div>
      <h3 className="text-sm font-semibold text-slate-800">
        {expired
          ? 'Renueva tu sesión en Eloísa'
          : disconnected
            ? 'Conectemos tu ficha clínica'
            : 'La ficha no pudo cargarse'}
      </h3>
      <p className="mt-2 text-xs leading-relaxed text-slate-500">
        {expired
          ? 'Tu sesión clínica venció. Inicia sesión de nuevo en Ficha Médico y vuelve aquí para consultar al paciente.'
          : disconnected
            ? 'Abre Ficha Médico con la extensión Eloísa activa. Cuando la conexión esté disponible, podrás consultar los registros del paciente.'
            : 'Eloísa no pudo completar la consulta. Puedes volver a intentarlo en unos momentos.'}
      </p>
      <button type="button" onClick={onRetry} className={buttonClassName('primary', 'sm', 'mt-5')}>
        <RefreshCw size={14} />
        Reintentar
      </button>
      <details className="mt-4 text-left text-xs text-slate-500">
        <summary className="cursor-pointer">Detalle de la conexión</summary>
        <p className="mt-2 break-words">{message}</p>
      </details>
    </section>
  );
};
