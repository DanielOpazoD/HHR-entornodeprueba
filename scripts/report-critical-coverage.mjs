#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import {
  buildCriticalCoverageReport,
  formatCriticalCoverageMarkdown,
} from './criticalCoverageSupport.mjs';

const ROOT = process.cwd();
const REPORTS_DIR = path.join(ROOT, 'reports');
const JSON_OUTPUT = path.join(REPORTS_DIR, 'critical-coverage.json');
const MD_OUTPUT = path.join(REPORTS_DIR, 'critical-coverage.md');
const shouldCheck = process.argv.includes('--check');

const report = buildCriticalCoverageReport(ROOT);

fs.mkdirSync(REPORTS_DIR, { recursive: true });
fs.writeFileSync(JSON_OUTPUT, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
fs.writeFileSync(MD_OUTPUT, `${formatCriticalCoverageMarkdown(report)}\n`, 'utf8');

console.log('[critical-coverage] Report generated at reports/critical-coverage.{md,json}');

if (!shouldCheck) {
  process.exit(0);
}

if (!report.coverageArtifactPresent) {
  console.error(
    `[critical-coverage] Missing coverage artifact ${report.coverageArtifact}. Run the critical coverage suite first.`
  );
  process.exit(1);
}

const failedZones = report.criticalZones.filter(zone => !zone.passed);
if (failedZones.length === 0) {
  console.log('[critical-coverage] OK');
  process.exit(0);
}

console.error('[critical-coverage] Failing zones:');
for (const zone of failedZones) {
  const structuralIssues = zone.structuralGate.failures.join(' ');
  const coverageIssues = zone.coverageGate.failures.join(' ');
  console.error(`- ${zone.root}`);
  if (structuralIssues) {
    console.error(`  structural: ${structuralIssues}`);
  }
  if (coverageIssues) {
    console.error(`  coverage: ${coverageIssues}`);
  }
}

process.exit(1);
