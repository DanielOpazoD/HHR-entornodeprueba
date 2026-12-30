import React, { useMemo, useState } from 'react';
import { FileDown, Loader2 } from 'lucide-react';

import {
  AUDIT_DOCUMENT_TYPE_LABELS,
  AUDIT_DOCUMENTS_MAX_DOCUMENTS,
  AUDIT_DOCUMENTS_MAX_PATIENTS,
  displayRut,
  parseRutList,
  resolvePatientRanges,
  type AuditDateRange,
  type AuditDocumentType,
} from '../domain/auditDocumentsRequest';
import type { AuditDocumentsProgress } from '../services/auditDocumentsBridge';
import { useAuditDocumentsDownload } from '../hooks/useAuditDocumentsDownload';
import { AuditDocumentsResultPanel } from './AuditDocumentsResultPanel';

const DOCUMENT_TYPES: AuditDocumentType[] = ['history', 'pharmacological'];

const dateInputClass =
  'min-h-9 rounded-md border border-slate-200 bg-white px-2.5 text-sm tabular-nums text-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 disabled:opacity-50';

const progressText = (progress: AuditDocumentsProgress): string => {
  if (progress.phase === 'listing') {
    return `Buscando hospitalizaciones en Eloísa: ${progress.done} de ${progress.total} RUT…`;
  }
  if (progress.phase === 'downloading') {
    return `Descargando documentos: ${progress.done} de ${progress.total}…`;
  }
  if (progress.phase === 'retrying') {
    return `Reintentando los documentos que Eloísa no entregó: ${progress.done} de ${progress.total}…`;
  }
  if (progress.phase === 'packing') return 'Armando el archivo ZIP…';
  return 'Conectando con la extensión Eloísa…';
};

export const AuditDocumentsView: React.FC = () => {
  const [rutText, setRutText] = useState('');
  const [general, setGeneral] = useState<AuditDateRange>({ dateFrom: '', dateTo: '' });
  const [overrides, setOverrides] = useState<Record<string, Partial<AuditDateRange>>>({});
  const [documentTypes, setDocumentTypes] = useState<AuditDocumentType[]>(DOCUMENT_TYPES);
  const { progress, result, running, start, cancel } = useAuditDocumentsDownload();

  const parsed = useMemo(() => parseRutList(rutText), [rutText]);
  const ranges = useMemo(
    () => resolvePatientRanges(parsed.runs, general, overrides),
    [parsed.runs, general, overrides]
  );
  const tooMany = parsed.runs.length > AUDIT_DOCUMENTS_MAX_PATIENTS;
  const generalInverted = Boolean(
    general.dateFrom && general.dateTo && general.dateFrom > general.dateTo
  );
  const blocker =
    parsed.runs.length === 0
      ? 'Ingresa al menos un RUT válido.'
      : tooMany
        ? `Se pueden pedir como máximo ${AUDIT_DOCUMENTS_MAX_PATIENTS} RUT por descarga.`
        : parsed.invalid.length > 0
          ? 'Corrige o quita los valores que no son un RUT válido.'
          : ranges.invertedRuns.length > 0 || generalInverted
            ? 'Hay una fecha «desde» posterior a su fecha «hasta».'
            : documentTypes.length === 0
              ? 'Elige al menos un tipo de documento.'
              : '';

  const setOverride = (run: string, field: keyof AuditDateRange, value: string) =>
    setOverrides(current => ({ ...current, [run]: { ...current[run], [field]: value } }));

  const toggleType = (type: AuditDocumentType) =>
    setDocumentTypes(current =>
      current.includes(type) ? current.filter(item => item !== type) : [...current, type]
    );

  return (
    <section
      className="mx-auto max-w-[1040px] px-4 py-4 md:px-6 md:py-5"
      aria-label="Documentos para auditoría"
    >
      <header className="mb-4">
        <h1 className="text-lg font-semibold text-slate-900">Documentos para auditoría</h1>
        <p className="mt-1 max-w-3xl text-xs leading-relaxed text-slate-500">
          Descarga en un ZIP los informes oficiales de Eloísa de hasta{' '}
          {AUDIT_DOCUMENTS_MAX_PATIENTS} pacientes ({AUDIT_DOCUMENTS_MAX_DOCUMENTS} documentos
          máximo). Requiere Ficha Médico abierta en este computador.
        </p>
      </header>

      <div
        className={
          parsed.runs.length > 0 ? 'grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]' : ''
        }
      >
        <section className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex items-baseline justify-between gap-2">
            <label htmlFor="audit-documents-ruts" className="text-xs font-semibold text-slate-800">
              RUT de los pacientes
            </label>
            <span className="text-xs tabular-nums text-slate-500">
              {parsed.runs.length} de {AUDIT_DOCUMENTS_MAX_PATIENTS} RUT
              {parsed.repeated > 0 ? ` · ${parsed.repeated} repetido(s) omitido(s)` : ''}
            </span>
          </div>
          <p className="mb-2 mt-0.5 text-xs text-slate-500">
            Uno por línea o separados por coma. Puedes pegarlos desde una planilla.
          </p>
          <textarea
            id="audit-documents-ruts"
            value={rutText}
            onChange={event => setRutText(event.target.value)}
            disabled={running}
            rows={6}
            className="w-full rounded-lg border border-slate-200 bg-white p-2.5 font-mono text-sm text-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 disabled:opacity-50"
            placeholder={'11.111.111-1\n12345678-5'}
          />
          {parsed.invalid.length > 0 && (
            <p role="alert" className="mt-1.5 text-xs font-medium text-rose-700">
              No son un RUT válido: {parsed.invalid.join(', ')}
            </p>
          )}

          <div className="mt-4 grid gap-4 border-t border-slate-100 pt-4 sm:grid-cols-2">
            <fieldset>
              <legend className="text-xs font-semibold text-slate-800">Fechas para todos</legend>
              <p className="mb-2 mt-0.5 text-xs text-slate-500">
                Opcional. Sin fechas se incluyen todas las hospitalizaciones.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="date"
                  aria-label="Desde (todos)"
                  value={general.dateFrom}
                  disabled={running}
                  onChange={event =>
                    setGeneral(current => ({ ...current, dateFrom: event.target.value }))
                  }
                  className={dateInputClass}
                />
                <span className="text-xs text-slate-400">a</span>
                <input
                  type="date"
                  aria-label="Hasta (todos)"
                  value={general.dateTo}
                  disabled={running}
                  onChange={event =>
                    setGeneral(current => ({ ...current, dateTo: event.target.value }))
                  }
                  className={dateInputClass}
                />
              </div>
            </fieldset>

            <fieldset>
              <legend className="text-xs font-semibold text-slate-800">Documentos</legend>
              <div className="mt-1.5 space-y-1.5">
                {DOCUMENT_TYPES.map(type => (
                  <label key={type} className="flex items-center gap-2 text-xs text-slate-700">
                    <input
                      type="checkbox"
                      checked={documentTypes.includes(type)}
                      disabled={running}
                      onChange={() => toggleType(type)}
                      className="rounded border-slate-300 text-teal-700 focus:ring-teal-700"
                    />
                    {AUDIT_DOCUMENT_TYPE_LABELS[type]}
                  </label>
                ))}
              </div>
            </fieldset>
          </div>
        </section>

        {parsed.runs.length > 0 && (
          <section className="rounded-xl border border-slate-200 bg-white p-4">
            <h2 className="text-xs font-semibold text-slate-800">Fechas por paciente</h2>
            <p className="mb-3 mt-0.5 text-xs text-slate-500">
              Opcional. Una fecha vacía usa el rango general.
            </p>
            <ul className="max-h-[360px] space-y-2 overflow-y-auto pr-1">
              {parsed.runs.map(run => (
                <li key={run} className="flex flex-wrap items-center gap-2">
                  <span className="w-28 font-mono text-xs font-semibold tabular-nums text-slate-800">
                    {displayRut(run)}
                  </span>
                  <input
                    type="date"
                    aria-label={`Desde para ${displayRut(run)}`}
                    value={overrides[run]?.dateFrom ?? ''}
                    disabled={running}
                    onChange={event => setOverride(run, 'dateFrom', event.target.value)}
                    className={dateInputClass}
                  />
                  <input
                    type="date"
                    aria-label={`Hasta para ${displayRut(run)}`}
                    value={overrides[run]?.dateTo ?? ''}
                    disabled={running}
                    onChange={event => setOverride(run, 'dateTo', event.target.value)}
                    className={dateInputClass}
                  />
                  {ranges.invertedRuns.includes(run) && (
                    <span className="text-xs font-medium text-rose-700">Fechas invertidas</span>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={Boolean(blocker) || running}
          onClick={() => void start(ranges.patients, documentTypes)}
          className="inline-flex min-h-9 items-center gap-2 rounded-md bg-teal-700 px-3.5 text-sm font-medium text-white transition-colors hover:bg-teal-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {running ? (
            <Loader2 size={14} className="animate-spin" aria-hidden="true" />
          ) : (
            <FileDown size={14} aria-hidden="true" />
          )}
          Buscar documentos
        </button>
        {running && (
          <button
            type="button"
            onClick={cancel}
            className="min-h-9 rounded-md border border-slate-200 bg-white px-3 text-sm text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
          >
            Cancelar
          </button>
        )}
        {progress ? (
          <p role="status" className="text-xs font-medium text-slate-600">
            {progressText(progress)}
          </p>
        ) : (
          blocker && <p className="text-xs text-slate-500">{blocker}</p>
        )}
      </div>

      {result && <AuditDocumentsResultPanel result={result} />}
    </section>
  );
};
