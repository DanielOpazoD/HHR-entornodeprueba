import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { isDirectCliEntry } from './lib/cliEntry.mjs';

export const CRITICAL_LANES = ['1', '2', '3'];
// Balanced by observed CI duration per lane, not by spec count: lane 2 carries the
// 125 s multi-user offline spec, and lane 3 also runs the CUDYR, extension and
// census-read checks. Move specs between lanes using each lane's report; the
// canonical suite check below still owns membership.
const partition = [
  [
    'auth-login-resilience.spec.ts',
    'eloisa-day-bootstrap-critical.spec.ts',
    'bed-crib-lifecycle-critical.spec.ts',
    'night-admission-sync-recovery-critical.spec.ts',
    'admit-edit-discharge-smoke.spec.ts',
    'legacy-firebase-compat.spec.ts',
    'auth-multi-tab-lock.spec.ts',
    'pre-outbox-multitab.spec.ts',
    'authenticated-clinical-smoke.spec.ts',
    'census-specialty-save.spec.ts',
  ],
  [
    'multiuser-offline-conflict.spec.ts',
    'clinical-document-ai-import.spec.ts',
    'census-persistence-reload.spec.ts',
    'rayen-mother-newborn-d1-discharge-critical.spec.ts',
    'critical-emulator.spec.ts',
    'manual-eloisa-patient-code.spec.ts',
  ],
  [
    'sync-conflict-resolution.spec.ts',
    'rayen-delayed-health-preflight.spec.ts',
    'release-role-smoke.spec.ts',
  ],
];

export const criticalLaneSpecs = (lane, root = process.cwd()) => {
  if (!CRITICAL_LANES.includes(lane)) throw new Error('Unknown critical lane');
  const scripts = JSON.parse(fs.readFileSync(`${root}/package.json`, 'utf8')).scripts;
  const specs = scripts['test:e2e:critical']
    .split(/\s+/)
    .filter(arg => /^e2e\/.*\.spec\.ts$/.test(arg));
  const all = partition.flat().map(file => `e2e/${file}`);
  if (
    new Set(all).size !== all.length ||
    specs.length !== all.length ||
    specs.some(file => !all.includes(file))
  )
    throw new Error('Critical lane partition differs from the canonical suite');
  return specs.filter(file => partition[Number(lane) - 1].includes(file.slice(4)));
};

const runCriticalLaneCli = () => {
  const lane = process.env.E2E_CRITICAL_LANE;
  const specs = criticalLaneSpecs(lane);
  const run = (command, args, env = process.env) => {
    const result = spawnSync(command, args, { stdio: 'inherit', env });
    if (result.error || result.status !== 0) process.exit(result.status || 1);
  };
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('A private emulator is required');
  run('npx', ['playwright', 'test', '-c', 'playwright.emulator-critical.config.ts', ...specs]);
  run('node', [
    'scripts/check-playwright-report-clean.mjs',
    process.env.PLAYWRIGHT_JSON_OUTPUT,
    '--label',
    'critical-e2e',
  ]);
};

if (isDirectCliEntry(import.meta.url)) {
  runCriticalLaneCli();
}
