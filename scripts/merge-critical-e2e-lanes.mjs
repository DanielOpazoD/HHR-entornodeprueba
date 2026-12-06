import fs from 'node:fs';
import path from 'node:path';
import { CRITICAL_LANES, criticalLaneSpecs } from './criticalE2ELanes.mjs';
import { isDirectCliEntry } from './lib/cliEntry.mjs';
import { collectPreviewSmokeCompletenessIssues } from './previewSmokeLaneSupport.mjs';
import {
  buildRequiredCiSuites,
  captureTestSourceIdentity,
  collectRequiredCiEvidenceIssues,
  summarizeTestReporter,
  validateTestEvidence,
} from './testExecutionManifestSupport.mjs';

/**
 * Picks, for each lane, the artifact of the newest attempt of this run that uploaded it.
 * "Re-run failed jobs" repeats only the failed lane, so the lanes that passed keep their
 * earlier attempt. Whether that newest attempt passed is decided by the lanes' job result.
 * @param {string[]} names downloaded artifact folders
 * @param {readonly string[]} lanes
 * @param {string | number | undefined} currentAttempt
 * @returns {{ lane: string, attempt: number, name: string }[]}
 */
export const selectLatestLaneArtifacts = (names, lanes, currentAttempt) => {
  const current = Number(currentAttempt);
  if (!Number.isInteger(current) || current < 1) throw new Error('Invalid current run attempt');
  const latest = new Map();
  for (const name of names) {
    const match = /^e2e-critical-lane-([1-9]\d*)-(\d+)$/.exec(name);
    if (!match) continue;
    const attempt = Number(match[1]);
    if (attempt > current) throw new Error(`${name} is newer than the current attempt`);
    if (attempt > (latest.get(match[2])?.attempt ?? 0))
      latest.set(match[2], { lane: match[2], attempt, name });
  }
  return lanes.map(lane => {
    if (!latest.has(lane)) throw new Error(`Lane ${lane} has no evidence in this run`);
    return latest.get(lane);
  });
};

export const mergeCriticalLaneReports = ({ records, identity, ci, expected }) => {
  const observations = records.map(evidence => ({
    ...evidence,
    ...validateTestEvidence(evidence, identity, ci),
    accepted: true,
  }));
  const issues = collectRequiredCiEvidenceIssues(observations, expected);
  if (issues.length) throw new Error(issues.join('\n'));
  const critical = records.filter(record => record.suiteId.startsWith('critical-'));
  const report = {
    ...critical[0].report,
    suites: critical.flatMap(record => record.report.suites),
    errors: critical.flatMap(record => record.report.errors || []),
    stats: { ...critical[0].report.stats },
  };
  for (const key of ['expected', 'unexpected', 'flaky', 'skipped', 'duration'])
    report.stats[key] = critical.reduce((sum, record) => sum + record.report.stats[key], 0);
  return report;
};

export const mergeCriticalE2ELanes = ({
  root = process.cwd(),
  runId = process.env.GITHUB_RUN_ID,
  runAttempt = process.env.GITHUB_RUN_ATTEMPT,
} = {}) => {
  const identity = captureTestSourceIdentity(root);
  const ci = { runId, runAttempt };
  const resolveInRoot = relativePath => path.join(root, relativePath);
  const read = file => JSON.parse(fs.readFileSync(resolveInRoot(file), 'utf8'));
  const write = (file, value) => {
    const target = resolveInRoot(file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, `${JSON.stringify(value, null, 2)}\n`);
  };
  const records = [];
  const listings = [];
  const lanes = selectLatestLaneArtifacts(
    fs.readdirSync(resolveInRoot('reports/critical-lanes')),
    CRITICAL_LANES,
    ci.runAttempt
  );
  for (const { lane, attempt, name } of lanes) {
    const dir = `reports/critical-lanes/${name}`;
    const readCapture = file => {
      const capture = read(`${dir}/reports/execution/${file}`);
      if (String(capture.ci?.runAttempt) !== String(attempt))
        throw new Error(`${name}/${file} was captured in another attempt`);
      return capture;
    };
    const evidence = readCapture(`critical-${lane}.evidence.json`);
    const listed = read(`${dir}/reports/e2e/critical-expected.json`);
    const files = summarizeTestReporter({
      kind: 'playwright',
      mode: 'collection',
      report: listed,
      sourceRoot: evidence.sourceRoot,
    }).files;
    const canonical = criticalLaneSpecs(lane, root);
    if (files.length !== canonical.length || canonical.some(file => !files.includes(file)))
      throw new Error(`Lane ${lane} listing differs from the canonical suite`);
    const laneIssues = collectPreviewSmokeCompletenessIssues({ listed, merged: evidence.report });
    if (laneIssues.length) throw new Error(laneIssues.join('\n'));
    listings.push(listed);
    records.push(evidence);
    if (lane === '3') {
      records.push(readCapture('flow.evidence.json'));
      records.push(readCapture('cudyr.evidence.json'));
      fs.cpSync(resolveInRoot(`${dir}/reports/e2e`), resolveInRoot('reports/e2e'), {
        recursive: true,
      });
    }
  }
  const expected = buildRequiredCiSuites(root).filter(suite => suite.kind === 'playwright');
  const report = mergeCriticalLaneReports({ records, identity, ci, expected });
  const critical = records.filter(record => record.suiteId.startsWith('critical-'));
  const completeness = collectPreviewSmokeCompletenessIssues({
    listed: { suites: listings.flatMap(listed => listed.suites) },
    merged: report,
  });
  if (completeness.length) throw new Error(completeness.join('\n'));
  write('reports/e2e/critical-playwright-report.json', report);
  // This is an index of original captures, never a synthetic execution capture.
  write('reports/execution/critical.evidence.json', {
    schemaVersion: 1,
    kind: 'critical-lane-index',
    lanes: critical,
  });
  for (const suite of ['flow', 'cudyr'])
    write(
      `reports/execution/${suite}.evidence.json`,
      records.find(record => record.suiteId === suite)
    );
  return { report, lanes: critical };
};

if (isDirectCliEntry(import.meta.url)) {
  mergeCriticalE2ELanes();
}
