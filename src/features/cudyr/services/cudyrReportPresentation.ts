import type { CudyrReportRow, CudyrReportStatus } from '@/types/domain/cudyrReport';
import { CLINICAL_TIME_ZONE } from '@/utils/clinicalTimeZone';

export const CUDYR_GROUP_LABELS = {
  media: 'Media',
  intermedia: 'Intermedia',
  sin_grupo: 'Sin grupo confirmado',
};
export const CUDYR_MODALITY_LABELS = {
  hospitalizacion: 'Hospitalización',
  cuna: 'Cuna',
  cma: 'CMA',
  uea: 'UEA · Urgencias',
  desconocida: 'Sin confirmar',
};
export const CUDYR_ELIGIBILITY_LABELS = {
  elegible: 'Elegible',
  no_elegible: 'No elegible',
  por_revisar: 'Por revisar',
};
export const CUDYR_STATUS_LABELS: Record<CudyrReportStatus, string> = {
  registrado: 'Registrado',
  sin_registro_observado: 'No registrado',
  fuente_no_disponible: 'Fuente no disponible',
  sin_captura: 'Verificación pendiente',
  captura_incompleta: 'Captura incompleta',
  guardado_pendiente: 'Guardado pendiente',
  por_revisar: 'Por revisar',
};
export const cudyrMomentLabel = (value: string) => {
  if (!value) return 'No informado';
  if (!Number.isFinite(Date.parse(value))) return value;
  return new Intl.DateTimeFormat('es-CL', {
    timeZone: CLINICAL_TIME_ZONE,
    dateStyle: 'short',
    timeStyle: 'short',
    hourCycle: 'h23',
  }).format(new Date(value));
};
export const cudyrSystemDischargeLabel = (row: CudyrReportRow) =>
  [
    ...new Set(
      row.movements
        .filter(item => ['discharges', 'transfers'].includes(item.section))
        .map(item => `${item.date || 'Fecha no informada'} ${item.time || '(hora no informada)'}`)
    ),
  ].join(' / ');

export const cudyrHasHistoricalEvidence = (row: CudyrReportRow) =>
  !!row.monthlyEvidence && row.monthlyEvidence.state !== 'conflict';
export const cudyrResultOrigin = (row: CudyrReportRow) =>
  cudyrHasHistoricalEvidence(row)
    ? 'Eloísa · Excel de categorización'
    : row.evaluation?.source || '';

export const cudyrEligibilityOrigin = (row: CudyrReportRow): string => {
  if (row.exclusion?.reason) return 'Decisión manual';
  if (row.correction?.actualDischarge && row.eligibilityReason.startsWith('Alta real'))
    return 'Alta real verificada manualmente';
  if (row.verifiedContext) return 'Conciliación documental verificada';
  return row.contextSource === 'eloisa_interval' ? 'Automático · Eloísa' : 'Automático · censo HHR';
};

export const cudyrControlStatus = (row: CudyrReportRow): string =>
  row.monthlyEvidence?.state === 'conflict' && row.cudyrStatus === 'por_revisar' && row.evaluation
    ? 'Registrado · categoría por confirmar'
    : row.cudyrStatus === 'registrado'
      ? CUDYR_STATUS_LABELS.registrado
      : row.applicationPending
        ? row.eligibility === 'no_elegible'
          ? 'No aplica'
          : 'Pendiente de aplicación'
        : row.cudyrStatus === 'sin_registro_observado'
          ? 'No registrado'
          : row.cudyrStatus === 'sin_captura'
            ? 'Verificación pendiente'
            : CUDYR_STATUS_LABELS[row.cudyrStatus];

const cudyrCompactMomentFormatter = new Intl.DateTimeFormat('es-CL', {
  timeZone: CLINICAL_TIME_ZONE,
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export const cudyrCompactMoment = (value?: string): string => {
  if (!value || !Number.isFinite(Date.parse(value))) return '—';
  return cudyrCompactMomentFormatter.format(new Date(value));
};
