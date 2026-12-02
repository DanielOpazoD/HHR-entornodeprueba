const {
  BACKEND_RUNTIME_CONTRACT_VERSION,
  MIN_SUPPORTED_CLIENT_RUNTIME_CONTRACT_VERSION,
  SUPPORTED_SCHEMA_VERSION,
  LEGACY_SCHEMA_FLOOR_VERSION,
} = require('../../functions/lib/runtime/runtimeContract');

export const handler = async () => ({
  statusCode: 200,
  headers: {
    'Content-Type': 'application/json',
    // Deploy-bound constants: cache at Netlify Edge CDN (60 s fresh, 1 h SWR); deploys purge edge cache.
    'Cache-Control': 'no-cache',
    'CDN-Cache-Control': 'public, max-age=60, stale-while-revalidate=3600',
    'Netlify-CDN-Cache-Control': 'public, max-age=60, stale-while-revalidate=3600',
  },
  body: JSON.stringify({
    backendRuntimeContractVersion: BACKEND_RUNTIME_CONTRACT_VERSION,
    minSupportedClientRuntimeContractVersion: MIN_SUPPORTED_CLIENT_RUNTIME_CONTRACT_VERSION,
    supportedSchemaVersion: SUPPORTED_SCHEMA_VERSION,
    legacySchemaFloorVersion: LEGACY_SCHEMA_FLOOR_VERSION,
  }),
});
