/**
 * Pure 0-PHI hospital feature promotion policy.
 *
 * Three promotion stages let administrators develop, pilot safely, and promote
 * optional modules without shipping dead UI to clinical teams:
 * - `hidden`: disabled across the hospital
 * - `admin`: visible only to administrator accounts (live validation / pilot)
 * - `active`: enabled for clinical teams
 */
import type { UserRole } from '@/types/authRoleTypes';
import { isAdminAppRole } from './operationalAccessPolicy';

export const ACTIVE_FEATURES_POLICY_SCHEMA_VERSION = 1 as const;

export const ACTIVE_FEATURE_KEYS = [
  'clinicalExplorer',
  'documentScanner',
  'woundCare',
  'transferPaperwork',
] as const;

export type ActiveFeatureKey = (typeof ACTIVE_FEATURE_KEYS)[number];

export const ACTIVE_FEATURE_STAGES = ['hidden', 'admin', 'active'] as const;

export type ActiveFeatureStage = (typeof ACTIVE_FEATURE_STAGES)[number];

export type ActiveFeatureStages = Record<ActiveFeatureKey, ActiveFeatureStage>;

export interface ActiveFeaturesPolicy {
  schemaVersion: typeof ACTIVE_FEATURES_POLICY_SCHEMA_VERSION;
  revision: number;
  features: ActiveFeatureStages;
  updatedAt?: string | null;
}

export interface ActiveFeatureLink {
  label: string;
  href: string;
}

export interface ActiveFeatureMeta {
  key: ActiveFeatureKey;
  label: string;
  description: string;
  defaultStage: ActiveFeatureStage;
  links?: readonly ActiveFeatureLink[];
}

export const ACTIVE_FEATURES_CATALOG: readonly ActiveFeatureMeta[] = [
  {
    key: 'clinicalExplorer',
    label: 'Explorador clínico',
    description:
      'Vista consolidada por paciente (laboratorio, imágenes, evoluciones y descarga) desde el censo.',
    defaultStage: 'hidden',
  },
  {
    key: 'documentScanner',
    label: 'Escáner de documentos',
    description:
      'Captura móvil por QR y bandeja temporal de documentos escaneados para carga asistida.',
    defaultStage: 'hidden',
    links: [
      { label: 'Bandeja pendientes', href: '/documentos/pendientes' },
      { label: 'Demo móvil QR', href: '/documentos/escanear-demo' },
    ],
  },
  {
    key: 'woundCare',
    label: 'Registro clínico audiovisual',
    description:
      'Registro fotográfico y consentimiento audiovisual por episodio desde Entrega de Turno.',
    defaultStage: 'hidden',
  },
  {
    key: 'transferPaperwork',
    label: 'Formularios de traslado',
    description:
      'Paquetes de documentación clínica previa al traslado en Censo y configuración de destinos.',
    defaultStage: 'active',
  },
] as const;

export const DEFAULT_ACTIVE_FEATURE_STAGES: ActiveFeatureStages = {
  clinicalExplorer: 'hidden',
  documentScanner: 'hidden',
  woundCare: 'hidden',
  transferPaperwork: 'active',
};

export const DEFAULT_ACTIVE_FEATURES_POLICY: ActiveFeaturesPolicy = {
  schemaVersion: ACTIVE_FEATURES_POLICY_SCHEMA_VERSION,
  revision: 0,
  features: { ...DEFAULT_ACTIVE_FEATURE_STAGES },
  updatedAt: null,
};

const STAGE_SET: ReadonlySet<string> = new Set(ACTIVE_FEATURE_STAGES);

const isValidStage = (value: unknown): value is ActiveFeatureStage =>
  typeof value === 'string' && STAGE_SET.has(value);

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

export const normalizeActiveFeaturesPolicy = (raw: unknown): ActiveFeaturesPolicy => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      schemaVersion: ACTIVE_FEATURES_POLICY_SCHEMA_VERSION,
      revision: 0,
      features: { ...DEFAULT_ACTIVE_FEATURE_STAGES },
      updatedAt: null,
    };
  }
  const obj = raw as Record<string, unknown>;
  const revision =
    typeof obj.revision === 'number' && Number.isInteger(obj.revision) && obj.revision >= 0
      ? obj.revision
      : 0;
  const rawFeatures =
    obj.features && typeof obj.features === 'object' && !Array.isArray(obj.features)
      ? (obj.features as Record<string, unknown>)
      : {};
  const features = { ...DEFAULT_ACTIVE_FEATURE_STAGES };
  for (const key of ACTIVE_FEATURE_KEYS) {
    const candidate = rawFeatures[key];
    if (isValidStage(candidate)) {
      features[key] = candidate;
    }
  }
  return {
    schemaVersion: ACTIVE_FEATURES_POLICY_SCHEMA_VERSION,
    revision,
    features,
    updatedAt: toIsoTimestamp(obj.updatedAt),
  };
};

export const isActiveFeatureEnabledForRole = (
  policy: ActiveFeaturesPolicy,
  featureKey: ActiveFeatureKey,
  role?: UserRole | string
): boolean => {
  const stage = policy.features[featureKey];
  if (stage === 'active') return true;
  if (stage === 'admin') return isAdminAppRole(role);
  return false;
};

export const areActiveFeatureStagesEqual = (
  a: ActiveFeatureStages,
  b: ActiveFeatureStages
): boolean => ACTIVE_FEATURE_KEYS.every(key => a[key] === b[key]);
