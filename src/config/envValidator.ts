/**
 * Client-side environment variable validation (zero-dependency pure TS so
 * `vendor-zod` stays out of the pre-login `app-bootstrap` startup bundle).
 *
 * Firebase vars are required in DEV (loaded from .env) but optional in PROD
 * (fetched at runtime from the Netlify `firebase-config` function).
 */
import { createScopedLogger } from '@/services/utils/loggerScope';

const envValidatorLogger = createScopedLogger('EnvValidator');

/* ── Public types ───────────────────────────────────────────────────── */

export type AppCheckProviderEnv = 'recaptcha-v3' | 'recaptcha-enterprise';
export type LocalAiProviderEnv = 'gemini' | 'openai' | 'anthropic';

export interface ValidatedClientEnv {
  VITE_FIREBASE_API_KEY: string;
  VITE_FIREBASE_API_KEY_B64: string;
  VITE_FIREBASE_AUTH_DOMAIN: string;
  VITE_FIREBASE_PROJECT_ID: string;
  VITE_FIREBASE_STORAGE_BUCKET: string;
  VITE_FIREBASE_MESSAGING_SENDER_ID: string;
  VITE_FIREBASE_APP_ID: string;
  VITE_FIREBASE_APP_CHECK_SITE_KEY: string;
  VITE_FIREBASE_APP_CHECK_PROVIDER: AppCheckProviderEnv | undefined;
  VITE_FIREBASE_APP_CHECK_DEBUG_TOKEN: string;
  VITE_LOCAL_GEMINI_API_KEY: string;
  VITE_LOCAL_OPENAI_API_KEY: string;
  VITE_LOCAL_ANTHROPIC_API_KEY: string;
  VITE_LOCAL_AI_PROVIDER: LocalAiProviderEnv | undefined;
  VITE_ALLOW_DEV_EMAIL_SEND: string;
  VITE_CENSUS_EMAIL_ENDPOINT: string;
  VITE_FUNCTIONS_EMULATOR_HOST: string;
  VITE_AUTH_EMULATOR_HOST: string;
  VITE_FIRESTORE_EMULATOR_HOST: string;
  VITE_DOCUMENT_SCANNER_LOCAL_QUEUE_EMAIL: string;
  VITE_DOCUMENT_SCANNER_LOCAL_QUEUE_PASSWORD: string;
  VITE_AUTH_PREFER_REDIRECT_ON_LOCALHOST: string;
  VITE_AUTH_AUTO_REDIRECT_FALLBACK: string;
  VITE_DEBUG_REPOSITORY: string;
  VITE_E2E_MODE: string;
  VITE_OPERATIONAL_TELEMETRY_ENDPOINT: string;
  VITE_OPERATIONAL_TELEMETRY_SAMPLE_RATE: string;
}

export interface ClientEnvValidationOk {
  success: true;
  env: ValidatedClientEnv;
  issues?: undefined;
}

export interface ClientEnvValidationFail {
  success: false;
  env?: undefined;
  issues: string[];
}

export type ClientEnvValidationResult = ClientEnvValidationOk | ClientEnvValidationFail;

/* ── Helpers ────────────────────────────────────────────────────────── */

const APP_CHECK_PROVIDERS = new Set<string>(['recaptcha-v3', 'recaptcha-enterprise']);
const LOCAL_AI_PROVIDERS = new Set<string>(['gemini', 'openai', 'anthropic']);

const DEV_REQUIRED_FIREBASE_KEYS: ReadonlyArray<keyof ValidatedClientEnv> = [
  'VITE_FIREBASE_API_KEY',
  'VITE_FIREBASE_AUTH_DOMAIN',
  'VITE_FIREBASE_PROJECT_ID',
  'VITE_FIREBASE_STORAGE_BUCKET',
  'VITE_FIREBASE_MESSAGING_SENDER_ID',
  'VITE_FIREBASE_APP_ID',
];

const readOptionalString = (
  key: string,
  value: unknown,
  issues: string[],
  requiredNonEmpty = false
): string => {
  if (value === undefined) {
    if (requiredNonEmpty) {
      issues.push(`${key}: Required`);
    }
    return '';
  }
  if (typeof value !== 'string') {
    issues.push(`${key}: Expected string`);
    return '';
  }
  if (requiredNonEmpty && value.length === 0) {
    issues.push(`${key}: Must not be empty`);
  }
  return value;
};

const readOptionalEnum = <T extends string>(
  key: string,
  value: unknown,
  allowed: ReadonlySet<string>,
  issues: string[]
): T | undefined => {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string' || !allowed.has(value)) {
    issues.push(`${key}: Invalid enum value (expected ${[...allowed].join(' | ')})`);
    return undefined;
  }
  return value as T;
};

/* ── Validate ───────────────────────────────────────────────────────── */

export function validateClientEnv(): ClientEnvValidationResult {
  // In DEV, Firebase vars come from .env; in PROD they come from Netlify Function at runtime
  const isDevMode = typeof import.meta !== 'undefined' && import.meta.env?.DEV === true;

  // Static accesses let Vite include only the settings validated here.
  const raw: Record<string, unknown> = {
    VITE_FIREBASE_API_KEY: import.meta.env.VITE_FIREBASE_API_KEY,
    VITE_FIREBASE_API_KEY_B64: import.meta.env.VITE_FIREBASE_API_KEY_B64,
    VITE_FIREBASE_AUTH_DOMAIN: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
    VITE_FIREBASE_PROJECT_ID: import.meta.env.VITE_FIREBASE_PROJECT_ID,
    VITE_FIREBASE_STORAGE_BUCKET: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
    VITE_FIREBASE_MESSAGING_SENDER_ID: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
    VITE_FIREBASE_APP_ID: import.meta.env.VITE_FIREBASE_APP_ID,
    VITE_FIREBASE_APP_CHECK_SITE_KEY: import.meta.env.VITE_FIREBASE_APP_CHECK_SITE_KEY,
    VITE_FIREBASE_APP_CHECK_PROVIDER: import.meta.env.VITE_FIREBASE_APP_CHECK_PROVIDER,
    // The provider name is not a secret and stays validated in every build.
    VITE_LOCAL_AI_PROVIDER: import.meta.env.VITE_LOCAL_AI_PROVIDER,
    // Developer-machine secrets: a production build drops these reads, so a value present in the
    // build environment never reaches the published bundle.
    ...(import.meta.env.DEV
      ? {
          VITE_FIREBASE_APP_CHECK_DEBUG_TOKEN: import.meta.env.VITE_FIREBASE_APP_CHECK_DEBUG_TOKEN,
          VITE_LOCAL_GEMINI_API_KEY: import.meta.env.VITE_LOCAL_GEMINI_API_KEY,
          VITE_LOCAL_OPENAI_API_KEY: import.meta.env.VITE_LOCAL_OPENAI_API_KEY,
          VITE_LOCAL_ANTHROPIC_API_KEY: import.meta.env.VITE_LOCAL_ANTHROPIC_API_KEY,
          VITE_DOCUMENT_SCANNER_LOCAL_QUEUE_EMAIL: import.meta.env
            .VITE_DOCUMENT_SCANNER_LOCAL_QUEUE_EMAIL,
          VITE_DOCUMENT_SCANNER_LOCAL_QUEUE_PASSWORD: import.meta.env
            .VITE_DOCUMENT_SCANNER_LOCAL_QUEUE_PASSWORD,
        }
      : {}),
    VITE_ALLOW_DEV_EMAIL_SEND: import.meta.env.VITE_ALLOW_DEV_EMAIL_SEND,
    VITE_CENSUS_EMAIL_ENDPOINT: import.meta.env.VITE_CENSUS_EMAIL_ENDPOINT,
    VITE_FUNCTIONS_EMULATOR_HOST: import.meta.env.VITE_FUNCTIONS_EMULATOR_HOST,
    VITE_AUTH_EMULATOR_HOST: import.meta.env.VITE_AUTH_EMULATOR_HOST,
    VITE_FIRESTORE_EMULATOR_HOST: import.meta.env.VITE_FIRESTORE_EMULATOR_HOST,
    VITE_AUTH_PREFER_REDIRECT_ON_LOCALHOST: import.meta.env.VITE_AUTH_PREFER_REDIRECT_ON_LOCALHOST,
    VITE_AUTH_AUTO_REDIRECT_FALLBACK: import.meta.env.VITE_AUTH_AUTO_REDIRECT_FALLBACK,
    VITE_DEBUG_REPOSITORY: import.meta.env.VITE_DEBUG_REPOSITORY,
    VITE_E2E_MODE: import.meta.env.VITE_E2E_MODE,
    VITE_OPERATIONAL_TELEMETRY_ENDPOINT: import.meta.env.VITE_OPERATIONAL_TELEMETRY_ENDPOINT,
    VITE_OPERATIONAL_TELEMETRY_SAMPLE_RATE: import.meta.env.VITE_OPERATIONAL_TELEMETRY_SAMPLE_RATE,
  };

  const issues: string[] = [];
  const isDevRequired = (key: keyof ValidatedClientEnv): boolean =>
    isDevMode && DEV_REQUIRED_FIREBASE_KEYS.includes(key);

  const env: ValidatedClientEnv = {
    VITE_FIREBASE_API_KEY: readOptionalString(
      'VITE_FIREBASE_API_KEY',
      raw.VITE_FIREBASE_API_KEY,
      issues,
      isDevRequired('VITE_FIREBASE_API_KEY')
    ),
    VITE_FIREBASE_API_KEY_B64: readOptionalString(
      'VITE_FIREBASE_API_KEY_B64',
      raw.VITE_FIREBASE_API_KEY_B64,
      issues
    ),
    VITE_FIREBASE_AUTH_DOMAIN: readOptionalString(
      'VITE_FIREBASE_AUTH_DOMAIN',
      raw.VITE_FIREBASE_AUTH_DOMAIN,
      issues,
      isDevRequired('VITE_FIREBASE_AUTH_DOMAIN')
    ),
    VITE_FIREBASE_PROJECT_ID: readOptionalString(
      'VITE_FIREBASE_PROJECT_ID',
      raw.VITE_FIREBASE_PROJECT_ID,
      issues,
      isDevRequired('VITE_FIREBASE_PROJECT_ID')
    ),
    VITE_FIREBASE_STORAGE_BUCKET: readOptionalString(
      'VITE_FIREBASE_STORAGE_BUCKET',
      raw.VITE_FIREBASE_STORAGE_BUCKET,
      issues,
      isDevRequired('VITE_FIREBASE_STORAGE_BUCKET')
    ),
    VITE_FIREBASE_MESSAGING_SENDER_ID: readOptionalString(
      'VITE_FIREBASE_MESSAGING_SENDER_ID',
      raw.VITE_FIREBASE_MESSAGING_SENDER_ID,
      issues,
      isDevRequired('VITE_FIREBASE_MESSAGING_SENDER_ID')
    ),
    VITE_FIREBASE_APP_ID: readOptionalString(
      'VITE_FIREBASE_APP_ID',
      raw.VITE_FIREBASE_APP_ID,
      issues,
      isDevRequired('VITE_FIREBASE_APP_ID')
    ),
    VITE_FIREBASE_APP_CHECK_SITE_KEY: readOptionalString(
      'VITE_FIREBASE_APP_CHECK_SITE_KEY',
      raw.VITE_FIREBASE_APP_CHECK_SITE_KEY,
      issues
    ),
    VITE_FIREBASE_APP_CHECK_PROVIDER: readOptionalEnum<AppCheckProviderEnv>(
      'VITE_FIREBASE_APP_CHECK_PROVIDER',
      raw.VITE_FIREBASE_APP_CHECK_PROVIDER,
      APP_CHECK_PROVIDERS,
      issues
    ),
    VITE_FIREBASE_APP_CHECK_DEBUG_TOKEN: readOptionalString(
      'VITE_FIREBASE_APP_CHECK_DEBUG_TOKEN',
      raw.VITE_FIREBASE_APP_CHECK_DEBUG_TOKEN,
      issues
    ),
    VITE_LOCAL_GEMINI_API_KEY: readOptionalString(
      'VITE_LOCAL_GEMINI_API_KEY',
      raw.VITE_LOCAL_GEMINI_API_KEY,
      issues
    ),
    VITE_LOCAL_OPENAI_API_KEY: readOptionalString(
      'VITE_LOCAL_OPENAI_API_KEY',
      raw.VITE_LOCAL_OPENAI_API_KEY,
      issues
    ),
    VITE_LOCAL_ANTHROPIC_API_KEY: readOptionalString(
      'VITE_LOCAL_ANTHROPIC_API_KEY',
      raw.VITE_LOCAL_ANTHROPIC_API_KEY,
      issues
    ),
    VITE_LOCAL_AI_PROVIDER: readOptionalEnum<LocalAiProviderEnv>(
      'VITE_LOCAL_AI_PROVIDER',
      raw.VITE_LOCAL_AI_PROVIDER,
      LOCAL_AI_PROVIDERS,
      issues
    ),
    VITE_ALLOW_DEV_EMAIL_SEND: readOptionalString(
      'VITE_ALLOW_DEV_EMAIL_SEND',
      raw.VITE_ALLOW_DEV_EMAIL_SEND,
      issues
    ),
    VITE_CENSUS_EMAIL_ENDPOINT: readOptionalString(
      'VITE_CENSUS_EMAIL_ENDPOINT',
      raw.VITE_CENSUS_EMAIL_ENDPOINT,
      issues
    ),
    VITE_FUNCTIONS_EMULATOR_HOST: readOptionalString(
      'VITE_FUNCTIONS_EMULATOR_HOST',
      raw.VITE_FUNCTIONS_EMULATOR_HOST,
      issues
    ),
    VITE_AUTH_EMULATOR_HOST: readOptionalString(
      'VITE_AUTH_EMULATOR_HOST',
      raw.VITE_AUTH_EMULATOR_HOST,
      issues
    ),
    VITE_FIRESTORE_EMULATOR_HOST: readOptionalString(
      'VITE_FIRESTORE_EMULATOR_HOST',
      raw.VITE_FIRESTORE_EMULATOR_HOST,
      issues
    ),
    VITE_DOCUMENT_SCANNER_LOCAL_QUEUE_EMAIL: readOptionalString(
      'VITE_DOCUMENT_SCANNER_LOCAL_QUEUE_EMAIL',
      raw.VITE_DOCUMENT_SCANNER_LOCAL_QUEUE_EMAIL,
      issues
    ),
    VITE_DOCUMENT_SCANNER_LOCAL_QUEUE_PASSWORD: readOptionalString(
      'VITE_DOCUMENT_SCANNER_LOCAL_QUEUE_PASSWORD',
      raw.VITE_DOCUMENT_SCANNER_LOCAL_QUEUE_PASSWORD,
      issues
    ),
    VITE_AUTH_PREFER_REDIRECT_ON_LOCALHOST: readOptionalString(
      'VITE_AUTH_PREFER_REDIRECT_ON_LOCALHOST',
      raw.VITE_AUTH_PREFER_REDIRECT_ON_LOCALHOST,
      issues
    ),
    VITE_AUTH_AUTO_REDIRECT_FALLBACK: readOptionalString(
      'VITE_AUTH_AUTO_REDIRECT_FALLBACK',
      raw.VITE_AUTH_AUTO_REDIRECT_FALLBACK,
      issues
    ),
    VITE_DEBUG_REPOSITORY: readOptionalString(
      'VITE_DEBUG_REPOSITORY',
      raw.VITE_DEBUG_REPOSITORY,
      issues
    ),
    VITE_E2E_MODE: readOptionalString('VITE_E2E_MODE', raw.VITE_E2E_MODE, issues),
    VITE_OPERATIONAL_TELEMETRY_ENDPOINT: readOptionalString(
      'VITE_OPERATIONAL_TELEMETRY_ENDPOINT',
      raw.VITE_OPERATIONAL_TELEMETRY_ENDPOINT,
      issues
    ),
    VITE_OPERATIONAL_TELEMETRY_SAMPLE_RATE: readOptionalString(
      'VITE_OPERATIONAL_TELEMETRY_SAMPLE_RATE',
      raw.VITE_OPERATIONAL_TELEMETRY_SAMPLE_RATE,
      issues
    ),
  };

  if (issues.length === 0) {
    return { success: true, env };
  }

  // Log a clear table so the developer can immediately see what is missing
  envValidatorLogger.error(
    `Validación de variables de entorno falló:\n${issues.map(i => `  ✗ ${i}`).join('\n')}`
  );

  return { success: false, issues };
}
