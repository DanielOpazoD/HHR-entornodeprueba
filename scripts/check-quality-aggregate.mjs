#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isDirectCliEntry } from './lib/cliEntry.mjs';
import {
  resolveCommandConcurrency,
  runCommandsWithConcurrency,
} from './lib/parallelCommandRunner.mjs';

export const QUALITY_CHECKS = Object.freeze([
  Object.freeze({ id: 'check:architecture', group: 'boundaries' }),
  Object.freeze({ id: 'check:source-patterns', group: 'boundaries' }),
  Object.freeze({ id: 'check:runtime-contracts', group: 'governance' }),
  Object.freeze({ id: 'check:sync-invariants', group: 'governance' }),
  Object.freeze({ id: 'check:serverless-runtime-governance', group: 'governance' }),
  Object.freeze({ id: 'check:operational-runbooks', group: 'governance' }),
  Object.freeze({ id: 'check:folder-dependencies', group: 'boundaries' }),
  Object.freeze({ id: 'check:module-size', group: 'size' }),
  Object.freeze({ id: 'check:clinical-clock', group: 'boundaries' }),
  Object.freeze({ id: 'check:declared-dependencies', group: 'hygiene' }),
  Object.freeze({ id: 'check:extension-source', group: 'hygiene' }),
  Object.freeze({ id: 'check:import-cycles', group: 'boundaries' }),
  Object.freeze({ id: 'check:unreachable-modules', group: 'boundaries' }),
  Object.freeze({ id: 'check:firestore-emulator-governance', group: 'governance' }),
  Object.freeze({ id: 'check:test-governance', group: 'tests' }),
  Object.freeze({ id: 'check:repo-hygiene', group: 'hygiene' }),
  Object.freeze({ id: 'check:clinical-mutation-audit-policy', group: 'security' }),
  Object.freeze({ id: 'check:security', group: 'security' }),
]);

export const QUALITY_GROUP_PLAN = Object.freeze({
  boundaries: Object.freeze(['boundaries']),
  governance: Object.freeze(['governance']),
  security: Object.freeze(['security', 'type-safety', 'hygiene']),
  size: Object.freeze(['size']),
  tests: Object.freeze(['tests']),
});

export const getQualityGroupPlan = () =>
  Object.fromEntries(
    Object.entries(QUALITY_GROUP_PLAN).map(([group, sourceGroups]) => [group, [...sourceGroups]])
  );

export const getQualityGroupNames = () => Object.keys(QUALITY_GROUP_PLAN);

const normalizeScope = scope => (scope && scope !== 'all' ? scope : 'all');

export const selectQualitySteps = (checks, { group } = {}) => {
  const requestedGroup = normalizeScope(group);
  const qualityChecks = Array.isArray(checks) ? checks.filter(entry => entry?.id) : [];

  if (requestedGroup === 'all') {
    return qualityChecks;
  }

  const sourceGroups = QUALITY_GROUP_PLAN[requestedGroup];
  if (!sourceGroups) {
    throw new Error(
      `Unknown quality group "${requestedGroup}". Expected one of: ${getQualityGroupNames().join(', ')}`
    );
  }

  return qualityChecks.filter(entry => sourceGroups.includes(entry.group));
};

const countBy = (results, predicate) => results.filter(predicate).length;

export const buildQualityProfile = ({ scope, gitSha, startedAt, completedAt, results }) => {
  const safeResults = Array.isArray(results) ? results : [];
  const durationMs = safeResults.reduce((total, result) => total + (result.durationMs || 0), 0);
  const failed = countBy(safeResults, result => result.status === 'failed');
  const advisoryFailures = countBy(
    safeResults,
    result => result.status === 'failed' && result.reportOnly === true
  );
  const blockingFailures = countBy(
    safeResults,
    result => result.status === 'failed' && result.reportOnly !== true
  );

  const groups = {};
  for (const result of safeResults) {
    const group = result.group || 'ungrouped';
    groups[group] ||= { durationMs: 0, totalSteps: 0, failed: 0 };
    groups[group].durationMs += result.durationMs || 0;
    groups[group].totalSteps += 1;
    if (result.status === 'failed') {
      groups[group].failed += 1;
    }
  }

  return {
    generatedAt: completedAt,
    scope: normalizeScope(scope),
    gitSha,
    startedAt,
    completedAt,
    summary: {
      totalSteps: safeResults.length,
      passed: countBy(safeResults, result => result.status === 'passed'),
      failed,
      blockingFailures,
      advisoryFailures,
      durationMs,
    },
    groups,
    results: safeResults,
  };
};

const formatMs = durationMs => {
  if (durationMs < 1000) {
    return `${durationMs}ms`;
  }
  return `${(durationMs / 1000).toFixed(1)}s`;
};

const markdownRow = result =>
  `| \`${result.id}\` | ${result.group || 'ungrouped'} | ${result.status} | ${formatMs(
    result.durationMs || 0
  )} | ${result.reportOnly ? 'yes' : 'no'} |`;

export const buildQualityProfileMarkdown = profile => {
  const sortedResults = [...(profile.results || [])].sort(
    (left, right) => (right.durationMs || 0) - (left.durationMs || 0)
  );
  const lines = [
    '# CI Quality Static Profile',
    '',
    `Scope: \`${profile.scope}\``,
    `Commit: \`${profile.gitSha || 'unknown'}\``,
    `Duration: ${formatMs(profile.summary?.durationMs || 0)}`,
    `Blocking failures: ${profile.summary?.blockingFailures || 0}`,
    `Advisory failures: ${profile.summary?.advisoryFailures || 0}`,
    '',
    '## Groups',
    '',
    '| Group | Steps | Failed | Duration |',
    '| --- | ---: | ---: | ---: |',
  ];

  for (const [group, summary] of Object.entries(profile.groups || {}).sort(
    (left, right) => (right[1].durationMs || 0) - (left[1].durationMs || 0)
  )) {
    lines.push(
      `| ${group} | ${summary.totalSteps} | ${summary.failed} | ${formatMs(summary.durationMs)} |`
    );
  }

  lines.push(
    '',
    '## Steps',
    '',
    '| Step | Group | Status | Duration | Advisory |',
    '| --- | --- | --- | ---: | --- |'
  );
  for (const result of sortedResults) {
    lines.push(markdownRow(result));
  }

  return `${lines.join('\n')}\n`;
};

export const resolveQualityProfileBaseName = scope =>
  normalizeScope(scope) === 'all'
    ? 'ci-quality-static-profile'
    : `ci-quality-static-profile-${normalizeScope(scope)}`;

export const writeQualityProfileFiles = (profile, { root = process.cwd() } = {}) => {
  const reportsDir = path.join(root, 'reports');
  const baseName = resolveQualityProfileBaseName(profile.scope);
  const jsonPath = path.join(reportsDir, `${baseName}.json`);
  const mdPath = path.join(reportsDir, `${baseName}.md`);

  fs.mkdirSync(reportsDir, { recursive: true });
  fs.writeFileSync(jsonPath, `${JSON.stringify(profile, null, 2)}\n`);
  fs.writeFileSync(mdPath, buildQualityProfileMarkdown(profile));

  return { jsonPath, mdPath };
};

const SEQUENTIAL_QUALITY_GROUPS = new Set(['governance']);

const runQualityAggregateCli = async () => {
  const ROOT = process.cwd();

  const readArgValue = flag => {
    const flagIndex = process.argv.indexOf(flag);
    if (flagIndex === -1) {
      return '';
    }
    return process.argv[flagIndex + 1] || '';
  };

  const requestedGroup = readArgValue('--group');
  if (process.argv.includes('--group') && !requestedGroup) {
    console.error(
      `[quality] --group flag requires a value. Expected one of: ${getQualityGroupNames().join(', ')}`
    );
    process.exit(1);
  }

  const runGit = args => {
    const result = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
    return result.status === 0 ? result.stdout.trim() : 'unknown';
  };

  const QUALITY_STEPS = QUALITY_CHECKS;

  let selectedSteps;
  try {
    selectedSteps = selectQualitySteps(QUALITY_STEPS, { group: requestedGroup });
  } catch (error) {
    console.error(`[quality] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }

  if (selectedSteps.length === 0) {
    console.error(
      requestedGroup
        ? `[quality] No quality checks mapped to group "${requestedGroup}".`
        : '[quality] No quality checks selected.'
    );
    process.exit(1);
  }

  if (requestedGroup) {
    console.log(
      `[quality] Running group "${requestedGroup}" (${selectedSteps.length} checks). Available groups: ${getQualityGroupNames().join(', ')}`
    );
  }

  const failures = [];
  const advisoryFailures = [];
  const results = [];
  const outcomesByIndex = new Array(selectedSteps.length);
  const startedAt = new Date().toISOString();

  const indexedSteps = selectedSteps.map((entry, index) => ({ entry, index }));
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
        { concurrency: 1, cwd: ROOT }
      );
      outcomesByIndex[index] = outcome;
    }
  };

  const runParallelSteps = async () => {
    if (parallelSteps.length === 0) return;
    const outcomes = await runCommandsWithConcurrency(
      parallelSteps.map(({ entry }) => ({ command: 'npm', args: ['run', entry.id] })),
      { concurrency: resolveCommandConcurrency(4), cwd: ROOT }
    );
    parallelSteps.forEach(({ index }, offset) => {
      outcomesByIndex[index] = outcomes[offset];
    });
  };

  await Promise.all([runSequentialSteps(), runParallelSteps()]);

  selectedSteps.forEach((entry, index) => {
    const step = entry.id;
    const isReportOnly = entry.reportOnly === true;
    const label = isReportOnly ? `${step} (advisory)` : step;
    const outcome = outcomesByIndex[index];
    console.log(`\n[quality] Running ${label}`);
    if (outcome.stdout) process.stdout.write(outcome.stdout);
    if (outcome.stderr) process.stderr.write(outcome.stderr);

    const status = outcome.status === 0 ? 'passed' : 'failed';
    results.push({
      id: step,
      group: entry.group,
      status,
      durationMs: outcome.durationMs,
      reportOnly: isReportOnly,
    });

    if (status === 'failed') {
      if (isReportOnly) {
        advisoryFailures.push(step);
      } else {
        failures.push(step);
      }
    }
  });

  if (advisoryFailures.length > 0) {
    console.warn('\n[quality] Advisory (non-blocking) steps reporting issues:');
    for (const step of advisoryFailures) {
      console.warn(`- ${step}`);
    }
  }

  if (failures.length > 0) {
    console.error('\n[quality] Failing steps:');
    for (const step of failures) {
      console.error(`- ${step}`);
    }
  }

  const profile = buildQualityProfile({
    scope: requestedGroup || 'all',
    gitSha: runGit(['rev-parse', '--short', 'HEAD']),
    startedAt,
    completedAt: new Date().toISOString(),
    results,
  });
  const writtenProfile = writeQualityProfileFiles(profile, { root: ROOT });
  console.log(
    `\n[quality] Profile written: ${path.relative(ROOT, writtenProfile.jsonPath)} and ${path.relative(
      ROOT,
      writtenProfile.mdPath
    )}`
  );

  if (failures.length > 0) {
    process.exit(1);
  }

  console.log(
    advisoryFailures.length > 0
      ? '\n[quality] All blocking checks passed (with advisories above).'
      : '\n[quality] All checks passed.'
  );
};

if (isDirectCliEntry(import.meta.url)) {
  await runQualityAggregateCli();
}
