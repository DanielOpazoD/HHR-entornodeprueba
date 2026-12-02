#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import {
  buildSyncConvergenceEvidenceReport,
  evaluateSyncConvergenceEvidence,
  formatSyncConvergenceEvidenceReport,
} from './syncConvergenceEvidenceSupport.mjs';

const ROOT = process.cwd();

if (process.argv.includes('--check')) {
  const result = evaluateSyncConvergenceEvidence(ROOT);
  if (!result.ok) {
    console.error('[sync-convergence] Evidence contract failed:');
    result.sections.forEach(section => {
      section.checks
        .filter(check => !check.ok)
        .forEach(check => {
          console.error(`- ${section.id}.${check.id}: ${check.description}`);
          if (check.evidence.length > 0) {
            console.error(`  Evidence: ${check.evidence.join(', ')}`);
          }
        });
    });
    process.exit(1);
  }
  console.log('[sync-convergence] Evidence contract passed.');
  process.exit(0);
}

const report = buildSyncConvergenceEvidenceReport(ROOT);
const reportDir = path.join(ROOT, 'reports');

fs.mkdirSync(reportDir, { recursive: true });
fs.writeFileSync(
  path.join(reportDir, 'sync-convergence.json'),
  `${JSON.stringify(report, null, 2)}\n`,
  'utf8'
);
fs.writeFileSync(
  path.join(reportDir, 'sync-convergence.md'),
  formatSyncConvergenceEvidenceReport(report),
  'utf8'
);

if (!report.summary.ok) {
  console.error('[sync-convergence] Report generated with failing checks.');
  process.exit(1);
}

console.log('[sync-convergence] Report generated at reports/sync-convergence.{json,md}');
