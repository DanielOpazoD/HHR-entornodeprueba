#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isDirectCliEntry } from './lib/cliEntry.mjs';

export const runVitestPack = files => {
  const uniqueFiles = [...new Set(files)];
  if (uniqueFiles.length === 0) throw new Error('No test files configured');
  for (const file of uniqueFiles) {
    if (
      typeof file !== 'string' ||
      !/^src\/tests\/[^\s]+\.test\.tsx?$/.test(file) ||
      !fs.existsSync(path.resolve(file))
    ) {
      throw new Error(`Invalid or missing test file: ${file}`);
    }
  }

  const maxWorkers = process.env.VITEST_MAX_WORKERS || '4';
  if (!/^[1-9]\d*$/.test(maxWorkers)) {
    throw new Error('VITEST_MAX_WORKERS must be a positive integer');
  }

  const result = spawnSync(
    'npx',
    ['vitest', 'run', ...uniqueFiles, '--isolate', '--maxWorkers', maxWorkers],
    { cwd: process.cwd(), stdio: 'inherit', env: process.env }
  );
  if (result.status === null) {
    console.error(
      `[vitest-pack] Runner did not complete: ${result.error?.message || result.signal}`
    );
  }
  return result.status ?? 1;
};

const runUnitCriticalPack = () => {
  const { scripts } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  const packs = ['test:risk:auth', 'test:risk:admin-health', 'test:risk:platform'];
  const files = packs.flatMap(name => {
    const command = scripts[name];
    if (typeof command !== 'string' || !command.startsWith('vitest run ')) {
      throw new Error(`${name} must select explicit files with vitest run`);
    }
    return command.slice('vitest run '.length).trim().split(/\s+/);
  });
  return runVitestPack(files);
};

const runCriticalSmokePack = () => {
  const configPath = path.join(process.cwd(), 'scripts/config/critical-smoke-pack.json');
  if (!fs.existsSync(configPath)) {
    throw new Error('Missing scripts/config/critical-smoke-pack.json');
  }
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const scenarios = Array.isArray(config.scenarios) ? config.scenarios : [];
  const files = scenarios.map(scenario => scenario.file);
  if (files.length === 0) {
    throw new Error('No smoke scenarios configured');
  }

  console.log('[critical-smoke-pack] Running scenarios:');
  for (const scenario of scenarios) {
    console.log(`- ${scenario.id}: ${scenario.label} -> ${scenario.file}`);
  }

  const code = runVitestPack(files);
  if (code === 0) {
    console.log('[critical-smoke-pack] All scenarios passed.');
  }
  return code;
};

if (isDirectCliEntry(import.meta.url)) {
  const packArg = process.argv.find(arg => arg.startsWith('--pack='))?.slice('--pack='.length);
  try {
    if (packArg === 'unit-critical') {
      process.exitCode = runUnitCriticalPack();
    } else if (packArg === 'critical-smoke') {
      process.exitCode = runCriticalSmokePack();
    } else {
      throw new Error(
        'Usage: node scripts/vitestPackRunner.mjs --pack=<unit-critical|critical-smoke>'
      );
    }
  } catch (error) {
    console.error(`[${packArg || 'vitest-pack'}] ${error.message}`);
    process.exitCode = 1;
  }
}
