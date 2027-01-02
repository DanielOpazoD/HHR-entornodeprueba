import React, { useRef, useState } from 'react';
import clsx from 'clsx';
import { Loader2, Printer } from 'lucide-react';
import { useNotification } from '@/context/UIContext';
import {
  requestClinicalAction,
  requestRayenEncounterNavigation,
  requestRayenHospitalizationDocument,
  type EvolutionProfession,
} from '@/features/rayen-import/clinical-panel';
import { resolveClinicalErrorMessage } from '@/utils/errorPresentation';

interface ClinicalPanelHistoryPrintButtonProps {
  patientName: string;
  patientRun?: string;
  patientDocumentType?: 'RUT' | 'Pasaporte';
  clinicalEpisodeId: string;
  admissionDate?: string;
  censusDate?: string;
}

export const ClinicalPanelHistoryPrintButton: React.FC<ClinicalPanelHistoryPrintButtonProps> = ({
  patientName,
  patientRun = '',
  patientDocumentType,
  clinicalEpisodeId,
  admissionDate,
  censusDate,
}) => {
  const [isOpening, setIsOpening] = useState(false);
  const { success, error: notifyError } = useNotification();

  const openCompleteHistory = async (): Promise<void> => {
    if (isOpening) return;
    setIsOpening(true);
    try {
      // Equivale directamente a Historial -> Imprimir reporte de historial en Eloísa.
      const result = await requestRayenHospitalizationDocument({
        patientRun,
        ...(patientDocumentType ? { patientDocumentType } : {}),
        ...(admissionDate ? { admissionDate } : {}),
        censusDate,
        clinicalEpisodeId,
        documentType: 'history',
      });
      if (!result.ok || result.opened !== true) {
        notifyError(
          'No se pudo abrir el historial',
          result.error ||
            (result.ok
              ? 'Eloísa respondió, pero el navegador no abrió el reporte de Historial.'
              : 'Eloísa no entregó el reporte oficial de Historial.')
        );
        return;
      }
      success(
        'Historial completo abierto',
        `Eloísa abrió el reporte oficial de Historial de ${patientName} para imprimirlo o guardarlo en PDF.`
      );
    } catch (error) {
      notifyError(
        'No se pudo abrir el historial',
        resolveClinicalErrorMessage(
          error,
          'Ocurrió un problema de conexión al solicitar el historial en Eloísa.'
        )
      );
    } finally {
      setIsOpening(false);
    }
  };

  return (
    <button
      type="button"
      onClick={() => void openCompleteHistory()}
      disabled={isOpening}
      className="ml-auto inline-flex size-6 shrink-0 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-white hover:text-medical-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 disabled:cursor-progress disabled:opacity-50"
      title="Imprimir historial completo de la hospitalización"
      aria-label={`Imprimir en PDF el historial completo de la hospitalización de ${patientName}`}
    >
      {isOpening ? (
        <Loader2 size={13} className="animate-spin" aria-hidden="true" />
      ) : (
        <Printer size={13} aria-hidden="true" />
      )}
    </button>
  );
};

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

export type EvolutionFilter = EvolutionProfession | 'handoffs';

const professionFilters = [
  { key: 'medical', label: 'Médico' },
  { key: 'nursing', label: 'Enfermería' },
  { key: 'other', label: 'Otros' },
] as const;

export const ClinicalPanelProfessionTabs: React.FC<{
  selected: EvolutionFilter;
  onSelect: (value: EvolutionFilter) => void;
  count: (value: EvolutionFilter) => number;
  children: React.ReactNode;
}> = ({ selected, onSelect, count, children }) => {
  const renderFilterButton = (key: EvolutionFilter, label: string): React.ReactElement => {
    const total = count(key);
    return (
      <button
        key={key}
        type="button"
        onClick={() => onSelect(key)}
        aria-label={`${label} (${total})`}
        aria-pressed={selected === key}
        className={clsx(
          'shrink-0 rounded-md px-1.5 py-1 text-xs font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700',
          selected === key
            ? 'bg-teal-100/70 font-semibold text-teal-800'
            : 'text-slate-600 hover:bg-slate-200/60'
        )}
      >
        {label}
        {total > 0 && (
          <span className="ml-1 hidden font-medium tabular-nums sm:inline">{total}</span>
        )}
      </button>
    );
  };

  return (
    <div
      className="flex shrink-0 flex-wrap items-center gap-0.5 border-b border-slate-200 bg-slate-50 px-1.5 py-1"
      role="group"
      aria-label="Filtrar evoluciones"
    >
      {professionFilters.map(({ key, label }) => renderFilterButton(key, label))}
      <div className="ml-0.5 flex shrink-0 items-center border-l border-slate-200 pl-1">
        {renderFilterButton('handoffs', 'Entregas')}
      </div>
      {children}
    </div>
  );
};

interface RayenEncounterButtonProps {
  bedId: string;
  patientName: string;
  clinicalEpisodeId: string;
  routeHint?: 'medical' | 'nurse';
}

export const RayenEncounterButton: React.FC<RayenEncounterButtonProps> = ({
  bedId,
  patientName,
  clinicalEpisodeId,
  routeHint,
}) => {
  const [isOpening, setIsOpening] = useState(false);
  const { success, error: notifyError } = useNotification();

  const handleOpen = async (): Promise<void> => {
    if (isOpening) return;
    setIsOpening(true);
    try {
      const result = await requestRayenEncounterNavigation(clinicalEpisodeId, 8000, routeHint);
      if (result.ok) {
        success(
          'Eloísa abierta',
          result.reused
            ? 'Se activó la pestaña de Ficha Médico en el episodio seleccionado.'
            : 'Se abrió Ficha Médico en el episodio seleccionado.'
        );
      } else {
        notifyError('No se pudo abrir Eloísa', result.error || 'Error de navegación desconocido.');
      }
    } catch (error) {
      notifyError(
        'No se pudo abrir Eloísa',
        resolveClinicalErrorMessage(
          error,
          'Ocurrió un problema de comunicación al intentar abrir Eloísa.'
        )
      );
    } finally {
      setIsOpening(false);
    }
  };

  return (
    <button
      type="button"
      data-testid={`rayen-encounter-trigger-${bedId}`}
      onClick={() => void handleOpen()}
      disabled={isOpening}
      aria-busy={isOpening}
      className="inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-teal-100 bg-teal-50 transition-colors hover:border-teal-200 hover:bg-teal-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 disabled:cursor-progress disabled:opacity-60"
      title="Abrir este episodio en Ficha Médico"
      aria-label={`Abrir a ${patientName} en Eloísa`}
    >
      {isOpening ? (
        <Loader2 size={14} className="animate-spin text-teal-700" aria-hidden="true" />
      ) : (
        <img
          src="/images/logos/rayen-mark.png"
          alt=""
          aria-hidden="true"
          className="size-5 object-contain"
        />
      )}
    </button>
  );
};
