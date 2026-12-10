#!/usr/bin/env node

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const originalWarn = console.warn;
const originalError = console.error;

console.warn = () => {};
console.error = () => {};

let functionsIndex;

try {
  functionsIndex = require('../functions');
} finally {
  console.warn = originalWarn;
  console.error = originalError;
}

const exportedNames = Object.keys(functionsIndex).sort();

if (exportedNames.length === 0) {
  console.error('[firebase-function-targets] No exported Firebase functions found.');
  process.exit(1);
}

if (process.argv.includes('--region-specs')) {
  const specs = [];
  for (const functionName of exportedNames) {
    const fn = functionsIndex[functionName];
    const rawRegions = fn?.__endpoint?.region ?? fn?.__trigger?.regions;
    const regions = Array.isArray(rawRegions) ? rawRegions : rawRegions ? [rawRegions] : [];
    if (regions.length === 0) {
      console.error(`[firebase-function-targets] Missing region metadata for ${functionName}.`);
      process.exit(1);
    }
    for (const region of regions) {
      specs.push(`${functionName}@${region}`);
    }
  }
  console.log(specs.join('\n'));
  process.exit(0);
}

const targets = exportedNames.map(functionName => `functions:${functionName}`);
console.log(targets.join(','));
