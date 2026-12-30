import React, { Suspense, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Download, RefreshCw, Search, ShieldAlert } from 'lucide-react';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { listSyncIncidentsPage } from '@/services/admin/syncIncidentService';
import { CLINICAL_TIME_ZONE } from '@/utils/clinicalTimeZone';
import { getTodayISO } from '@/utils/dateCoreUtils';
import { downloadBlob } from '@/utils/downloadBlob';
import {
  SYNC_INCIDENT_CODES,
  SYNC_INCIDENT_CODE_LABELS,
  SYNC_INCIDENT_OUTCOMES,
  SYNC_INCIDENT_OUTCOME_LABELS,
  SYNC_INCIDENT_ROLE_LABELS,
  type SyncIncidentCode,
  type SyncIncidentOutcome,
  type SyncIncidentRecord,
} from '@/types/domain/syncIncident';

const InvalidClinicalEpisodesPanel = lazyWithRetry(() =>
  import('./InvalidClinicalEpisodesPanel').then(module => ({
    default: module.InvalidClinicalEpisodesPanel,
  }))
);

const outcomeBadgeClass: Record<SyncIncidentOutcome, string> = {
  blocked: 'bg-rose-50 text-rose-700 border-rose-200',
  partial: 'bg-amber-50 text-amber-800 border-amber-200',
  resolved: 'bg-emerald-50 text-emerald-700 border-emerald-200',
};

const formatOccurredAt = (iso: string | null): string => {
  if (!iso) return 'Pendiente';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString('es-CL', {
    timeZone: CLINICAL_TIME_ZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
};

export const SyncIncidentsView: React.FC = () => {
  const today = useMemo(() => getTodayISO(), []);
  const [fromDate, setFromDate] = useState(() =>
    getTodayISO(new Date(Date.now() - 30 * 86_400_000))
  );
  const [toDate, setToDate] = useState(today);
  const [codeFilter, setCodeFilter] = useState<SyncIncidentCode | ''>('');
  const [outcomeFilter, setOutcomeFilter] = useState<SyncIncidentOutcome | ''>('');
  const [search, setSearch] = useState('');
  const [includeIdentifyingData, setIncludeIdentifyingData] = useState(false);

  const [incidents, setIncidents] = useState<SyncIncidentRecord[]>([]);
  const [loadedRange, setLoadedRange] = useState<{ fromDate: string; toDate: string } | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [showInvalidEpisodes, setShowInvalidEpisodes] = useState(false);

  useEffect(() => {
    let cancelled = false;
    listSyncIncidentsPage({
      fromDate: fromDate || undefined,
      toDate: toDate || undefined,
    })
      .then(result => {
        if (cancelled) return;
        setIncidents(result.items);
        setTruncated(result.truncated);
        setLoadedRange({ fromDate, toDate });
        setLoadError(null);
        setLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setIncidents([]);
        setTruncated(false);
        setLoadedRange(null);
        setLoadError('No se pudo cargar el registro documental de incidentes de sincronización.');
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [fromDate, toDate, reloadToken]);

  const handleRefresh = () => {
    setLoading(true);
    setLoadError(null);
    setLoadedRange(null);
    setTruncated(false);
    setReloadToken(current => current + 1);
  };

  const handleFromDateChange = (next: string) => {
    setLoading(true);
    setLoadError(null);
    setLoadedRange(null);
    setTruncated(false);
    setFromDate(next);
  };

  const handleToDateChange = (next: string) => {
    setLoading(true);
    setLoadError(null);
    setLoadedRange(null);
    setTruncated(false);
    setToDate(next);
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return incidents.filter(item => {
      if (codeFilter && item.code !== codeFilter) return false;
      if (outcomeFilter && item.outcome !== outcomeFilter) return false;
      if (!q) return true;
      const haystack = [
        item.bedId ?? '',
        item.bedType ?? '',
        item.runId,
        item.id,
        item.resolvesId ?? '',
        SYNC_INCIDENT_CODE_LABELS[item.code],
        ...item.patients.flatMap(p => [
          p.patientName ?? '',
          p.rut ?? '',
          p.clinicalEpisodeId ?? '',
          p.diagnosis ?? '',
        ]),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [incidents, codeFilter, outcomeFilter, search]);

  const counts = useMemo(
    () => ({
      total: filtered.length,
      blocked: filtered.filter(i => i.outcome === 'blocked').length,
      partial: filtered.filter(i => i.outcome === 'partial').length,
      resolved: filtered.filter(i => i.outcome === 'resolved').length,
    }),
    [filtered]
  );

  const canExport =
    !exporting && !loading && !loadError && loadedRange !== null && filtered.length > 0;

  const handleExport = async () => {
    if (!canExport || !loadedRange) return;
    setExporting(true);
    setLoadError(null);
    try {
      const { generateSyncIncidentsWorkbook } =
        await import('@/features/admin/services/syncIncidentsWorkbook');
      const workbook = await generateSyncIncidentsWorkbook(filtered, { includeIdentifyingData });
      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([new Uint8Array(buffer)], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      downloadBlob(
        blob,
        `incidentes-sincronizacion-${loadedRange.fromDate || 'inicio'}-a-${loadedRange.toDate || today}.xlsx`
      );
    } catch {
      setLoadError('No se pudo exportar el archivo Excel de incidentes de sincronización.');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <ShieldAlert size={15} className="text-teal-700" aria-hidden="true" />
            Registro documental de incidentes de sincronización
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Historial inmutable de incidentes Eloísa–HHR y marcas de episodios excluidos.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            aria-expanded={showInvalidEpisodes}
            onClick={() => setShowInvalidEpisodes(value => !value)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
          >
            <AlertTriangle size={13} className="text-amber-600" aria-hidden="true" />
            {showInvalidEpisodes ? 'Ocultar no válidos' : 'Pacientes no válidos'}
          </button>
          <label className="inline-flex cursor-pointer select-none items-center gap-1.5 text-xs text-slate-600">
            <input
              type="checkbox"
              checked={includeIdentifyingData}
              onChange={event => setIncludeIdentifyingData(event.target.checked)}
              className="rounded border-slate-300 text-teal-700 focus:ring-teal-600"
            />
            Incluir nombre y RUT al exportar
          </label>
          <button
            type="button"
            onClick={() => void handleExport()}
            disabled={!canExport}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
          >
            <Download size={13} />
            {exporting ? 'Exportando…' : 'Exportar Excel'}
          </button>
          <button
            type="button"
            onClick={handleRefresh}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-teal-800 disabled:opacity-50"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : undefined} />
            Actualizar
          </button>
        </div>
      </div>

      {showInvalidEpisodes && (
        <Suspense
          fallback={<p className="text-xs text-slate-500">Cargando pacientes no válidos…</p>}
        >
          <InvalidClinicalEpisodesPanel />
        </Suspense>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 bg-white border border-slate-200 rounded-xl p-3">
        <label className="flex flex-col gap-1 text-[11px] font-medium text-slate-600">
          Desde
          <input
            type="date"
            value={fromDate}
            onChange={event => handleFromDateChange(event.target.value)}
            className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-800"
          />
        </label>
        <label className="flex flex-col gap-1 text-[11px] font-medium text-slate-600">
          Hasta
          <input
            type="date"
            value={toDate}
            onChange={event => handleToDateChange(event.target.value)}
            className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-800"
          />
        </label>
        <label className="flex flex-col gap-1 text-[11px] font-medium text-slate-600">
          Categoría
          <select
            value={codeFilter}
            onChange={event => setCodeFilter(event.target.value as SyncIncidentCode | '')}
            className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-800 bg-white"
          >
            <option value="">Todas las categorías</option>
            {SYNC_INCIDENT_CODES.map(code => (
              <option key={code} value={code}>
                {SYNC_INCIDENT_CODE_LABELS[code]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[11px] font-medium text-slate-600">
          Resultado
          <select
            value={outcomeFilter}
            onChange={event => setOutcomeFilter(event.target.value as SyncIncidentOutcome | '')}
            className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-800 bg-white"
          >
            <option value="">Todos</option>
            {SYNC_INCIDENT_OUTCOMES.map(outcome => (
              <option key={outcome} value={outcome}>
                {SYNC_INCIDENT_OUTCOME_LABELS[outcome]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[11px] font-medium text-slate-600">
          Buscar cama, paciente o RUT
          <div className="relative">
            <Search
              size={13}
              className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400"
            />
            <input
              type="text"
              value={search}
              onChange={event => setSearch(event.target.value)}
              placeholder="H5C1, RUT, diagnóstico…"
              className="w-full rounded-lg border border-slate-200 pl-7 pr-2.5 py-1.5 text-xs text-slate-800"
            />
          </div>
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="rounded-md bg-slate-100 px-2.5 py-1 font-medium text-slate-700 tabular-nums">
          Total: {counts.total}
        </span>
        <span className="rounded-md bg-rose-50 px-2.5 py-1 font-medium text-rose-700 tabular-nums">
          Bloqueados: {counts.blocked}
        </span>
        <span className="rounded-md bg-amber-50 px-2.5 py-1 font-medium text-amber-800 tabular-nums">
          Parciales: {counts.partial}
        </span>
        <span className="rounded-md bg-emerald-50 px-2.5 py-1 font-medium text-emerald-700 tabular-nums">
          Resueltos: {counts.resolved}
        </span>
      </div>

      {truncated && (
        <div
          role="status"
          className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900"
        >
          Se alcanzó el tope de lectura para este rango. Acota las fechas para revisar y exportar la
          totalidad de los incidentes.
        </div>
      )}

      {loadError && (
        <div
          role="alert"
          className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800"
        >
          {loadError}
        </div>
      )}

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="min-w-full divide-y divide-slate-200 text-xs">
          <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-3 py-2 text-left font-semibold">Fecha / Censo</th>
              <th className="px-3 py-2 text-left font-semibold">Resultado</th>
              <th className="px-3 py-2 text-left font-semibold">Categoría</th>
              <th className="px-3 py-2 text-left font-semibold">Cama</th>
              <th className="px-3 py-2 text-left font-semibold">Pacientes involucrados</th>
              <th className="px-3 py-2 text-left font-semibold">Trazabilidad</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-slate-700">
            {loading ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                  Cargando incidentes de sincronización…
                </td>
              </tr>
            ) : filtered.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                  Sin incidentes registrados para los filtros seleccionados.
                </td>
              </tr>
            ) : (
              filtered.map(item => (
                <tr key={item.id} className="hover:bg-slate-50/70 align-top">
                  <td className="px-3 py-2.5 whitespace-nowrap tabular-nums">
                    <div className="font-medium text-slate-800">
                      {formatOccurredAt(item.occurredAt)}
                    </div>
                    <div className="text-[11px] text-slate-500">Censo {item.censusDate}</div>
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    <span
                      className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-medium ${outcomeBadgeClass[item.outcome]}`}
                    >
                      {SYNC_INCIDENT_OUTCOME_LABELS[item.outcome]}
                    </span>
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="font-medium text-slate-800">
                      {SYNC_INCIDENT_CODE_LABELS[item.code]}
                    </div>
                    <div className="text-[11px] font-mono text-slate-400">{item.code}</div>
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    <div className="font-semibold text-slate-800">{item.bedId ?? '—'}</div>
                    {item.bedType && (
                      <div className="text-[11px] text-slate-500">{item.bedType}</div>
                    )}
                  </td>
                  <td className="px-3 py-2.5 space-y-1.5 min-w-[260px]">
                    {item.patients.length === 0 ? (
                      <span className="text-slate-400">Sin paciente asociado</span>
                    ) : (
                      item.patients.map((patient, index) => (
                        <div
                          key={`${item.id}-p-${index}`}
                          className="rounded-md border border-slate-100 bg-slate-50/60 px-2 py-1"
                        >
                          <div className="flex flex-wrap items-baseline gap-x-1.5">
                            <span className="text-[10px] font-semibold uppercase text-teal-700">
                              {SYNC_INCIDENT_ROLE_LABELS[patient.role]}
                            </span>
                            <span className="font-medium text-slate-800">
                              {patient.patientName ?? 'Sin nombre'}
                            </span>
                            {patient.rut && (
                              <span className="text-[11px] text-slate-500 tabular-nums">
                                · {patient.rut}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 flex flex-wrap gap-x-2">
                            {patient.diagnosis && <span>{patient.diagnosis}</span>}
                            {patient.admissionDate && (
                              <span className="tabular-nums">FI {patient.admissionDate}</span>
                            )}
                            {patient.clinicalEpisodeId && (
                              <span className="font-mono text-slate-400">
                                Ep. {patient.clinicalEpisodeId}
                              </span>
                            )}
                          </div>
                        </div>
                      ))
                    )}
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap text-[11px] font-mono text-slate-500">
                    <div>run {item.runId.slice(0, 8)}</div>
                    <div className="text-slate-400">{item.id}</div>
                    {item.resolvesId && <div className="text-emerald-700">↳ {item.resolvesId}</div>}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
