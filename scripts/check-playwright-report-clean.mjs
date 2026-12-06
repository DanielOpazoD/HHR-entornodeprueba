#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const collectSkippedPlaywrightCases = (suites, inheritedFile = '', titles = []) => {
  const skipped = [];
  for (const suite of suites || []) {
    const file = suite.file || inheritedFile;
    const nextTitles = suite.title ? [...titles, suite.title] : titles;
    for (const spec of suite.specs || []) {
      const specFile = spec.file || file || 'unknown';
      const fullTitle = [...nextTitles, spec.title].filter(Boolean).join(' > ');
      for (const test of spec.tests || []) {
        const lastResult = test.results?.[test.results.length - 1];
        if (test.status === 'skipped' || lastResult?.status === 'skipped') {
          skipped.push({ file: specFile, title: fullTitle });
        }
      }
    }
    skipped.push(...collectSkippedPlaywrightCases(suite.suites, file, nextTitles));
  }
  return skipped;
};

const readJson = reportPath => {
  try {
    return JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  } catch (error) {
    return {
      __readError: error instanceof Error ? error.message : String(error),
    };
  }
};

export const collectPlaywrightReportIssues = (
  reportPath,
  { label = 'playwright report', requireAnyRecordedTest = true, allowSkipped = true } = {}
) => {
  const issues = [];

  if (!fs.existsSync(reportPath)) {
    return [`${label} report is missing at ${reportPath}.`];
  }

  const report = readJson(reportPath);
  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    return [`${label} must be a JSON object.`];
  }
  if (report.__readError) {
    return [`${label} report could not be parsed: ${report.__readError}`];
  }

  if (report.errors !== undefined) {
    if (!Array.isArray(report.errors)) {
      issues.push(`${label} has an invalid global errors list.`);
    } else if (report.errors.length > 0) {
      issues.push(
        `${label} has ${report.errors.length} global error(s); release evidence is incomplete.`
      );
    }
  }

  const stats = report.stats;
  if (!stats || typeof stats !== 'object') {
    return [`${label} report is missing Playwright stats.`];
  }

  // Playwright emits numeric counters. Invalid evidence must never become a clean zero.
  for (const field of ['expected', 'unexpected', 'flaky', 'interrupted', 'skipped']) {
    const value = stats[field];
    if (value === undefined && (field === 'interrupted' || field === 'skipped')) continue;
    if (!Number.isSafeInteger(value) || value < 0) {
      issues.push(`${label} has an invalid ${field} count; expected a non-negative safe integer.`);
    }
  }
  if (issues.length > 0) return issues;
  const { expected, unexpected, flaky, interrupted = 0 } = stats;

  if (!allowSkipped && stats.skipped > 0) {
    issues.push(`${label} has ${stats.skipped} skipped test(s); release evidence is incomplete.`);
    if (Array.isArray(report.suites)) {
      for (const test of collectSkippedPlaywrightCases(report.suites)) {
        issues.push(`${label} skipped: ${test.file} > ${test.title}`);
      }
    }
  }

  if (unexpected > 0) {
    issues.push(`${label} has ${unexpected} unexpected failure(s).`);
  }

  if (flaky > 0) {
    issues.push(
      `${label} has ${flaky} flaky test(s); release evidence must be stable without retries.`
    );
  }

  if (interrupted > 0) {
    issues.push(`${label} has ${interrupted} interrupted test(s); release evidence is incomplete.`);
  }

  if (requireAnyRecordedTest && expected + unexpected + flaky + interrupted === 0) {
    issues.push(`${label} did not record any executed tests.`);
  }

  return issues;
};

const inspectReportPath = reportPath => {
  const absolutePath = path.resolve(reportPath);
  let stat = null;

  try {
    stat = fs.lstatSync(absolutePath);
  } catch (error) {
    if (!(error instanceof Error) || error.code !== 'ENOENT') {
      throw error;
    }
  }

  if (stat?.isSymbolicLink()) {
    return { absolutePath, isSymbolicLink: true, canonicalPath: null, identity: null };
  }

  if (stat && !stat.isFile()) {
    return { absolutePath, isSymbolicLink: false, canonicalPath: null, identity: null };
  }

  if (stat) {
    return {
      absolutePath,
      isSymbolicLink: false,
      canonicalPath: fs.realpathSync.native(absolutePath),
      identity: `${stat.dev}:${stat.ino}`,
    };
  }

  const canonicalParent = fs.realpathSync.native(path.dirname(absolutePath));
  return {
    absolutePath,
    isSymbolicLink: false,
    canonicalPath: path.join(canonicalParent, path.basename(absolutePath)),
    identity: null,
  };
};

export const collectPlaywrightReportPathIsolationIssues = (
  criticalReportPath,
  performanceReportPath
) => {
  const issues = [];
  let critical;
  let performance;

  try {
    critical = inspectReportPath(criticalReportPath);
  } catch (error) {
    issues.push(`Critical E2E report path could not be resolved: ${String(error)}`);
  }

  try {
    performance = inspectReportPath(performanceReportPath);
  } catch (error) {
    issues.push(`Flow performance report path could not be resolved: ${String(error)}`);
  }

  if (!critical || !performance) return issues;

  if (critical.isSymbolicLink) {
    issues.push('Critical E2E report path must not be a symbolic link.');
  }
  if (performance.isSymbolicLink) {
    issues.push('Flow performance report path must not be a symbolic link.');
  }
  if (!critical.canonicalPath) {
    issues.push('Critical E2E report path must point to a file or a new file location.');
  }
  if (!performance.canonicalPath) {
    issues.push('Flow performance report path must point to a file or a new file location.');
  }

  if (
    critical.canonicalPath &&
    performance.canonicalPath &&
    critical.canonicalPath === performance.canonicalPath
  ) {
    issues.push('Critical E2E and flow performance reports must use different paths.');
  }

  if (critical.identity && performance.identity && critical.identity === performance.identity) {
    issues.push('Critical E2E and flow performance reports must not share the same file.');
  }

  return issues;
};

const parseArgs = argv => {
  const args = [...argv];
  if (args[0] === '--check-isolation') {
    return { mode: 'isolation', criticalReportPath: args[1], performanceReportPath: args[2] };
  }
  const reportPath = args.shift() ?? 'reports/e2e/playwright-report.json';
  const labelIndex = args.indexOf('--label');
  const label = labelIndex >= 0 ? args[labelIndex + 1] : 'playwright report';
  return { mode: 'clean', reportPath, label };
};

const isMainModule = () =>
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule()) {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.mode === 'isolation') {
    if (!parsed.criticalReportPath || !parsed.performanceReportPath) {
      console.error(
        'Usage: check-playwright-report-clean.mjs --check-isolation <critical> <performance>'
      );
      process.exit(1);
    }
    const issues = collectPlaywrightReportPathIsolationIssues(
      parsed.criticalReportPath,
      parsed.performanceReportPath
    );
    if (issues.length > 0) {
      console.error('Playwright report path isolation check failed:');
      for (const issue of issues) console.error(`- ${issue}`);
      process.exit(1);
    }
    console.log('Playwright report paths are isolated.');
    process.exit(0);
  }

  const { reportPath, label } = parsed;
  const issues = collectPlaywrightReportIssues(reportPath, { label, allowSkipped: false });

  if (issues.length > 0) {
    console.error(`Playwright report gate failed for ${label}:`);
    for (const issue of issues) {
      console.error(`- ${issue}`);
    }
    process.exit(1);
  }

  console.log(
    `${label} report is clean: no global errors, unexpected, flaky, interrupted, or skipped outcomes.`
  );
}
