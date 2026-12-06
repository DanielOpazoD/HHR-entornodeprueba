#!/usr/bin/env node

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildFunctionBundle,
  buildModernFunctionEsmArtifact,
  loadEsmArtifact,
  usesModernFunctionApi,
} from './netlifyFunctionBundleSupport.mjs';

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
