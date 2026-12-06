#!/usr/bin/env node

import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';

const projectRoot = process.cwd();
const requireFromScript = createRequire(import.meta.url);
const aliasExtensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];

const fail = message => {
  console.error(`[netlify-function-dev-smoke] ${message}`);
  process.exit(1);
};

const resolveTsconfigAliasPath = importPath => {
  const basePath = path.resolve(projectRoot, importPath.replace(/^@\//, 'src/'));
  if (fs.existsSync(basePath)) return basePath;

  for (const extension of aliasExtensions) {
    const candidate = `${basePath}${extension}`;
    if (fs.existsSync(candidate)) return candidate;
  }

  for (const extension of aliasExtensions) {
    const candidate = path.join(basePath, `index${extension}`);
    if (fs.existsSync(candidate)) return candidate;
  }

  return basePath;
};

const outputDir = path.join(os.tmpdir(), 'hhr-netlify-functions-dev-smoke');
fs.mkdirSync(outputDir, { recursive: true });
const outputFile = path.join(outputDir, `eloisa-drift-alert-${Date.now()}.cjs`);

await build({
  absWorkingDir: projectRoot,
  bundle: true,
  entryPoints: [path.resolve(projectRoot, 'netlify/functions/eloisa-drift-alert.ts')],
  format: 'cjs',
  outfile: outputFile,
  platform: 'node',
  target: 'node22',
  plugins: [
    {
      name: 'hhr-smoke-tsconfig-paths',
      setup(esbuild) {
        esbuild.onResolve({ filter: /^@\// }, args => ({
          path: resolveTsconfigAliasPath(args.path),
        }));
      },
    },
  ],
});

const loadedModule = requireFromScript(outputFile);
if (typeof loadedModule.default !== 'function') {
  fail('eloisa-drift-alert default handler was not loaded');
}

const response = await loadedModule.default(
  new Request('https://hhr-hospitalizados.app/.netlify/functions/eloisa-drift-alert', {
    method: 'GET',
  }),
  {
    ip: '127.0.0.1',
    site: { url: 'https://hhr-hospitalizados.app' },
    deploy: { id: 'local', context: 'deploy-preview', published: false },
  }
);

if (response.status !== 405) {
  fail(`expected 405 smoke response, received ${response.status}`);
}

console.log('[netlify-function-dev-smoke] OK eloisa-drift-alert loads locally');
