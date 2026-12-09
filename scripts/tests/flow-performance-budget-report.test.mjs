import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';

const checkScriptPath = path.resolve('scripts/check-flow-performance-budget.mjs');
const tmpRoots = [];
const flowNames = [
  'loginVisibleMs',
  'authFeedbackMs',
  'censoVisibleMs',
  'censoRecordReadyMs',
  'clinicalDocumentsVisibleMs',
  'backupFilesVisibleMs',
  'logoutToLoginVisibleMs',
];

const makeRoot = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-performance-budget-'));
  tmpRoots.push(root);
  return root;
};

const writeRawReport = (root, overrides = {}) => {
  const rawPath = path.join(root, 'reports/e2e/flow-performance-budget.json');
  const raw = `${JSON.stringify({
    generatedAt: '2026-01-01T12:00:00.000Z',
    status: 'passed',
    metrics: overrides.metrics ?? Object.fromEntries(flowNames.map(flow => [flow, 100])),
    budgets:
      overrides.budgets ??
      Object.fromEntries(flowNames.map(flow => [flow, { targetMs: 200, enforcedMaxMs: 300 }])),
    breakdown: { auth: { tokenMs: 25 } },
  })}\n`;
  fs.mkdirSync(path.dirname(rawPath), { recursive: true });
  fs.writeFileSync(rawPath, raw, 'utf8');
  return { rawPath, raw };
};

const runCheck = (root, args = []) =>
  spawnSync(process.execPath, [checkScriptPath, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 10000,
  });

afterEach(() => {
  for (const root of tmpRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe('flow performance budget check script', () => {
  it('keeps the clinical census hard cap below two seconds', () => {
    const config = JSON.parse(
      fs.readFileSync(
        path.join(process.cwd(), 'scripts/config/flow-performance-budgets.json'),
        'utf8'
      )
    );

    assert.equal(config.flows.censoVisibleMs.targetMs, 1500);
    assert.equal(config.flows.censoVisibleMs.enforcedMaxMs, 2000);
  });

  it('validates and publishes summary artifacts in a single pass while preserving raw JSON', () => {
    const root = makeRoot();
    const { rawPath, raw } = writeRawReport(root);

    const result = runCheck(root);

    assert.equal(result.error, undefined);
    assert.equal(result.status, 0);
    assert.equal(result.stderr, '');
    assert.ok(
      result.stdout.includes(
        '[flow-performance-budget] Report generated at reports/e2e/flow-performance-budget-summary.json and reports/e2e/flow-performance-budget.md'
      )
    );
    assert.ok(result.stdout.includes('[flow-performance-budget] OK'));
    assert.equal(
      fs.existsSync(path.join(root, 'reports/e2e/flow-performance-budget-summary.json')),
      true
    );
    assert.equal(fs.existsSync(path.join(root, 'reports/e2e/flow-performance-budget.md')), true);
    assert.equal(fs.readFileSync(rawPath, 'utf8'), raw);
  });

  it('rejects a missing source report without writing summary artifacts', () => {
    const root = makeRoot();

    const result = runCheck(root);

    assert.equal(result.error, undefined);
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes('Missing reports/e2e/flow-performance-budget.json'));
    assert.equal(
      fs.existsSync(path.join(root, 'reports/e2e/flow-performance-budget-summary.json')),
      false
    );
    assert.equal(fs.existsSync(path.join(root, 'reports/e2e/flow-performance-budget.md')), false);
  });

  it('rejects missing flow metrics without writing summary artifacts', () => {
    const root = makeRoot();
    const metrics = Object.fromEntries(flowNames.slice(1).map(flow => [flow, 100]));
    writeRawReport(root, { metrics });

    const result = runCheck(root);

    assert.equal(result.error, undefined);
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes('missing metrics or budgets for: loginVisibleMs'));
    assert.equal(
      fs.existsSync(path.join(root, 'reports/e2e/flow-performance-budget-summary.json')),
      false
    );
    assert.equal(fs.existsSync(path.join(root, 'reports/e2e/flow-performance-budget.md')), false);
  });

  it('rejects blocking violations without writing summary artifacts', () => {
    const root = makeRoot();
    const metrics = Object.fromEntries(flowNames.map(flow => [flow, 100]));
    metrics.censoVisibleMs = 350;
    writeRawReport(root, { metrics });

    const result = runCheck(root);

    assert.equal(result.error, undefined);
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes('Blocking violations detected: censoVisibleMs'));
    assert.equal(
      fs.existsSync(path.join(root, 'reports/e2e/flow-performance-budget-summary.json')),
      false
    );
    assert.equal(fs.existsSync(path.join(root, 'reports/e2e/flow-performance-budget.md')), false);
  });

  it('rejects target misses when --enforce-targets is passed without writing artifacts', () => {
    const root = makeRoot();
    const metrics = Object.fromEntries(flowNames.map(flow => [flow, 100]));
    metrics.censoVisibleMs = 250;
    writeRawReport(root, { metrics });

    const result = runCheck(root, ['--enforce-targets']);

    assert.equal(result.error, undefined);
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes('Target violations detected with --enforce-targets.'));
    assert.equal(
      fs.existsSync(path.join(root, 'reports/e2e/flow-performance-budget-summary.json')),
      false
    );
    assert.equal(fs.existsSync(path.join(root, 'reports/e2e/flow-performance-budget.md')), false);
  });
});
