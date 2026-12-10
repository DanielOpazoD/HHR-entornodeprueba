#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

import { build } from 'esbuild';
import { isDirectCliEntry } from './lib/cliEntry.mjs';

export const readNetlifyExternalModules = root => {
  const content = fs.readFileSync(path.join(root, 'netlify.toml'), 'utf8');
  const match = content.match(/external_node_modules\s*=\s*\[([^\]]*)\]/m);
  if (!match) return [];

  return match[1]
    .split(',')
    .map(part => part.trim().replace(/^"|"$/g, ''))
    .filter(Boolean);
};

export const buildFunctionBundle = async ({ root, entryPoint, outDir }) => {
  const name = path.basename(entryPoint, path.extname(entryPoint));
  const outputPath = path.resolve(outDir, `${name}.cjs`);
  const result = await build({
    absWorkingDir: path.resolve(root),
    entryPoints: [path.resolve(root, entryPoint)],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    write: true,
    outfile: outputPath,
    tsconfig: path.join(root, 'tsconfig.json'),
    external: readNetlifyExternalModules(root),
    metafile: true,
    logLevel: 'silent',
  });
  const source = fs.readFileSync(outputPath);
  const googleApis = Object.keys(result.metafile.inputs).flatMap(input => {
    const api = input
      .replaceAll('\\', '/')
      .match(/(?:^|\/)googleapis\/build\/src\/apis\/([^/]+)\//)?.[1];
    return api ? [api] : [];
  });
  const externalImports = Object.values(result.metafile.outputs).flatMap(output =>
    output.imports.filter(item => item.external).map(item => item.path)
  );

  return {
    name,
    path: outputPath,
    bytes: source.length,
    gzipBytes: gzipSync(source).length,
    sha256: createHash('sha256').update(source).digest('hex'),
    googleApis: [...new Set(googleApis)].sort(),
    externalImports: [...new Set(externalImports)].sort(),
  };
};

/** Netlify ships modern-API functions (a default export) as ESM traced by nft, not bundled. */
export const usesModernFunctionApi = source => /^export\s+default\b/m.test(source);

/** Leaves every import that resolves into node_modules as an import, the way nft ships it. */
const keepNodeModulesAsImports = {
  name: 'keep-node-modules-as-imports',
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /^[^./]/ }, async args => {
      if (args.pluginData?.probing) return undefined;
      const resolved = await pluginBuild.resolve(args.path, {
        kind: args.kind,
        importer: args.importer,
        resolveDir: args.resolveDir,
        pluginData: { probing: true },
      });
      if (resolved.errors.length > 0 || !resolved.path.split(path.sep).includes('node_modules')) {
        return undefined;
      }
      return { path: args.path, external: true };
    });
  },
};

/**
 * Builds a modern-API function as Netlify runs it: its own sources inlined, packages resolved by
 * Node's ESM loader at runtime. A CJS bundle hides ESM-only failures such as directory imports.
 */
export const buildModernFunctionEsmArtifact = async ({ root, entryPoint, outDir }) => {
  const name = path.basename(entryPoint, path.extname(entryPoint));
  const outputPath = path.resolve(outDir, `${name}.mjs`);
  await build({
    absWorkingDir: path.resolve(root),
    entryPoints: [path.resolve(root, entryPoint)],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    write: true,
    outfile: outputPath,
    tsconfig: path.join(root, 'tsconfig.json'),
    plugins: [keepNodeModulesAsImports],
    logLevel: 'silent',
  });
  return { name, path: outputPath };
};

/** Imports an ESM artifact in a fresh Node process: null when it loads, else the first error line. */
export const loadEsmArtifact = artifactPath => {
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `await import(${JSON.stringify(pathToFileURL(artifactPath).href)});`,
    ],
    { cwd: path.dirname(artifactPath), encoding: 'utf8', env: { PATH: process.env.PATH ?? '' } }
  );
  if (result.status === 0) return null;
  const firstError = (result.stderr || result.stdout || 'unknown load failure')
    .split('\n')
    .find(line => /Error|ERR_/.test(line));
  return (firstError ?? 'unknown load failure').trim();
};

const runNetlifyFunctionsBundleCli = async () => {
  const ROOT = process.cwd();
  const FUNCTIONS_DIR = path.join(ROOT, 'netlify', 'functions');
  const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hhr-netlify-bundle-'));
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(TMP_DIR, 'node_modules'), 'junction');

  const entryPoints = fs
    .readdirSync(FUNCTIONS_DIR)
    .filter(fileName => /\.(ts|js)$/.test(fileName))
    .map(fileName => path.join(FUNCTIONS_DIR, fileName))
    .sort();

  if (entryPoints.length === 0) {
    console.error('[netlify-functions-bundle] No entrypoints found in netlify/functions');
    process.exit(1);
  }

  const failures = [];
  const esmLoads = [];

  try {
    for (const entryPoint of entryPoints) {
      try {
        await buildFunctionBundle({ root: ROOT, entryPoint, outDir: TMP_DIR });
      } catch (error) {
        const errors = Array.isArray(error?.errors)
          ? error.errors.map(item => item.text).join('; ')
          : error instanceof Error
            ? error.message
            : 'Unknown bundling error';
        failures.push(`${path.relative(ROOT, entryPoint)} -> ${errors}`);
      }
    }

    for (const entryPoint of entryPoints) {
      if (!usesModernFunctionApi(fs.readFileSync(entryPoint, 'utf8'))) continue;
      const name = path.basename(entryPoint, path.extname(entryPoint));
      try {
        const artifact = await buildModernFunctionEsmArtifact({
          root: ROOT,
          entryPoint,
          outDir: path.join(TMP_DIR, 'esm'),
        });
        const loadError = loadEsmArtifact(artifact.path);
        esmLoads.push({ name, loaded: loadError === null });
        if (loadError) failures.push(`${name}: does not load as ESM on Netlify -> ${loadError}`);
      } catch (error) {
        failures.push(
          `${name}: ESM build failed -> ${error instanceof Error ? error.message : error}`
        );
      }
    }
  } finally {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  }

  if (failures.length > 0) {
    console.error('[netlify-functions-bundle] Bundling failures detected:');
    for (const failure of failures) {
      console.error(`- ${failure}`);
    }
    process.exit(1);
  }

  console.log(
    `[netlify-functions-bundle] OK (${entryPoints.length} entrypoints; ${esmLoads.length} ESM loads).`
  );
};

if (isDirectCliEntry(import.meta.url)) {
  await runNetlifyFunctionsBundleCli();
}
