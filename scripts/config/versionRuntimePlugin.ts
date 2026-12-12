import type { Plugin, ViteDevServer } from 'vite';
import {
  BACKEND_RUNTIME_CONTRACT_VERSION,
  MIN_SUPPORTED_CLIENT_RUNTIME_CONTRACT_VERSION,
} from '../../src/constants/runtimeContracts';
import { CURRENT_SCHEMA_VERSION, LEGACY_SCHEMA_VERSION } from '../../src/constants/version';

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

const readDefaultRuntimeContractInfo = (): RuntimeContractInfo => ({
  backendRuntimeContractVersion: BACKEND_RUNTIME_CONTRACT_VERSION,
  minSupportedClientRuntimeContractVersion: MIN_SUPPORTED_CLIENT_RUNTIME_CONTRACT_VERSION,
  supportedSchemaVersion: CURRENT_SCHEMA_VERSION,
  legacySchemaFloorVersion: LEGACY_SCHEMA_VERSION,
});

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
  // Keep the release timestamp out of shared JS and its transitive chunk hashes.
  transformIndexHtml() {
    return [{ tag: 'meta', attrs: { name: 'hhr-build-version', content: versionInfo.version } }];
  },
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
