import type {
  CudyrRecoveryDetail,
  RayenSyncCoverage,
  RayenSyncEvent,
  RayenSyncFailureReason,
  RayenSyncStatus,
  RayenSyncCoverageIssue,
  RayenSyncStructuralIssue,
  RayenSyncStructuralReviewEvidence,
} from '@/types/domain/rayenSync';
import type { RayenSyncMeta } from '@/types/domain/dailyRecord';
import {
  calendarStampInClinicalTimeZone,
  formatClinicalDayMonthYearClock,
} from '@/utils/clinicalTimeZone';
import { formatClinicalDayMonthYear } from '@/utils/clinicalTimeFormat';
import type { RayenExtensionConnectionState } from '../hooks/useRayenExtensionHealth';

export interface CoveragePresentation {
  label: string;
  tone: 'muted' | 'success' | 'warning';
}

export const formatRayenSyncTargetDate = (value?: string | null): string =>
  value ? formatClinicalDayMonthYear(value) : 'hoy';

/** Last-sync instant formatted in island time (Pacific/Easter), e.g. "12-07-2026 · 14:32 h". */
export const formatRayenLastSync = (meta: RayenSyncMeta): string | null => {
  const when = new Date(meta.at);
  if (Number.isNaN(when.getTime())) return null;
  return `${formatClinicalDayMonthYearClock(when, ' · ')} h`;
};

export const formatRayenSyncIslandTime = (iso: string): string => {
  const value = new Date(iso);
  if (Number.isNaN(value.getTime())) return 'Hora no disponible';
  return calendarStampInClinicalTimeZone(value).hhmm;
};

export const formatRayenSyncDuration = (startedAt: string, completedAt?: string): string | null => {
  if (!completedAt) return null;
  const started = Date.parse(startedAt);
  const completed = Date.parse(completedAt);
  if (!Number.isFinite(started) || !Number.isFinite(completed) || completed < started) return null;

  const seconds = Math.max(1, Math.round((completed - started) / 1_000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  if (minutes < 60)
    return remainingSeconds ? `${minutes} min ${remainingSeconds} s` : `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return remainingMinutes ? `${hours} h ${remainingMinutes} min` : `${hours} h`;
};

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;
export const presentRayenCoverage = (
  coverage: RayenSyncCoverage | undefined,
  hasSync: boolean,
  enrichmentPending = false
): CoveragePresentation => {
  if (!coverage) {
    if (enrichmentPending) return { label: 'Datos clínicos por completar', tone: 'warning' };
    return hasSync
      ? { label: 'No disponible en sincronizaciones antiguas', tone: 'muted' }
      : { label: 'Sin sincronización', tone: 'muted' };
  }
  if (coverage.total === 0) return { label: 'Sin cobertura clínica', tone: 'muted' };
  const pending = coverage.errors > 0;
  const sourcePartial = coverage.sourceErrors > 0;
  return {
    label: `${coverage.completed}/${coverage.total}${
      pending
        ? ` · ${plural(coverage.errors, 'pendiente')}`
        : sourcePartial
          ? ' · fuente parcial'
          : ' completa'
    }`,
    tone: pending || sourcePartial ? 'warning' : 'success',
  };
};

export const presentRayenLegacyCoverageGap = (coverage: RayenSyncCoverage): string => {
  const gaps: string[] = [];
  if (coverage.errors > 0) {
    gaps.push(`${plural(coverage.errors, 'paciente')} con información clínica incompleta`);
  }
  if (coverage.sourceErrors > 0) {
    gaps.push(
      `${plural(coverage.sourceErrors, 'lectura')} de fuente ${coverage.sourceErrors === 1 ? 'pendiente' : 'pendientes'}`
    );
  }
  const summary = gaps.join(' y ') || 'información clínica incompleta';
  return `Esta ejecución anterior registró ${summary}, pero no conservó la cama ni la etapa. Al reintentar, una nueva ejecución mostrará cama, fuente y causa si vuelve a ocurrir.`;
};

export const rayenPrimaryActionLabel = (
  connection: RayenExtensionConnectionState,
  syncing: boolean
): string => {
  if (syncing) return 'Sincronizando…';
  if (connection === 'checking') return 'Comprobando…';
  // Botón honesto: cuando no es factible, el botón queda DESHABILITADO con la
  // razón en el title y las acciones viven en el monitor de conexiones; la
  // etiqueta ya no muta a un llamado a la acción que el clic no cumple.
  return 'Sincronizar';
};

const failureReasonLabel: Record<RayenSyncFailureReason, string> = {
  extension_unavailable: 'Extensión sin conexión',
  extension_incompatible: 'La extensión necesita actualizarse',
  ficha_medico_unavailable: 'Falta abrir Ficha Médico',
  ficha_medico_stale: 'Ficha Médico necesita recargarse',
  gestion_camas_unavailable: 'Falta abrir Gestión de Camas',
  snapshot_network_error: 'La conexión con Eloísa se cortó durante la lectura',
  snapshot_timeout: 'Eloísa tardó en responder',
  snapshot_error: 'Eloísa todavía no entregó la lectura',
  apply_unauthorized: 'La sesión no tiene permiso para guardar',
  apply_conflict: 'El censo cambió durante el guardado',
  apply_failed: 'No se confirmó la sincronización. Vuelve a sincronizar el censo.',
};
export const rayenFailureReasonLabel = (reason?: RayenSyncFailureReason): string =>
  reason && Object.hasOwn(failureReasonLabel, reason)
    ? failureReasonLabel[reason]
    : failureReasonLabel.extension_unavailable;

export type RayenSyncOutcomeTone = 'success' | 'warning' | 'danger' | 'info';

export interface RayenSyncOutcomePresentation {
  label: string;
  detail: string | null;
  tone: RayenSyncOutcomeTone;
  unresolved: boolean;
}

export const rayenSyncStatusLabel = (status?: RayenSyncStatus): string | null => {
  if (status === 'complete') return 'Completa';
  if (status === 'partial') return 'Por completar';
  if (status === 'applied') return 'Censo aplicado';
  if (status === 'failed') return 'Requiere revisión';
  return null;
};

const unappliedChanges = (count: number): string =>
  `${plural(count, 'cambio')} del censo no se ${count === 1 ? 'aplicó' : 'aplicaron'}`;

export const presentRayenStructuralReviewSummary = (
  review?: RayenSyncStructuralReviewEvidence
): string[] => {
  if (!review) return [];
  const reasons: string[] = [];
  if (review.isolatedConflicts > 0) {
    reasons.push(unappliedChanges(review.isolatedConflicts));
  }
  if (review.historicalCorrectionsPending) {
    reasons.push('Correcciones históricas pendientes de confirmación');
  }
  if (review.historicalCorrectionsRequireFreshCapture) {
    reasons.push('Una corrección histórica requiere una nueva captura');
  }
  return reasons;
};

const structuralIssueReasonLabel: Record<RayenSyncStructuralIssue['reason'], string> = {
  'unconfirmed-principal-bed': 'no se confirmó la cama física del ingreso',
  'principal-bed-collision': 'dos episodios compiten por la misma cama',
  'cma-physical-bed-collision': 'la cama física asociada a CMA requiere una decisión',
  'occupied-local-bed': 'la cama está ocupada por otro paciente en HHR',
  'previous-census-continuity':
    'un paciente del censo previo no tiene continuidad ni salida explicada',
  'historical-reconstruction': 'la reconstrucción histórica requiere revisión',
  'historical-admission-evidence': 'no se confirmó la cama de una corrección nocturna',
  'unverified-report-row': 'un alta del informe de GC no se vinculó a un episodio exacto',
  'episode-less-report-row': 'una fila del informe de GC no identifica el episodio activo',
  'report-predates-admission': 'un egreso del informe de GC es anterior al ingreso activo',
  'crib-conflict-blocks-discharge': 'el alta no se aplicó: la cuna de la cama tiene un conflicto',
  'admission-date-policy':
    'la fecha de ingreso quedó sin cambiar porque difiere de la ya registrada',
  'structural-write-rejected': 'el guardado de los cambios del censo quedó sin confirmar',
  unclassified: 'el cambio del censo no se aplicó',
};
export const presentRayenStructuralIssue = (issue: RayenSyncStructuralIssue): string => {
  const scope = issue.bedId ? `Cama ${issue.bedId}` : 'Censo';
  return `${scope}: ${structuralIssueReasonLabel[issue.reason]}.`;
};
export const presentRayenStructuralReviewDetails = (
  review?: RayenSyncStructuralReviewEvidence
): string[] => {
  if (!review) return [];
  const details = (review.issues ?? []).map(presentRayenStructuralIssue);
  const unclassifiedCount = Math.max(review.isolatedConflicts - details.length, 0);
  if (unclassifiedCount > 0) {
    details.push(
      `${unappliedChanges(unclassifiedCount)}; esta ejecución anterior no conservó la cama y la causa.`
    );
  }
  if (review.historicalCorrectionsPending) {
    details.push(
      'Hay correcciones de días previos guardadas en cola y pendientes de confirmación.'
    );
  }
  if (review.historicalCorrectionsRequireFreshCapture) {
    details.push('Una corrección de un día previo debe recalcularse con una nueva sincronización.');
  }
  return details;
};
export const presentRayenDeferredHistoricalAdmissionNote = (
  review?: RayenSyncStructuralReviewEvidence
): string | null => {
  const beds = review?.deferredHistoricalAdmissionBedIds ?? [];
  if (beds.length === 0) return null;
  const bedLabel = beds.length === 1 ? `la cama ${beds[0]}` : `las camas ${beds.join(', ')}`;
  const placementLabel = beds.length === 1 ? 'esa ubicación' : 'esas ubicaciones';
  return `El ingreso del día actual quedó sincronizado. HHR no modificó el día previo para ${bedLabel} porque Eloísa no permitió confirmar ${placementLabel}. Al volver a sincronizar, HHR lo comprobará nuevamente.`;
};

export const isNewbornBedHistoryIssue = (issue: RayenSyncCoverageIssue) =>
  issue.source === 'bed_history' &&
  issue.reason === 'source_unavailable' &&
  (issue.cause === 'maternal_run_mismatch' || issue.diagnostic?.bedId?.startsWith('C-'));

const partialReasons = (event: RayenSyncEvent): string[] => {
  const reasons = presentRayenStructuralReviewSummary(event.structuralReview);
  if (event.coverage?.errors) {
    reasons.push(`${plural(event.coverage.errors, 'paciente')} por completar`);
  }
  const issues = event.coverage?.issues ?? [];
  if (
    event.coverage?.sourceErrors &&
    (!issues.length ||
      issues.some(
        issue => issue.reason === 'source_unavailable' || issue.reason === 'source_timeout'
      ))
  ) {
    reasons.push(
      issues.length && issues.every(isNewbornBedHistoryIssue)
        ? 'Historial de camas del recién nacido pendiente'
        : 'Fuente clínica incompleta'
    );
  }
  if (issues.some(issue => issue.reason === 'record_load_failed'))
    reasons.push('El censo de HHR todavía no se cargó');
  if (event.source?.gestionCamas && event.source.gestionCamas !== 'ready') {
    reasons.push('Gestión de Camas no disponible');
  }
  return reasons;
};

const retryConnection = (detail: string): string =>
  `${detail}; comprueba la conexión y vuelve a intentar`;
const issueSourceLabel: Record<RayenSyncCoverageIssue['source'], string> = {
  census: 'Carga del censo HHR',
  devices: 'Dispositivos',
  scales: 'Escalas de riesgo',
  vitals: 'Signos vitales',
  fluid_balance: 'Ingresos y diuresis',
  staffing: 'Enfermería / TENS',
  cudyr: 'CUDYR',
  bed_history: 'Movimientos de camas',
  patch: 'Guardado del censo',
};

const issueReasonLabel: Record<
  RayenSyncCoverageIssue['reason'] | CudyrRecoveryDetail['kind'],
  string
> = {
  concurrent_write: 'el censo cambió mientras se guardaba; reintenta para completar este dato',
  source_unavailable: 'falta leer esta información; revisa la ficha y vuelve a intentar',
  source_timeout: retryConnection('la fuente tardó en responder'),
  historical_archive_failed: 'recuperación histórica del CUDYR pendiente; revisa y reintenta',
  historical_census_write_failed:
    'las correcciones de días previos quedaron pendientes; reintenta la sincronización',
  structural_conflict:
    'la estructura de este episodio requiere revisión; los demás pacientes sí continuaron',
  sync_already_running: 'ya había otra sincronización clínica en curso; espera y reintenta',
  record_load_failed: retryConnection('el censo actual todavía no se cargó'),
  write_failed: retryConnection('el guardado quedó sin confirmar'),
  unexpected:
    'quedó pendiente por una causa no identificada; vuelve a intentar y revisa el nuevo detalle',

  read_failed: 'el informe todavía no se consultó; vuelve a intentar',
  attribution_unreliable: 'falta atribuir al episodio; revisa la fuente',
  documentary_inconclusive: 'falta recuperar una categoría; revisa la noche',
  archive_unconfirmed: 'el respaldo documental quedó sin confirmar; vuelve a intentar',
};

export const presentRayenCoverageIssue = (issue: RayenSyncCoverageIssue): string => {
  const scope = issue.bedId === '*' ? 'General' : `Cama ${issue.bedId}`;
  if (isNewbornBedHistoryIssue(issue)) {
    return issue.cause === 'maternal_run_mismatch'
      ? 'Revisa si el RUN materno que identifica al RN en Eloísa es correcto antes de volver a sincronizar.'
      : 'Si el recién nacido usa RUN materno, revísalo en Eloísa y vuelve a sincronizar.';
  }
  if (issue.deviceConflict) return scope + ' · Dispositivos distintos de los confirmados en HHR.';
  const detail = issue.source === 'cudyr' ? issue.cudyrRecovery : undefined;
  const label =
    detail?.kind === 'read_failed' &&
    (issue.reason === 'record_load_failed' || detail.targetDate === null)
      ? 'contexto censal sin comprobar; reintenta'
      : detail?.kind === 'read_failed' && issue.cause === 'invalid_response'
        ? // Eloísa delivered the report and HHR could not read it: retrying reads the same file.
          'HHR todavía no puede leer el informe mensual de Eloísa; reintentar no lo resuelve, avisa al administrador de HHR'
        : issueReasonLabel[detail?.kind ?? issue.reason];
  return `${scope} · ${issueSourceLabel[issue.source]}: ${label}.`;
};

export const presentRayenSyncOutcome = (event: RayenSyncEvent): RayenSyncOutcomePresentation => {
  const status = event.status;
  const complete = status === 'complete';
  return {
    label: rayenSyncStatusLabel(status) ?? 'Por completar',
    detail: complete
      ? null
      : status === 'failed'
        ? rayenFailureReasonLabel(event.failureReason)
        : status === 'applied'
          ? 'Enriquecimiento clínico pendiente'
          : partialReasons(event).join(' · ') || 'Enriquecimiento clínico parcial',
    tone: complete
      ? 'success'
      : status === 'failed'
        ? 'danger'
        : status === 'applied'
          ? 'info'
          : 'warning',
    unresolved: !complete,
  };
};
