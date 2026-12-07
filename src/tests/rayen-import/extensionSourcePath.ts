import path from 'node:path';

export const extensionDirectory = path.resolve(
  process.cwd(),
  'node_modules',
  '@hhr',
  'eloisa-extension',
  'extension'
);
export const extensionPackageRoot = path.dirname(extensionDirectory);

export const resolveExtensionPath = (...segments: string[]): string =>
  path.join(extensionDirectory, ...segments);
