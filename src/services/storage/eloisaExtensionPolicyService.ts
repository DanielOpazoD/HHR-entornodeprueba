/**
 * Role-differentiated 0-PHI feature policy for the Eloísa Chrome extension.
 * Persisted in Firestore (`hospitals/{hospitalId}/settings/eloisaExtensionPolicy`) with
 * server-verified admin-only writes (`isAdmin()` + monotonic `revision`) and pushed to the
 * local extension bridge when authenticated.
 */
import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { SETTINGS_DOCS, getSettingsDocPath } from '@/constants/firestorePaths';
import { defaultFirestoreServiceRuntime } from '@/services/storage/firestore/firestoreServiceRuntime';
import type { FirestoreServiceRuntimePort } from '@/services/storage/firestore/firestoreServiceRuntime';
import {
  readFirestoreDocument,
  subscribeToFirestoreDocument,
} from '@/services/storage/firestore/firestoreDocumentStore';
import { postExtensionMessage } from '@/services/transport/postExtensionMessage';
import { isE2ELocalOnlySyncForced } from '@/shared/runtime/e2eRuntime';

export const ELOISA_EXTENSION_MODULE_KEYS = [
  'worklists',
  'chart',
  'evolution',
  'treatment',
  'exams',
  'documents',
  'nursing',
] as const;

export type EloisaExtensionModuleKey = (typeof ELOISA_EXTENSION_MODULE_KEYS)[number];
export type EloisaExtensionRoleKey = 'medical' | 'nursing' | 'unknown';
export type EloisaExtensionRoleModules = Record<EloisaExtensionModuleKey, boolean>;

export interface EloisaExtensionPolicy {
  schemaVersion: 1;
  revision: number;
  minVersion: string;
  medical: EloisaExtensionRoleModules;
  nursing: EloisaExtensionRoleModules;
  unknown: EloisaExtensionRoleModules;
  updatedAt?: string | null;
}

export interface EloisaExtensionModuleMeta {
  key: EloisaExtensionModuleKey;
  label: string;
  description: string;
}

export const ELOISA_EXTENSION_MODULES: readonly EloisaExtensionModuleMeta[] = [
  {
    key: 'worklists',
    label: 'Listas de trabajo',
    description: 'Listas médica y de enfermería compactas, columnas, CUDYR e impresión rápida.',
  },
  {
    key: 'chart',
    label: 'Ficha clínica y navegación',
    description:
      'Resumen compacto, barra del paciente, selector de camas, alergias y signos vitales.',
  },
  {
    key: 'evolution',
    label: 'Evolución clínica',
    description:
      'Editor mejorado, ventanas flotantes, borradores locales, lector y protocolo operatorio.',
  },
  {
    key: 'treatment',
    label: 'Tratamiento y cuidados',
    description: 'Plan de tratamiento ampliado, modal de fármacos y Ejecución de cuidados.',
  },
  {
    key: 'exams',
    label: 'Exámenes',
    description: 'Tarjeta de laboratorio en resumen, órdenes combinadas y módulos Lab/Imágenes.',
  },
  {
    key: 'documents',
    label: 'Documentos y recetas',
    description: 'Recetas, indicaciones hospitalizadas y acciones de alta corregida/epicrisis.',
  },
  {
    key: 'nursing',
    label: 'Enfermería y turno',
    description: 'Entrega de turno, escalas Braden/Caídas, Mis plantillas y recordatorios.',
  },
] as const;

export const DEFAULT_ELOISA_EXTENSION_POLICY: EloisaExtensionPolicy = {
  schemaVersion: 1,
  revision: 0,
  minVersion: '0.48.976',
  medical: {
    worklists: true,
    chart: true,
    evolution: true,
    treatment: true,
    exams: true,
    documents: true,
    nursing: false,
  },
  nursing: {
    worklists: true,
    chart: true,
    evolution: true,
    treatment: true,
    exams: true,
    documents: true,
    nursing: true,
  },
  unknown: {
    worklists: true,
    chart: true,
    evolution: false,
    treatment: true,
    exams: true,
    documents: true,
    nursing: false,
  },
  updatedAt: null,
};

export const CONSERVATIVE_ELOISA_EXTENSION_POLICY: Omit<
  EloisaExtensionPolicy,
  'schemaVersion' | 'revision' | 'minVersion' | 'updatedAt'
> = {
  medical: {
    worklists: true,
    chart: true,
    evolution: false,
    treatment: false,
    exams: true,
    documents: true,
    nursing: false,
  },
  nursing: {
    worklists: true,
    chart: true,
    evolution: false,
    treatment: false,
    exams: true,
    documents: true,
    nursing: true,
  },
  unknown: {
    worklists: false,
    chart: false,
    evolution: false,
    treatment: false,
    exams: true,
    documents: true,
    nursing: false,
  },
};

const ADMIN_PILOT_STORAGE_KEY = 'hhr_eloisa_admin_pilot_v1';

const normalizeRoleModules = (
  raw: unknown,
  fallback: EloisaExtensionRoleModules
): EloisaExtensionRoleModules => {
  const source =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    worklists: typeof source.worklists === 'boolean' ? source.worklists : fallback.worklists,
    chart: typeof source.chart === 'boolean' ? source.chart : fallback.chart,
    evolution: typeof source.evolution === 'boolean' ? source.evolution : fallback.evolution,
    treatment: typeof source.treatment === 'boolean' ? source.treatment : fallback.treatment,
    exams: typeof source.exams === 'boolean' ? source.exams : fallback.exams,
    documents: typeof source.documents === 'boolean' ? source.documents : fallback.documents,
    nursing: typeof source.nursing === 'boolean' ? source.nursing : fallback.nursing,
  };
};

const toIsoTimestamp = (value: unknown): string | null => {
  if (!value) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && value !== null && 'toDate' in value) {
    const maybeDate = (value as { toDate?: () => Date }).toDate?.();
    if (maybeDate instanceof Date && !Number.isNaN(maybeDate.getTime())) {
      return maybeDate.toISOString();
    }
  }
  return null;
};

export const normalizeEloisaExtensionPolicy = (raw: unknown): EloisaExtensionPolicy => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ...DEFAULT_ELOISA_EXTENSION_POLICY,
      medical: { ...DEFAULT_ELOISA_EXTENSION_POLICY.medical },
      nursing: { ...DEFAULT_ELOISA_EXTENSION_POLICY.nursing },
      unknown: { ...DEFAULT_ELOISA_EXTENSION_POLICY.unknown },
    };
  }
  const obj = raw as Record<string, unknown>;
  const revision =
    typeof obj.revision === 'number' && Number.isInteger(obj.revision) && obj.revision >= 0
      ? obj.revision
      : 0;
  const minVersion =
    typeof obj.minVersion === 'string' && /^[0-9]+\.[0-9]+\.[0-9]+$/.test(obj.minVersion.trim())
      ? obj.minVersion.trim()
      : DEFAULT_ELOISA_EXTENSION_POLICY.minVersion;
  return {
    schemaVersion: 1,
    revision,
    minVersion,
    medical: normalizeRoleModules(obj.medical, DEFAULT_ELOISA_EXTENSION_POLICY.medical),
    nursing: normalizeRoleModules(obj.nursing, DEFAULT_ELOISA_EXTENSION_POLICY.nursing),
    unknown: normalizeRoleModules(obj.unknown, DEFAULT_ELOISA_EXTENSION_POLICY.unknown),
    updatedAt: toIsoTimestamp(obj.updatedAt),
  };
};

export const readLocalAdminPilotPreference = (): boolean => {
  try {
    return (
      typeof window !== 'undefined' && window.localStorage?.getItem(ADMIN_PILOT_STORAGE_KEY) === '1'
    );
  } catch {
    return false;
  }
};

export const writeLocalAdminPilotPreference = (enabled: boolean): void => {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    if (enabled) window.localStorage.setItem(ADMIN_PILOT_STORAGE_KEY, '1');
    else window.localStorage.removeItem(ADMIN_PILOT_STORAGE_KEY);
  } catch {
    // Ignore restricted storage contexts.
  }
};

export const pushEloisaExtensionPolicyToBridge = (
  policy: EloisaExtensionPolicy,
  options: { isAdmin?: boolean; adminPilotAllOn?: boolean } = {}
): void => {
  if (typeof window === 'undefined') return;
  const adminSession = Boolean(options.isAdmin);
  const adminPilot = Boolean(adminSession && options.adminPilotAllOn);
  try {
    postExtensionMessage({
      type: 'HHR_RAYEN_EXTENSION_POLICY_SYNC',
      policy: {
        schemaVersion: 1,
        revision: policy.revision,
        minVersion: policy.minVersion,
        medical: { ...policy.medical },
        nursing: { ...policy.nursing },
        unknown: { ...policy.unknown },
      },
      adminSession,
      adminPilot,
    });
  } catch {
    // Non-blocking when extension bridge is not installed.
  }
};

const getPolicyDocRef = (runtime: FirestoreServiceRuntimePort = defaultFirestoreServiceRuntime) =>
  doc(runtime.getDb(), getSettingsDocPath(SETTINGS_DOCS.ELOISA_EXTENSION_POLICY));

export const createEloisaExtensionPolicyService = (
  runtime: FirestoreServiceRuntimePort = defaultFirestoreServiceRuntime
) => ({
  async load(): Promise<EloisaExtensionPolicy> {
    try {
      const data = await readFirestoreDocument(runtime, getPolicyDocRef);
      return normalizeEloisaExtensionPolicy(data);
    } catch {
      return normalizeEloisaExtensionPolicy(null);
    }
  },
  async save(
    draft: Pick<EloisaExtensionPolicy, 'medical' | 'nursing' | 'unknown' | 'minVersion'>,
    adminUid: string
  ): Promise<EloisaExtensionPolicy> {
    if (!adminUid) throw new Error('Se requiere una sesión de administrador verificada.');
    const ref = getPolicyDocRef(runtime);
    const existing = await getDoc(ref);
    const currentRevision =
      existing.exists() && Number.isInteger(existing.data()?.revision)
        ? Number(existing.data()?.revision)
        : 0;
    const nextRevision = currentRevision + 1;
    const normalized = normalizeEloisaExtensionPolicy({
      schemaVersion: 1,
      revision: nextRevision,
      minVersion: draft.minVersion || DEFAULT_ELOISA_EXTENSION_POLICY.minVersion,
      medical: draft.medical,
      nursing: draft.nursing,
      unknown: draft.unknown,
    });
    await setDoc(ref, {
      schemaVersion: 1,
      revision: nextRevision,
      minVersion: normalized.minVersion,
      medical: normalized.medical,
      nursing: normalized.nursing,
      unknown: normalized.unknown,
      updatedAt: serverTimestamp(),
      updatedByUid: adminUid,
    });
    return { ...normalized, updatedAt: new Date().toISOString() };
  },
  subscribe(callback: (policy: EloisaExtensionPolicy) => void): () => void {
    if (isE2ELocalOnlySyncForced()) return () => {};
    return subscribeToFirestoreDocument({
      runtime,
      resolveRef: getPolicyDocRef,
      onData: data => callback(normalizeEloisaExtensionPolicy(data)),
      onError: () => callback(normalizeEloisaExtensionPolicy(null)),
    });
  },
});

const defaultService = createEloisaExtensionPolicyService();
export const loadEloisaExtensionPolicy = () => defaultService.load();
export const saveEloisaExtensionPolicy = (
  draft: Pick<EloisaExtensionPolicy, 'medical' | 'nursing' | 'unknown' | 'minVersion'>,
  adminUid: string
) => defaultService.save(draft, adminUid);
export const subscribeToEloisaExtensionPolicy = (
  callback: (policy: EloisaExtensionPolicy) => void
) => defaultService.subscribe(callback);
