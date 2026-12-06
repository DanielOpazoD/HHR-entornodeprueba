#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { isDirectCliEntry } from './lib/cliEntry.mjs';

export const FLOW_REPORT_PATH = path.join('reports', 'e2e', 'flow-performance-budget.json');
export const FLOW_SUMMARY_JSON_PATH = path.join(
  'reports',
  'e2e',
  'flow-performance-budget-summary.json'
);
export const FLOW_MD_REPORT_PATH = path.join('reports', 'e2e', 'flow-performance-budget.md');

const REQUIRED_FLOWS = [
  'loginVisibleMs',
  'authFeedbackMs',
  'censoVisibleMs',
  'censoRecordReadyMs',
  'clinicalDocumentsVisibleMs',
  'backupFilesVisibleMs',
  'logoutToLoginVisibleMs',
];

const toOneDecimal = value => Number(value.toFixed(1));

const classifyFlowStatus = ({ actualMs, targetMs, enforcedMaxMs }) => {
  if (actualMs > enforcedMaxMs) return 'blocking';
  if (actualMs > targetMs) return 'target-miss';

  const headroomMs = enforcedMaxMs - actualMs;
  const headroomRatio = enforcedMaxMs > 0 ? headroomMs / enforcedMaxMs : 1;
  if (headroomRatio <= 0.15) return 'near-limit';

  return 'ok';
};

export const readFlowPerformanceReport = root => {
  const reportPath = path.join(root, FLOW_REPORT_PATH);
  if (!fs.existsSync(reportPath)) {
    return null;
  }

  const raw = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  if (!raw || typeof raw !== 'object') {
    return null;
  }

  return raw;
};

export const buildFlowPerformanceReport = root => {
  const report = readFlowPerformanceReport(root);
  if (!report) {
    return null;
  }

  const metrics = report.metrics && typeof report.metrics === 'object' ? report.metrics : {};
  const budgets = report.budgets && typeof report.budgets === 'object' ? report.budgets : {};
  const breakdown =
    report.breakdown && typeof report.breakdown === 'object' ? report.breakdown : {};

  const flows = REQUIRED_FLOWS.map(flow => {
    const actualMs = Number(metrics[flow]);
    const budget = budgets[flow] || {};
    const enforcedMaxMs = Number(budget.enforcedMaxMs);
    const targetMs = Number(budget.targetMs);
    const hasMetric = Number.isFinite(actualMs);
    const hasBudget = Number.isFinite(enforcedMaxMs) && Number.isFinite(targetMs);

    if (!hasMetric || !hasBudget) {
      return {
        flow,
        actualMs: hasMetric ? actualMs : null,
        enforcedMaxMs: hasBudget ? enforcedMaxMs : null,
        targetMs: hasBudget ? targetMs : null,
        deltaToTargetMs: null,
        deltaToEnforcedMs: null,
        status: 'invalid',
      };
    }

    return {
      flow,
      actualMs: toOneDecimal(actualMs),
      enforcedMaxMs: toOneDecimal(enforcedMaxMs),
      targetMs: toOneDecimal(targetMs),
      deltaToTargetMs: toOneDecimal(actualMs - targetMs),
      deltaToEnforcedMs: toOneDecimal(actualMs - enforcedMaxMs),
      status: classifyFlowStatus({ actualMs, targetMs, enforcedMaxMs }),
    };
  });

  const missingFlows = flows.filter(flow => flow.status === 'invalid').map(flow => flow.flow);
  const blockingFlows = flows.filter(flow => flow.status === 'blocking');
  const targetMissFlows = flows.filter(flow => flow.status === 'target-miss');
  const nearLimitFlows = flows.filter(flow => flow.status === 'near-limit');

  return {
    generatedAt: new Date().toISOString(),
    sourceGeneratedAt: report.generatedAt || null,
    requiredFlows: REQUIRED_FLOWS,
    rawStatus: report.status || 'unknown',
    flows,
    breakdown,
    summary: {
      missingFlows,
      blockingCount: blockingFlows.length,
      targetMissCount: targetMissFlows.length,
      nearLimitCount: nearLimitFlows.length,
      status:
        missingFlows.length > 0 || blockingFlows.length > 0
          ? 'failing'
          : targetMissFlows.length > 0
            ? 'target-violations'
            : nearLimitFlows.length > 0
              ? 'near-limit'
              : 'passing',
    },
  };
};

export const formatFlowPerformanceMarkdown = report => {
  const lines = [
    '# Flow Performance Budget Report',
    '',
    `- Generated: ${report.generatedAt}`,
    `- Source report: ${report.sourceGeneratedAt || 'unknown'}`,
    `- Status: ${report.summary.status}`,
    '',
    '## Flows',
    '',
    '| Flow | Actual | Target | Enforced | Delta vs target | Delta vs enforced | Status |',
    '| --- | ---: | ---: | ---: | ---: | ---: | --- |',
  ];

  for (const flow of report.flows) {
    lines.push(
      `| \`${flow.flow}\` | ${flow.actualMs ?? 'n/a'} | ${flow.targetMs ?? 'n/a'} | ${flow.enforcedMaxMs ?? 'n/a'} | ${flow.deltaToTargetMs ?? 'n/a'} | ${flow.deltaToEnforcedMs ?? 'n/a'} | ${flow.status} |`
    );
  }

  if (Object.keys(report.breakdown).length > 0) {
    lines.push('', '## Breakdown', '');
    for (const [section, values] of Object.entries(report.breakdown)) {
      lines.push(`### ${section}`, '');
      for (const [key, value] of Object.entries(values)) {
        lines.push(`- ${key}: ${value}ms`);
      }
      lines.push('');
    }
  }

  if (report.summary.missingFlows.length > 0) {
    lines.push('## Missing Flows', '');
    for (const flow of report.summary.missingFlows) {
      lines.push(`- ${flow}`);
    }
    lines.push('');
  }

  return lines.join('\n').trimEnd();
};

export const writeFlowPerformanceReportArtifacts = (root, report) => {
  const jsonOutputPath = path.join(root, FLOW_SUMMARY_JSON_PATH);
  const mdOutputPath = path.join(root, FLOW_MD_REPORT_PATH);

  fs.mkdirSync(path.dirname(jsonOutputPath), { recursive: true });
  fs.writeFileSync(jsonOutputPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  fs.writeFileSync(mdOutputPath, `${formatFlowPerformanceMarkdown(report)}\n`, 'utf8');

  return {
    jsonOutputPath,
    mdOutputPath,
  };
};

if (isDirectCliEntry(import.meta.url)) {
  const root = process.cwd();
  const enforceTargets =
    process.argv.includes('--enforce-targets') || process.env.FLOW_PERF_ENFORCE_TARGETS === '1';

  const fail = message => {
    console.error(`[flow-performance-budget] ${message}`);
    process.exit(1);
  };

  const report = buildFlowPerformanceReport(root);
  if (!report) {
    fail(
      'Missing reports/e2e/flow-performance-budget.json. Run the Playwright flow budget spec first.'
    );
  }

  console.log('[flow-performance-budget] Report found.');
  for (const flow of report.flows) {
    console.log(
      `[flow-performance-budget] ${flow.flow}: ${flow.actualMs}ms (target=${flow.targetMs}, enforced=${flow.enforcedMaxMs}, status=${flow.status})`
    );
  }

  if (report.summary.missingFlows.length > 0) {
    fail(`Report is missing metrics or budgets for: ${report.summary.missingFlows.join(', ')}`);
  }

  const targetViolations = report.flows.filter(flow => flow.status === 'target-miss');
  const blockingViolations = report.flows.filter(flow => flow.status === 'blocking');
  const nearLimitFlows = report.flows.filter(flow => flow.status === 'near-limit');

  if (nearLimitFlows.length > 0) {
    console.warn('[flow-performance-budget] Near-limit flows:');
    for (const flow of nearLimitFlows) {
      console.warn(
        `  - ${flow.flow}: ${flow.actualMs}ms is within 15% of enforced max ${flow.enforcedMaxMs}ms`
      );
    }
  }

  if (targetViolations.length > 0) {
    console.warn('[flow-performance-budget] Target violations:');
    for (const violation of targetViolations) {
      console.warn(
        `  - ${violation.flow}: ${violation.actualMs}ms exceeds target ${violation.targetMs}ms`
      );
    }

    if (enforceTargets) {
      fail('Target violations detected with --enforce-targets.');
    }
  }

  if (blockingViolations.length > 0) {
    fail(`Blocking violations detected: ${blockingViolations.map(flow => flow.flow).join(', ')}`);
  }

  writeFlowPerformanceReportArtifacts(root, report);

  console.log(
    `[flow-performance-budget] Report generated at ${FLOW_SUMMARY_JSON_PATH} and ${FLOW_MD_REPORT_PATH}`
  );
  console.log('[flow-performance-budget] OK');
}
