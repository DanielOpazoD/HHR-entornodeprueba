#!/usr/bin/env node

import { isDirectCliEntry } from './lib/cliEntry.mjs';
import {
  resolveCommandConcurrency,
  runCommandsWithConcurrency,
} from './lib/parallelCommandRunner.mjs';

export const QUALITY_CHECKS = Object.freeze([
  Object.freeze({ id: 'check:source-patterns', group: 'boundaries' }),
  Object.freeze({ id: 'check:runtime-contracts', group: 'governance' }),
  Object.freeze({ id: 'check:serverless-runtime-governance', group: 'governance' }),
  Object.freeze({ id: 'check:operational-runbooks', group: 'governance' }),
  Object.freeze({ id: 'check:cudyr-source-parser', group: 'governance' }),
  Object.freeze({ id: 'check:shared-functions-contracts', group: 'governance' }),
  Object.freeze({ id: 'check:folder-dependencies', group: 'boundaries' }),
  Object.freeze({ id: 'check:module-size', group: 'size' }),
  Object.freeze({ id: 'check:clinical-clock', group: 'boundaries' }),
  Object.freeze({ id: 'check:declared-dependencies', group: 'hygiene' }),
  Object.freeze({ id: 'check:import-cycles', group: 'boundaries' }),
  Object.freeze({ id: 'check:unreachable-modules', group: 'boundaries' }),
  Object.freeze({ id: 'check:test-governance', group: 'tests' }),
  Object.freeze({ id: 'check:repo-hygiene', group: 'hygiene' }),
  Object.freeze({ id: 'check:clinical-mutation-audit-policy', group: 'security' }),
  Object.freeze({ id: 'check:security', group: 'security' }),
]);

const SEQUENTIAL_QUALITY_GROUPS = new Set(['governance']);

/**
 * @param {readonly { id: string; group: string }[]} [checks]
 * @param {{ root?: string; concurrency?: number }} [options]
 */
export const runQualityChecks = async (
  checks = QUALITY_CHECKS,
  { root = process.cwd(), concurrency = resolveCommandConcurrency(4) } = {}
) => {
  const outcomesByIndex = new Array(checks.length);
  const indexedSteps = checks.map((entry, index) => ({ entry, index }));
  const sequentialSteps = indexedSteps.filter(({ entry }) =>
    SEQUENTIAL_QUALITY_GROUPS.has(entry.group)
  );
  const parallelSteps = indexedSteps.filter(
    ({ entry }) => !SEQUENTIAL_QUALITY_GROUPS.has(entry.group)
  );

  const runSequentialSteps = async () => {
    for (const { entry, index } of sequentialSteps) {
      const [outcome] = await runCommandsWithConcurrency(
        [{ command: 'npm', args: ['run', entry.id] }],
        { concurrency: 1, cwd: root }
      );
      outcomesByIndex[index] = outcome;
    }
  };

  const runParallelSteps = async () => {
    if (parallelSteps.length === 0) return;
    const outcomes = await runCommandsWithConcurrency(
      parallelSteps.map(({ entry }) => ({ command: 'npm', args: ['run', entry.id] })),
      { concurrency, cwd: root }
    );
    parallelSteps.forEach(({ index }, offset) => {
      outcomesByIndex[index] = outcomes[offset];
    });
  };

  const startedAt = Date.now();
  await Promise.all([runSequentialSteps(), runParallelSteps()]);

  const results = checks.map((entry, index) => {
    const outcome = outcomesByIndex[index];
    return {
      id: entry.id,
      group: entry.group,
      status: outcome.status === 0 ? 'passed' : 'failed',
      durationMs: outcome.durationMs,
      stdout: outcome.stdout || '',
      stderr: outcome.stderr || '',
    };
  });

  const failures = results.filter(result => result.status === 'failed').map(result => result.id);
  return {
    passed: failures.length === 0,
    failures,
    durationMs: Date.now() - startedAt,
    results,
  };
};

const runQualityAggregateCli = async () => {
  const summary = await runQualityChecks(QUALITY_CHECKS, { root: process.cwd() });

  for (const result of summary.results) {
    console.log(`\n[quality] Running ${result.id}`);
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
  }

  if (!summary.passed) {
    console.error('\n[quality] Failing steps:');
    for (const step of summary.failures) {
      console.error(`- ${step}`);
    }
    process.exit(1);
  }

  console.log(
    `\n[quality] All ${summary.results.length} checks passed in ${(summary.durationMs / 1000).toFixed(1)}s.`
  );
};

if (isDirectCliEntry(import.meta.url)) {
  await runQualityAggregateCli();
}
