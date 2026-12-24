import { useCallback, useEffect, useRef, useState } from 'react';
import { normalizeHealthExpiry } from '../bridge/sourceHealthExpiry';
import {
  isRayenExtensionVersion,
  RAYEN_EXTENSION_PROTOCOL_VERSION,
  requestRayenExtensionHealth,
  subscribeToRayenExtensionHealthPush,
  type RayenExtensionHealthReport,
} from '../bridge/extensionHealthBridge';

export type RayenExtensionConnectionState =
  'checking' | 'ready' | 'degraded' | 'blocked' | 'offline' | 'incompatible';

export interface RayenExtensionHealthState {
  connection: RayenExtensionConnectionState;
  report: RayenExtensionHealthReport | null;
  message: string;
  canSync: boolean;
  /**
   * Quién bloquea cuando `connection === 'blocked'`. Sin esto, un bloqueo por
   * vigencia de Ficha Médico (fuente `ready`) se etiquetaba y auditaba como
   * Gestión de Camas (revisión de #306).
   */
  blockedBy?: 'fichaMedico' | 'gestionCamas';
}

export interface RayenExtensionHealthRefreshOptions {
  timeoutMs?: number;
  /** Reserva el estado `checking` para preflights que realmente bloquean una acción. */
  showChecking?: boolean;
}

/**
 * Una corrida usa Gestión de Camas al inicio (informe de egresos) y de nuevo
 * en la fase clínica (CUDYR/egresos), varios minutos después si el usuario se
 * detiene en la revisión. Si el token temporal vence antes, esos pacientes
 * quedaban con «fuente clínica incompleta» a mitad de corrida; mejor pedir la
 * renovación ANTES de partir.
 */
export const GESTION_CAMAS_MIN_REMAINING_SECONDS = 240;
export const FICHA_MEDICO_MIN_REMAINING_SECONDS = 240;
/** Dos latidos perdidos (2 × 3 min) más un margen breve: el último verde deja de ser confiable. */
export const RAYEN_EXTENSION_HEALTH_LEASE_MS = 420_000;
/** Reintento activo tras una conexión caída, con espera creciente para no saturar. */
export const RAYEN_EXTENSION_HEALTH_RECOVERY_BASE_DELAY_MS = 3_000;
export const RAYEN_EXTENSION_HEALTH_RECOVERY_MAX_DELAY_MS = 30_000;
export const RAYEN_EXTENSION_MINIMUM_VERSION = '0.48.61';

export const rayenExtensionHealthRecoveryDelayMs = (attempt: number): number =>
  Math.min(
    RAYEN_EXTENSION_HEALTH_RECOVERY_MAX_DELAY_MS,
    RAYEN_EXTENSION_HEALTH_RECOVERY_BASE_DELAY_MS * 2 ** Math.max(0, attempt)
  );

const CHECKING_STATE: RayenExtensionHealthState = {
  connection: 'checking',
  report: null,
  message: 'Comprobando conexión…',
  canSync: false,
};

export const isRayenHealthFresh = (checkedAt: string, now = Date.now()): boolean => {
  const age = now - Date.parse(checkedAt);
  return age >= 0 && age < RAYEN_EXTENSION_HEALTH_LEASE_MS;
};

export const expireRayenExtensionHealthState = (
  previous: RayenExtensionHealthState,
  now = Date.now()
): RayenExtensionHealthState => {
  const report = previous.report;
  if (!report || previous.connection === 'incompatible') return previous;
  if (isRayenHealthFresh(report.checkedAt, now)) return previous;
  const staleMessage =
    'La señal de la extensión Eloísa dejó de actualizarse. Comprueba la extensión y las pestañas abiertas.';
  return {
    connection: 'offline',
    report: {
      ...report,
      fichaMedico: { ...report.fichaMedico, status: 'stale', message: staleMessage },
      gestionCamas: { ...report.gestionCamas, status: 'stale', message: staleMessage },
    },
    message: staleMessage,
    canSync: false,
  };
};

/** Razones que dicen «no pude comprobar», no «esta sesión terminó». */
const UNCONFIRMED_SOURCE_REASONS: ReadonlySet<string> = new Set([
  'relay_disconnected',
  'session_unverified',
]);

const isUnconfirmedSourceFailure = (next: RayenExtensionHealthState): boolean => {
  if (!next.report) return next.connection === 'offline';
  if (next.connection !== 'blocked' || !next.blockedBy) return false;
  const source = next.report[next.blockedBy];
  return source.status === 'stale' && UNCONFIRMED_SOURCE_REASONS.has(source.reason ?? '');
};

/**
 * Un sondeo perdido no es una desconexión. Con la pestaña fuente en segundo plano o Rayen lento,
 * una comprobación puede agotar su tiempo con la sesión intacta (visto el 01-11: tres cortes falsos
 * en 18 min, de 2 a 55 s). Mientras el último diagnóstico bueno siga dentro de su arriendo, se
 * conserva: el corte real lo declara `expireRayenExtensionHealthState` al vencer ese arriendo, y
 * una pestaña cerrada o una sesión vencida se muestran de inmediato. Sincronizar comprueba aparte.
 */
export const absorbTransientHealthFailure = (
  previous: RayenExtensionHealthState,
  next: RayenExtensionHealthState,
  now = Date.now()
): RayenExtensionHealthState => {
  if (!isUnconfirmedSourceFailure(next)) return next;
  const previousReport = previous.report;
  if (!previousReport || previous.connection !== 'ready') return next;
  return isRayenHealthFresh(previousReport.checkedAt, now) ? previous : next;
};

const deriveHealthState = (
  report: RayenExtensionHealthReport | null,
  error?: string
): RayenExtensionHealthState => {
  if (!report) {
    return {
      connection: 'offline',
      report: null,
      message: error ?? 'La extensión Eloísa no está disponible.',
      canSync: false,
    };
  }

  const version = report.version.split('.').map(Number);
  const minimum = RAYEN_EXTENSION_MINIMUM_VERSION.split('.').map(Number);
  const differentSegment =
    Array.from(
      { length: Math.max(version.length, minimum.length) },
      (_, index) => (version[index] ?? 0) - (minimum[index] ?? 0)
    ).find(difference => difference !== 0) ?? 0;
  const validVersion = isRayenExtensionVersion(report.version);
  const outdated = validVersion && differentSegment < 0;
  if (!validVersion || outdated || report.protocolVersion !== RAYEN_EXTENSION_PROTOCOL_VERSION) {
    return {
      connection: 'incompatible',
      report,
      message: outdated
        ? `Actualiza la extensión Eloísa a la versión ${RAYEN_EXTENSION_MINIMUM_VERSION} o superior para sincronizar.`
        : 'Recarga HHR después de guardar tus cambios para volver a comprobar la conexión con Eloísa.',
      canSync: false,
    };
  }

  report = normalizeHealthExpiry(report);

  if (report.fichaMedico.status !== 'ready') {
    return {
      connection: 'blocked',
      blockedBy: 'fichaMedico',
      report,
      message: report.fichaMedico.message,
      canSync: false,
    };
  }

  // Vigencia de Ficha Médico: mismo criterio que Gestión de Camas.
  const fichaMedicoRemainingSeconds = report.fichaMedico.remainingSeconds;
  if (
    typeof fichaMedicoRemainingSeconds === 'number' &&
    Number.isFinite(fichaMedicoRemainingSeconds) &&
    fichaMedicoRemainingSeconds < FICHA_MEDICO_MIN_REMAINING_SECONDS
  ) {
    const minutes = Math.max(1, Math.ceil(fichaMedicoRemainingSeconds / 60));
    return {
      connection: 'blocked',
      blockedBy: 'fichaMedico',
      report,
      message:
        fichaMedicoRemainingSeconds <= 0
          ? 'La sesión de Ficha Médico venció. Vuelve a iniciar sesión en Eloísa (Ficha Médico) y reintenta.'
          : `La sesión de Ficha Médico vence en ~${minutes} min y no alcanzaría a cubrir la ` +
            'sincronización. Vuelve a iniciar sesión en Eloísa (Ficha Médico) y reintenta.',
      canSync: false,
    };
  }

  if (report.gestionCamas.status !== 'ready') {
    return {
      connection: 'blocked',
      blockedBy: 'gestionCamas',
      report,
      message: `${report.gestionCamas.message} Se requieren Ficha Médico y Gestión de Camas para sincronizar.`,
      canSync: false,
    };
  }

  const gestionCamasRemainingSeconds = report.gestionCamas.remainingSeconds;
  if (
    typeof gestionCamasRemainingSeconds === 'number' &&
    Number.isFinite(gestionCamasRemainingSeconds) &&
    gestionCamasRemainingSeconds < GESTION_CAMAS_MIN_REMAINING_SECONDS
  ) {
    const minutes = Math.max(1, Math.ceil(gestionCamasRemainingSeconds / 60));
    return {
      connection: 'blocked',
      blockedBy: 'gestionCamas',
      report,
      message:
        gestionCamasRemainingSeconds <= 0
          ? 'La sesión de Gestión de Camas venció. Renuévala desde Conexiones en el Centro HHR de la pestaña de Eloísa y vuelve a intentar.'
          : `La sesión de Gestión de Camas vence en ~${minutes} min y no alcanzaría a cubrir la ` +
            'sincronización. Renuévala desde Conexiones en el Centro HHR de la pestaña de Eloísa y vuelve a intentar.',
      canSync: false,
    };
  }

  const camasInBackground = report.gestionCamas.pageState === 'login';
  // Check before returning to the action. The expiry timer only covers a future lapse.
  return expireRayenExtensionHealthState({
    connection: 'ready',
    report,
    message: camasInBackground
      ? `Extensión Eloísa v${report.version} operativa; Gestión de Camas disponible en segundo plano.`
      : `Extensión Eloísa v${report.version} operativa.`,
    canSync: true,
  });
};

export const useRayenExtensionHealth = () => {
  const [health, setHealth] = useState<RayenExtensionHealthState>(CHECKING_STATE);
  const requestSequence = useRef(0);
  // Espejo síncrono del estado: `refresh` necesita el último diagnóstico bueno para
  // decidir si absorbe un fallo transitorio, sin depender del ciclo de render.
  const latestHealth = useRef(health);
  const recoveryAttempts = useRef(0);
  // A newer source failure revokes this attempt even if passive polling later reports green.
  const activePreflight = useRef<{ invalidated: boolean } | null>(null);
  const publishHealth = useCallback((next: RayenExtensionHealthState): void => {
    latestHealth.current = next;
    if (!next.canSync && activePreflight.current) activePreflight.current.invalidated = true;
    setHealth(next);
  }, []);

  useEffect(() => {
    latestHealth.current = health;
  }, [health]);

  const refresh = useCallback(
    async (
      options: RayenExtensionHealthRefreshOptions = {}
    ): Promise<RayenExtensionHealthState> => {
      // A shorter passive deadline must not cancel the action sharing the extension probe.
      if (
        !options.showChecking &&
        activePreflight.current &&
        !activePreflight.current.invalidated
      ) {
        return { ...CHECKING_STATE, report: latestHealth.current.report };
      }
      const sequence = ++requestSequence.current;
      const preflight = options.showChecking ? { invalidated: false } : null;
      if (preflight) {
        if (activePreflight.current) activePreflight.current.invalidated = true;
        activePreflight.current = preflight;
      }
      setHealth(previous =>
        !options.showChecking && previous.connection === 'ready' && previous.report
          ? previous
          : {
              ...previous,
              connection: 'checking',
              message: 'Comprobando conexión…',
              canSync: false,
            }
      );
      try {
        const result = await (options.showChecking
          ? requestRayenExtensionHealth(options.timeoutMs, { verifySessions: true })
          : requestRayenExtensionHealth(options.timeoutMs));
        const next = deriveHealthState(result.report, result.error);
        const unverifiedPreflight =
          options.showChecking && next.canSync && result.report?.syncPreflight !== true;
        const applied: RayenExtensionHealthState = unverifiedPreflight
          ? {
              connection: 'blocked',
              report: result.report,
              canSync: false,
              message: 'Las dos conexiones todavía no se comprobaron. Vuelve a intentar.',
            }
          : options.showChecking
            ? next
            : absorbTransientHealthFailure(latestHealth.current, next);
        if (preflight?.invalidated) {
          const current = latestHealth.current;
          const blocked: RayenExtensionHealthState = current.canSync
            ? {
                ...current,
                connection: 'blocked',
                canSync: false,
                message:
                  'La conexión cambió durante la comprobación. Vuelve a sincronizar para verificar ambas fuentes.',
              }
            : current;
          if (activePreflight.current === preflight && current.canSync) publishHealth(blocked);
          return blocked;
        }
        if (
          sequence === requestSequence.current ||
          (preflight && activePreflight.current === preflight)
        )
          publishHealth(applied);
        return applied;
      } finally {
        if (preflight && activePreflight.current === preflight) activePreflight.current = null;
      }
    },
    [publishHealth]
  );

  const adoptReport = useCallback(
    (report: RayenExtensionHealthReport): RayenExtensionHealthState => {
      requestSequence.current += 1;
      const next = deriveHealthState(report);
      publishHealth(next);
      return next;
    },
    [publishHealth]
  );

  useEffect(() => {
    const sequence = ++requestSequence.current;
    let active = true;
    let refreshTimer: number | null = null;
    void requestRayenExtensionHealth().then(result => {
      if (active && sequence === requestSequence.current) {
        publishHealth(deriveHealthState(result.report, result.error));
      }
    });
    const scheduleRefresh = (): void => {
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
      if (document.hidden) return;
      refreshTimer = window.setTimeout(() => {
        refreshTimer = null;
        if (!document.hidden) void refresh();
      }, 100);
    };
    window.addEventListener('focus', scheduleRefresh);
    window.addEventListener('online', scheduleRefresh);
    document.addEventListener('visibilitychange', scheduleRefresh);
    // La extensión empuja el estado sola (latido + transiciones de sesión):
    // un push fresco manda sobre cualquier chequeo en vuelo más antiguo.
    const unsubscribePush = subscribeToRayenExtensionHealthPush(report => {
      requestSequence.current += 1;
      const next = deriveHealthState(report);
      // Una sincronización en comprobación quiere la verdad, no el último verde.
      publishHealth(
        activePreflight.current ? next : absorbTransientHealthFailure(latestHealth.current, next)
      );
    });
    return () => {
      active = false;
      if (activePreflight.current) activePreflight.current.invalidated = true;
      activePreflight.current = null;
      requestSequence.current += 1;
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
      window.removeEventListener('focus', scheduleRefresh);
      window.removeEventListener('online', scheduleRefresh);
      document.removeEventListener('visibilitychange', scheduleRefresh);
      unsubscribePush();
    };
  }, [publishHealth, refresh]);

  // Recuperación activa: mientras la conexión no esté sana, la propia página reintenta
  // sola con espera creciente. Antes sólo se reintentaba al enfocar la pestaña, de modo
  // que un corte pasajero se veía como permanente hasta que el usuario intervinía.
  useEffect(() => {
    if (health.connection === 'ready') {
      recoveryAttempts.current = 0;
      return undefined;
    }
    if (health.connection === 'checking') return undefined;
    const timer = window.setTimeout(() => {
      // Al volver a la pestaña, visibilitychange comprueba el estado vigente.
      if (document.hidden) return;
      recoveryAttempts.current += 1;
      void refresh({ showChecking: false });
    }, rayenExtensionHealthRecoveryDelayMs(recoveryAttempts.current));
    return () => window.clearTimeout(timer);
  }, [health.connection, refresh]);

  useEffect(() => {
    const checkedAtText = health.report?.checkedAt;
    if (!checkedAtText) return undefined;
    const checkedAt = Date.parse(checkedAtText);
    const delay = Number.isFinite(checkedAt)
      ? Math.max(0, checkedAt + RAYEN_EXTENSION_HEALTH_LEASE_MS - Date.now())
      : 0;
    const timer = window.setTimeout(() => {
      setHealth(previous =>
        previous.report?.checkedAt === checkedAtText
          ? expireRayenExtensionHealthState(previous)
          : previous
      );
    }, delay + 10);
    return () => window.clearTimeout(timer);
  }, [health.report?.checkedAt]);

  useEffect(() => {
    const report = health.report;
    if (!report) return undefined;
    const nextExpiry = [report.fichaMedico, report.gestionCamas]
      .filter(source => source.status === 'ready')
      .map(source => source.expiresAt)
      .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
    if (!nextExpiry.length) return undefined;
    const timer = window.setTimeout(
      () => {
        setHealth(previous => (previous.report === report ? deriveHealthState(report) : previous));
      },
      Math.min(2_147_483_647, Math.max(0, Math.min(...nextExpiry) - Date.now()) + 10)
    );
    return () => window.clearTimeout(timer);
  }, [health.report]);

  return { ...health, refresh, adoptReport };
};

export { deriveHealthState };
