import fs from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';

export const FUNCTION_BUNDLE_INPUTS_MANIFEST = 'functions/lib/generated/functionBundleInputs.json';

/** Keep source paths and the npm packages that actually enter the server bundle. */
export const extractFunctionBundleInputs = metafile => {
  const inputs = new Set();
  for (const path of Object.keys(metafile.inputs)) {
    const file = path.replace(/\\/g, '/');
    if (file.startsWith('src/')) inputs.add(file);
    for (const [, name] of file.matchAll(/(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)/g)) {
      inputs.add(`node_modules/${name}`);
    }
  }
  return [...inputs].sort();
};

const readManifest = async () => {
  try {
    const parsed = JSON.parse(await readFile(FUNCTION_BUNDLE_INPUTS_MANIFEST, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

const formatManifest = manifest => {
  const sorted = Object.fromEntries(
    Object.keys(manifest)
      .sort()
      .map(key => [key, manifest[key]])
  );
  return `${JSON.stringify(sorted, null, 2)}\n`;
};

/**
 * Keeps `functions/lib/generated/functionBundleInputs.json` synchronized with the real
 * esbuild module graph for each Functions bundle so `functionDeploymentSupport.mjs`
 * never relies on a drifting hand-maintained `src/` allowlist.
 */
export const syncFunctionBundleInputsManifest = async ({ bundleKey, metafile, check, rebuild }) => {
  const expectedInputs = extractFunctionBundleInputs(metafile);
  const manifest = await readManifest();

  if (check) {
    const actualInputs = Array.isArray(manifest[bundleKey]) ? manifest[bundleKey] : null;
    if (
      !actualInputs ||
      actualInputs.length !== expectedInputs.length ||
      actualInputs.some((entry, idx) => entry !== expectedInputs[idx])
    ) {
      throw new Error(
        `Function bundle input manifest (${FUNCTION_BUNDLE_INPUTS_MANIFEST}) is stale for "${bundleKey}". Run ${rebuild}.`
      );
    }
    return;
  }

  manifest[bundleKey] = expectedInputs;
  await writeFile(FUNCTION_BUNDLE_INPUTS_MANIFEST, formatManifest(manifest), 'utf8');
};

export const readFunctionBundleInputFilesSync = (
  manifestPath = new URL('../../functions/lib/generated/functionBundleInputs.json', import.meta.url)
) => {
  const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  return Object.values(parsed).flat();
};
