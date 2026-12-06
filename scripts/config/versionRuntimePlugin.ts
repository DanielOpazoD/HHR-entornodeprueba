import { createRequire } from 'node:module';
import type { Plugin, ViteDevServer } from 'vite';

export interface VersionInfo {
  version: string;
  buildDate: string;
}

export interface RuntimeContractInfo {
  backendRuntimeContractVersion: number;
  minSupportedClientRuntimeContractVersion: number;
  supportedSchemaVersion: number;
  legacySchemaFloorVersion: number;
}

interface VersionResponse {
  setHeader(name: string, value: string): void;
  end(body: string): void;
}

const VERSION_ASSET = 'version.json';
const VERSION_ROUTE = `/${VERSION_ASSET}`;
const RUNTIME_CONTRACT_ASSET = 'runtime-contract.json';
const RUNTIME_CONTRACT_ROUTE = `/${RUNTIME_CONTRACT_ASSET}`;

const requireFromHere = createRequire(import.meta.url);
const readDefaultRuntimeContractInfo = (): RuntimeContractInfo => {
  const contract = requireFromHere('../../functions/lib/runtime/runtimeContract.js') as {
    BACKEND_RUNTIME_CONTRACT_VERSION: number;
    MIN_SUPPORTED_CLIENT_RUNTIME_CONTRACT_VERSION: number;
    SUPPORTED_SCHEMA_VERSION: number;
    LEGACY_SCHEMA_FLOOR_VERSION: number;
  };
  return {
    backendRuntimeContractVersion: contract.BACKEND_RUNTIME_CONTRACT_VERSION,
    minSupportedClientRuntimeContractVersion:
      contract.MIN_SUPPORTED_CLIENT_RUNTIME_CONTRACT_VERSION,
    supportedSchemaVersion: contract.SUPPORTED_SCHEMA_VERSION,
    legacySchemaFloorVersion: contract.LEGACY_SCHEMA_FLOOR_VERSION,
  };
};

export const serializeVersionInfo = (versionInfo: VersionInfo): string =>
  JSON.stringify(versionInfo, null, 2);

export const serializeRuntimeContractInfo = (contractInfo: RuntimeContractInfo): string =>
  JSON.stringify(contractInfo, null, 2);

export const writeVersionResponse = (response: VersionResponse, versionInfo: VersionInfo): void => {
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.end(serializeVersionInfo(versionInfo));
};

export const writeRuntimeContractResponse = (
  response: VersionResponse,
  contractInfo: RuntimeContractInfo
): void => {
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.end(serializeRuntimeContractInfo(contractInfo));
};

/** Serve build version + runtime contract in dev and emit both static JSON files in builds. */
export const versionRuntimePlugin = (
  versionInfo: VersionInfo,
  runtimeContractInfo: RuntimeContractInfo = readDefaultRuntimeContractInfo()
): Plugin => ({
  name: 'version-runtime',
  buildStart() {
    console.log(`[versionRuntimePlugin] Prepared version.json: ${versionInfo.version}`);
  },
  configureServer(server: ViteDevServer) {
    server.middlewares.use(VERSION_ROUTE, (_request, response) => {
      writeVersionResponse(response, versionInfo);
    });
    server.middlewares.use(RUNTIME_CONTRACT_ROUTE, (_request, response) => {
      writeRuntimeContractResponse(response, runtimeContractInfo);
    });
  },
  generateBundle() {
    this.emitFile({
      type: 'asset',
      fileName: VERSION_ASSET,
      source: serializeVersionInfo(versionInfo),
    });
    this.emitFile({
      type: 'asset',
      fileName: RUNTIME_CONTRACT_ASSET,
      source: serializeRuntimeContractInfo(runtimeContractInfo),
    });
  },
});
