import { resolveExtensionPath } from '../extensionSourcePath';
import { readFileSync } from 'node:fs';

/** Execute page bridges with the same origin dependency order as the manifest. */
export const readHhrBridgeSource = (file: string): string =>
  ['contratos/hhr-origin-policy.js', file]
    .map(name => readFileSync(resolveExtensionPath(name), 'utf8'))
    .join('\n');
