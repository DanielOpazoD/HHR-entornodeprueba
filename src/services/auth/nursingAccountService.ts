import { isFunctionsReloadRequired } from '@/services/firebase-runtime/functionsModuleLoader';
import type { ManagedUserRole } from '@/shared/access/roleAccessMatrix';
import {
  browserSessionPersistence,
  setPersistence,
  signInWithEmailAndPassword,
} from 'firebase/auth';
import type { Functions } from 'firebase/functions';
import { defaultAuthRuntime } from '@/services/firebase-runtime/authRuntime';
import { isSessionPersistenceConfigured } from '@/services/firebase-runtime/firebaseServiceBootstrap';
import { defaultFunctionsRuntime } from '@/services/firebase-runtime/functionsRuntime';
import {
  invokeSantiagoPreferredCallable,
  shouldPreferSantiagoForRegionEnv,
} from '@/services/firebase-runtime/santiagoCallableRouter';
import { recordOperationalTelemetry } from '@/services/observability/operationalTelemetryRecorder';
import {
  clearConfirmedAuthRole,
  clearRecentAuthRoleLookups,
  prepareCredentialSignInRole,
  getCredentialSignInRole,
  rememberConfirmedAuthRole,
} from './authRoleLookup';
import { getLogoutRevision, waitForPendingLogout } from './authLogoutState';
import { captureSessionProfessionalIdentity } from '@/services/user-profile/sessionProfessionalIdentity';
import {
  runSessionStorageTransition,
  SESSION_GENERATION_KEY,
} from '@/services/session/sessionStorageTransition';

export interface NursingAccount {
  uid: string;
  name: string;
  rut: string;
  role: ManagedUserRole;
  recoveryEmail?: string;
  canEnable?: boolean;
  deletedAt?: number | null;
  status: 'provisioning' | 'pending' | 'setting_password' | 'active' | 'suspended' | 'retired';
  createdAt: number;
  updatedAt: number;
  recoveryRequired: boolean;
}
export interface NursingAccountList {
  accounts: NursingAccount[];
  individualOnly: boolean;
  recentAudit: { id: string; actorUid: string; targetUid: string; action: string; at: number }[];
}

const WAVE4_SANTIAGO_ACCOUNT_CALLABLES = new Set([
  'createNursingAccount',
  'listNursingAccounts',
  'manageNursingAccount',
  'enableIndividualAccounts',
  'activateNursingAccount',
  'requestNursingPasswordRecovery',
  'resetNursingPassword',
  'changeNursingPassword',
]);

// The SDK reports these when a regional endpoint gave no usable answer (network or CORS-less
// platform failure, timeout) or failed unexpectedly. Credential and rate-limit rejections are final.
const REGIONAL_SIGN_IN_FALLBACK_CODES = new Set([
  'functions/internal',
  'functions/unavailable',
  'functions/deadline-exceeded',
]);

const invokeAccountCallable = async <T>(
  functions: Functions,
  callableName: string,
  data: Record<string, unknown>
): Promise<T> => {
  const { httpsCallable } = await import('firebase/functions');
  const response = await httpsCallable<Record<string, unknown>, T>(functions, callableName, {
    timeout: 60000,
  })(data);
  return response.data;
};

export const callAccount = async <T>(
  name: string,
  data: Record<string, unknown> = {}
): Promise<T> => {
  const requestedRegion = import.meta.env.VITE_ACCOUNT_FUNCTIONS_REGION;
  if (WAVE4_SANTIAGO_ACCOUNT_CALLABLES.has(name)) {
    return invokeSantiagoPreferredCallable<Record<string, unknown>, T>(data, {
      santiagoName: `${name}Santiago`,
      fallbackName: name,
      timeoutMs: 60000,
      runtime: defaultFunctionsRuntime,
      preferSantiago: shouldPreferSantiagoForRegionEnv(
        requestedRegion,
        defaultFunctionsRuntime.getProjectId?.()
      ),
    });
  }
  const defaultRegion =
    import.meta.env.VITE_FIREBASE_PROJECT_ID === 'hhr-pruebas'
      ? 'southamerica-west1'
      : 'us-central1';
  const signInRegion =
    requestedRegion === undefined || requestedRegion === ''
      ? defaultRegion
      : requestedRegion === 'southamerica-east1' || requestedRegion === 'southamerica-west1'
        ? requestedRegion
        : 'us-central1';
  if (name !== 'signInWithRut' || signInRegion === 'us-central1') {
    return invokeAccountCallable<T>(await defaultFunctionsRuntime.getFunctions(), name, data);
  }
  const callableName = signInRegion === 'southamerica-west1' ? 'signInWithRutSantiago' : name;
  try {
    return await invokeAccountCallable<T>(
      await defaultFunctionsRuntime.getRegionalFunctions(signInRegion),
      callableName,
      data
    );
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    if (typeof code !== 'string' || !REGIONAL_SIGN_IN_FALLBACK_CODES.has(code)) throw error;
    // Sign-in changes no credential, so the US callable can run the same request again; it costs
    // one more rate-limit attempt. The event keeps a regional outage visible behind the fallback.
    try {
      recordOperationalTelemetry({
        category: 'auth',
        operation: 'rut_sign_in_region_fallback',
        status: 'degraded',
        runtimeState: 'recoverable',
        context: {
          region: signInRegion,
          errorCode: code,
          isOnline: typeof window !== 'undefined' ? window.navigator.onLine : null,
        },
        issues: [`Ingreso por RUT: ${signInRegion} no disponible (${code}); se reintentó en US.`],
      });
    } catch {
      // Telemetry must never cost the user the fallback sign-in.
    }
    return invokeAccountCallable<T>(await defaultFunctionsRuntime.getFunctions(), name, data);
  }
};

export interface InitialAccountSetup {
  requiresSetup: true;
  activationToken: string;
}

export const establishNursingSession = async (
  action:
    'signInWithRut' | 'activateNursingAccount' | 'changeNursingPassword' | 'resetNursingPassword',
  data: Record<string, unknown>,
  isCurrent: () => boolean = () => true
): Promise<void | InitialAccountSetup> => {
  await defaultAuthRuntime.ready;
  // A logout still under way would leave this sign-in with its user, generation and token.
  await waitForPendingLogout();
  const closureRevision = getLogoutRevision();
  const isRequestCurrent = () => isCurrent() && closureRevision === getLogoutRevision();
  const auth = defaultAuthRuntime.auth;
  const initialUser = auth.currentUser;
  const generation = localStorage.getItem(SESSION_GENERATION_KEY);
  const response = await callAccount<{ credentialEmail: string } | InitialAccountSetup>(action, {
    ...data,
    apiKey: auth.app.options.apiKey,
  });
  if ('requiresSetup' in response) {
    if (
      !isRequestCurrent() ||
      auth.currentUser !== initialUser ||
      localStorage.getItem(SESSION_GENERATION_KEY) !== generation
    ) {
      throw new Error('La sesión cambió; vuelve a iniciar sesión.');
    }
    return response;
  }
  await runSessionStorageTransition(async () => {
    if (
      !isRequestCurrent() ||
      auth.currentUser !== initialUser ||
      localStorage.getItem(SESSION_GENERATION_KEY) !== generation
    ) {
      throw new Error('La sesión cambió; vuelve a iniciar sesión.');
    }
    clearRecentAuthRoleLookups();
    if (!isSessionPersistenceConfigured(auth)) {
      await setPersistence(auth, browserSessionPersistence);
    }
    clearConfirmedAuthRole();
    const finishRole =
      action === 'signInWithRut'
        ? prepareCredentialSignInRole(response, isRequestCurrent)
        : () => {};
    try {
      const result = await signInWithEmailAndPassword(
        auth,
        response.credentialEmail,
        String(data.password)
      );
      const isResultCurrent = () => auth.currentUser === result.user && isRequestCurrent();
      if (isResultCurrent()) {
        const role = getCredentialSignInRole(result.user);
        if (role) await rememberConfirmedAuthRole(result.user, role, isResultCurrent);
        captureSessionProfessionalIdentity({
          uid: result.user.uid,
          name: result.user.displayName ?? '',
          rut: data.rut,
        });
      }
    } finally {
      finishRole();
    }
  });
};

export const accountErrorMessage = (
  error: unknown,
  action?: 'sign-in' | 'admin-list' | 'admin-manage'
): string => {
  if (!navigator.onLine) return 'Sin conexión.';
  if (isFunctionsReloadRequired())
    return 'Recarga la aplicación para restablecer el acceso. Los cambios pendientes se conservan.';
  const code = (error as { code?: string })?.code;
  if (code === 'functions/resource-exhausted') return 'Demasiados intentos. Espera unos minutos.';
  if (action === 'sign-in') {
    return code && REGIONAL_SIGN_IN_FALLBACK_CODES.has(code)
      ? 'El acceso no está disponible en este momento. Inténtalo nuevamente.'
      : 'No se pudo validar el acceso. Revisa tu RUT y tu contraseña e inténtalo de nuevo.';
  }
  if (action === 'admin-list') {
    if (code === 'functions/failed-precondition')
      return 'Vuelve a ingresar para administrar accesos.';
    return 'No se pudo cargar la lista de usuarios. Revisa la conexión y vuelve a intentarlo.';
  }
  if (code === 'functions/failed-precondition')
    return 'Vuelve a ingresar para administrar accesos.';
  if (code === 'functions/already-exists')
    return 'El RUT ya tiene una cuenta. Revisa su estado en la lista.';
  if (action === 'admin-manage') {
    if (code === 'functions/invalid-argument')
      return 'Revisa los datos ingresados e inténtalo nuevamente.';
    return 'No se pudo completar la operación. Revisa la conexión y vuelve a intentarlo.';
  }
  if (code === 'functions/unavailable')
    return 'La recuperación por correo no está disponible ahora. Contacta al administrador.';
  if (code === 'functions/invalid-argument')
    return 'Revisa el correo y la clave: mínimo 6 caracteres, una mayúscula y un número.';
  return 'No se pudo validar el acceso o el código. Revisa los datos o solicita un nuevo código.';
};
