/**
 * Client-side environment variable validation using Zod.
 *
 * Firebase vars are required in DEV (loaded from .env) but optional in PROD
 * (fetched at runtime from the Netlify `firebase-config` function).
 */
import * as z from 'zod/mini';
import { createScopedLogger } from '@/services/utils/loggerScope';

const envValidatorLogger = createScopedLogger('EnvValidator');

/* ── Helpers ────────────────────────────────────────────────────────── */

const nonEmpty = z.string().check(z.minLength(1));
const optionalStr = z._default(z.optional(z.string()), '');

// In DEV, Firebase vars come from .env; in PROD they come from Netlify Function at runtime
const isDevMode = typeof import.meta !== 'undefined' && import.meta.env?.DEV === true;

/* ── Schema ─────────────────────────────────────────────────────────── */

const clientEnvSchema = z.object({
  /* ── Firebase — required only in DEV (prod loads at runtime) ─────── */
  VITE_FIREBASE_API_KEY: isDevMode ? nonEmpty : optionalStr,
  VITE_FIREBASE_API_KEY_B64: optionalStr,
  VITE_FIREBASE_AUTH_DOMAIN: isDevMode ? nonEmpty : optionalStr,
  VITE_FIREBASE_PROJECT_ID: isDevMode ? nonEmpty : optionalStr,
  VITE_FIREBASE_STORAGE_BUCKET: isDevMode ? nonEmpty : optionalStr,
  VITE_FIREBASE_MESSAGING_SENDER_ID: isDevMode ? nonEmpty : optionalStr,
  VITE_FIREBASE_APP_ID: isDevMode ? nonEmpty : optionalStr,
  VITE_FIREBASE_APP_CHECK_SITE_KEY: optionalStr,
  VITE_FIREBASE_APP_CHECK_PROVIDER: z.optional(z.enum(['recaptcha-v3', 'recaptcha-enterprise'])),
  VITE_FIREBASE_APP_CHECK_DEBUG_TOKEN: optionalStr,

  /* ── AI providers (local dev keys) ──────────────────────────────── */
  VITE_LOCAL_GEMINI_API_KEY: optionalStr,
  VITE_LOCAL_OPENAI_API_KEY: optionalStr,
  VITE_LOCAL_ANTHROPIC_API_KEY: optionalStr,
  VITE_LOCAL_AI_PROVIDER: z.optional(z.enum(['gemini', 'openai', 'anthropic'])),

  /* ── Email / endpoints ──────────────────────────────────────────── */
  VITE_ALLOW_DEV_EMAIL_SEND: optionalStr,
  VITE_CENSUS_EMAIL_ENDPOINT: optionalStr,

  /* ── Emulators ──────────────────────────────────────────────────── */
  VITE_FUNCTIONS_EMULATOR_HOST: optionalStr,
  VITE_AUTH_EMULATOR_HOST: optionalStr,
  VITE_FIRESTORE_EMULATOR_HOST: optionalStr,
  VITE_DOCUMENT_SCANNER_LOCAL_QUEUE_EMAIL: optionalStr,
  VITE_DOCUMENT_SCANNER_LOCAL_QUEUE_PASSWORD: optionalStr,

  /* ── Auth behaviour overrides ───────────────────────────────────── */
  VITE_AUTH_PREFER_REDIRECT_ON_LOCALHOST: optionalStr,
  VITE_AUTH_AUTO_REDIRECT_FALLBACK: optionalStr,

  /* ── Debug / E2E ─────────────────────────────────────────────── */
  VITE_DEBUG_REPOSITORY: optionalStr,
  VITE_E2E_MODE: optionalStr,

  /* ── Telemetry ──────────────────────────────────────────────────── */
  VITE_OPERATIONAL_TELEMETRY_ENDPOINT: optionalStr,
  VITE_OPERATIONAL_TELEMETRY_SAMPLE_RATE: optionalStr,
});

/* ── Public types ───────────────────────────────────────────────────── */

export type ValidatedClientEnv = z.infer<typeof clientEnvSchema>;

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

/* ── Validate ───────────────────────────────────────────────────────── */

export function validateClientEnv(): ClientEnvValidationResult {
  // Static accesses let Vite include only the settings validated here.
  const raw = {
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

  const result = clientEnvSchema.safeParse(raw);

  if (result.success) {
    return { success: true, env: result.data };
  }

  const issues = result.error.issues.map(issue => {
    const path = issue.path.map(String).join('.');
    return `${path}: ${issue.message}`;
  });

  // Log a clear table so the developer can immediately see what is missing
  envValidatorLogger.error(
    `Validación de variables de entorno falló:\n${issues.map(i => `  ✗ ${i}`).join('\n')}`
  );

  return { success: false, issues };
}
