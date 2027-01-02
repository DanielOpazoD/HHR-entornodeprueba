import { usesFirebaseGateway } from '@/services/firebase-runtime/firebaseGateway';
import { isFunctionsReloadRequired } from '@/services/firebase-runtime/functionsModuleLoader';
import type { ManagedUserRole } from '@/shared/access/roleAccessMatrix';
import {
  browserSessionPersistence,
  setPersistence,
  signInWithEmailAndPassword,
} from 'firebase/auth';
import { defaultAuthRuntime } from '@/services/firebase-runtime/authRuntime';
import { isSessionPersistenceConfigured } from '@/services/firebase-runtime/firebaseServiceBootstrap';
import { defaultFunctionsRuntime } from '@/services/firebase-runtime/functionsRuntime';
import { invokeSantiagoCallable } from '@/services/firebase-runtime/santiagoCallableRouter';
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
  requiresInitialPasswordOnEnable?: boolean;
  approvalVersion?: number | null;
  deletedAt?: number | null;
  status:
    | 'provisioning'
    | 'pending'
    | 'awaiting_approval'
    | 'setting_password'
    | 'active'
    | 'suspended'
    | 'retired';
  createdAt: number;
  updatedAt: number;
  recoveryRequired: boolean;
}
export interface NursingAccountList {
  accounts: NursingAccount[];
  individualOnly: boolean;
  writeUntil?: number;
  recentAudit: { id: string; actorUid: string; targetUid: string; action: string; at: number }[];
}

// The SDK reports these when the regional endpoint gave no usable answer (network or platform
// failure, timeout). Credential and rate-limit rejections remain distinct.
const SIGN_IN_UNAVAILABLE_CODES = new Set([
  'functions/internal',
  'functions/unavailable',
  'functions/deadline-exceeded',
]);

export const callAccount = async <T>(
  name: string,
  data: Record<string, unknown> = {}
): Promise<T> =>
  invokeSantiagoCallable<Record<string, unknown>, T>(data, {
    name: name.endsWith('Santiago') ? name : `${name}Santiago`,
    timeoutMs: 60000,
    runtime: defaultFunctionsRuntime,
  });

export type RegistrationPending = { awaitingApproval: true };
export interface InitialAccountSetup {
  requiresSetup: true;
  activationToken: string;
}

export const establishNursingSession = async (
  action:
    | 'signInWithRut'
    | 'activateNursingAccount'
    | 'changeNursingPassword'
    | 'resetNursingPassword',
  data: Record<string, unknown>,
  isCurrent: () => boolean = () => true
): Promise<void | InitialAccountSetup | RegistrationPending> => {
  await defaultAuthRuntime.ready;
  // A logout still under way would leave this sign-in with its user, generation and token.
  await waitForPendingLogout();
  const closureRevision = getLogoutRevision();
  const isRequestCurrent = () => isCurrent() && closureRevision === getLogoutRevision();
  const auth = defaultAuthRuntime.auth;
  const initialUser = auth.currentUser;
  const generation = localStorage.getItem(SESSION_GENERATION_KEY);
  const response = await callAccount<
    { credentialEmail: string } | InitialAccountSetup | RegistrationPending
  >(action, {
    ...data,
    apiKey: auth.app.options.apiKey,
  });
  if ('requiresSetup' in response || 'awaitingApproval' in response) {
    if (
      !isRequestCurrent() ||
      auth.currentUser !== initialUser ||
      localStorage.getItem(SESSION_GENERATION_KEY) !== generation
    ) {
      throw new Error('La sesión cambió; vuelve a iniciar sesión.');
    }
    return response;
  }
  const signedIn = await runSessionStorageTransition(async () => {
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
        captureSessionProfessionalIdentity({
          uid: result.user.uid,
          name: result.user.displayName ?? '',
          rut: data.rut,
        });
        return { user: result.user, role, isResultCurrent };
      }
      return null;
    } finally {
      finishRole();
    }
  });
  // Persist the confirmed F5 role outside the storage transition Web Lock so
  // onAuthStateChanged's reconcileAuthorizedSessionOwner does not stall behind
  // getIdTokenResult() during login admission.
  if (
    signedIn &&
    signedIn.isResultCurrent() &&
    (usesFirebaseGateway() || import.meta.env.VITE_HHR_DEVICE_ACCESS === 'true')
  ) {
    const { requireDeviceAccess } = await import('./deviceAccess');
    await requireDeviceAccess(signedIn.user);
  }
  if (signedIn?.role && signedIn.isResultCurrent()) {
    await rememberConfirmedAuthRole(signedIn.user, signedIn.role, signedIn.isResultCurrent);
  }
};

export const accountErrorMessage = (
  error: unknown,
  action?: 'sign-in' | 'admin-list' | 'admin-manage'
): string => {
  if (!navigator.onLine) return 'Sin conexión.';
  if (isFunctionsReloadRequired())
    return 'Recarga la aplicación para restablecer el acceso. Los cambios pendientes se conservan.';
  const reason = (error as { details?: { reason?: string } })?.details?.reason;
  if (reason === 'setup-stale')
    return 'La cuenta cambió. Actualiza la lista y revisa los datos antes de aprobar.';
  const code = (error as { code?: string })?.code;
  if (action === 'admin-list' && code === 'functions/resource-exhausted')
    return 'El padrón supera el límite de 500 cuentas. No se cargó una lista parcial.';
  if (action === 'admin-list' || action === 'admin-manage') {
    if (code === 'functions/permission-denied')
      return 'Se requiere una cuenta administradora con permisos vigentes.';
    if (code === 'functions/unauthenticated') return 'La sesión terminó. Vuelve a ingresar.';
  }
  if (code === 'functions/resource-exhausted') return 'Demasiados intentos. Espera unos minutos.';
  if (action === 'sign-in') {
    if (code?.startsWith('auth/device-') && error instanceof Error) return error.message;
    return code && SIGN_IN_UNAVAILABLE_CODES.has(code)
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
    return 'El RUT ya tiene una cuenta. Búscalo en la lista, incluidos los eliminados.';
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
