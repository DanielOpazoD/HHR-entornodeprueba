import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  collectPlaywrightReportIssues,
  collectPlaywrightReportPathIsolationIssues,
} from '../check-playwright-report-clean.mjs';

const tmpRoots = [];

const makeRawReport = report => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'playwright-report-clean-'));
  tmpRoots.push(root);
  const reportPath = path.join(root, 'playwright-report.json');
  fs.writeFileSync(reportPath, JSON.stringify(report), 'utf8');
  return reportPath;
};

const makeReport = stats => makeRawReport({ stats });

afterEach(() => {
  for (const root of tmpRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe('playwright report clean guardrail', () => {
  it('accepts a report with expected tests and no release-blocking outcomes', () => {
    const reportPath = makeReport({ expected: 12, unexpected: 0, flaky: 0, interrupted: 0 });
    assert.deepEqual(collectPlaywrightReportIssues(reportPath, { label: 'critical-e2e' }), []);
  });

  it('rejects global teardown errors even when all recorded tests passed', () => {
    const reportPath = makeRawReport({
      stats: { expected: 1, unexpected: 0, flaky: 0, skipped: 0 },
      errors: [{ message: 'Synthetic global teardown failure' }],
    });
    assert.ok(
      collectPlaywrightReportIssues(reportPath).includes(
        'playwright report has 1 global error(s); release evidence is incomplete.'
      )
    );
  });

  it('accepts an explicitly empty global error list', () => {
    const reportPath = makeRawReport({
      stats: { expected: 1, unexpected: 0, flaky: 0 },
      errors: [],
    });
    assert.deepEqual(collectPlaywrightReportIssues(reportPath), []);
  });

  for (const report of [null, [], 1, 'invalid']) {
    it(`rejects malformed report root ${JSON.stringify(report)}`, () => {
      assert.ok(
        collectPlaywrightReportIssues(makeRawReport(report)).includes(
          'playwright report must be a JSON object.'
        )
      );
    });
  }

  for (const errors of [null, {}, 'none', false]) {
    it(`rejects malformed global errors ${JSON.stringify(errors)}`, () => {
      const reportPath = makeRawReport({
        stats: { expected: 1, unexpected: 0, flaky: 0 },
        errors,
      });
      assert.ok(
        collectPlaywrightReportIssues(reportPath).includes(
          'playwright report has an invalid global errors list.'
        )
      );
    });
  }

  it('rejects flaky critical e2e evidence even when retries recovered', () => {
    const reportPath = makeReport({ expected: 11, unexpected: 0, flaky: 1, interrupted: 0 });
    assert.ok(
      collectPlaywrightReportIssues(reportPath, { label: 'critical-e2e' }).includes(
        'critical-e2e has 1 flaky test(s); release evidence must be stable without retries.'
      )
    );
  });

  it('rejects interrupted evidence because the clinical flow was not fully observed', () => {
    const reportPath = makeReport({ expected: 8, unexpected: 0, flaky: 0, interrupted: 1 });
    assert.ok(
      collectPlaywrightReportIssues(reportPath, { label: 'critical-e2e' }).includes(
        'critical-e2e has 1 interrupted test(s); release evidence is incomplete.'
      )
    );
  });

  it('rejects empty reports that do not prove any clinical path', () => {
    const reportPath = makeReport({
      expected: 0,
      unexpected: 0,
      flaky: 0,
      interrupted: 0,
      skipped: 0,
    });
    assert.ok(
      collectPlaywrightReportIssues(reportPath, { label: 'critical-e2e' }).includes(
        'critical-e2e did not record any executed tests.'
      )
    );
  });

  it('rejects a skipped-only report that never exercised the application', () => {
    const reportPath = makeReport({ expected: 0, unexpected: 0, flaky: 0, skipped: 38 });
    assert.ok(
      collectPlaywrightReportIssues(reportPath).includes(
        'playwright report did not record any executed tests.'
      )
    );
  });

  it('accepts executed evidence with explicitly skipped unrelated cases', () => {
    const reportPath = makeReport({ expected: 12, unexpected: 0, flaky: 0, skipped: 2 });
    assert.deepEqual(collectPlaywrightReportIssues(reportPath), []);
  });

  for (const [field, value] of [
    ['expected', -1],
    ['expected', 1.5],
    ['expected', undefined],
    ['unexpected', 'invalid'],
    ['unexpected', '0'],
    ['flaky', null],
    ['flaky', -1],
    ['skipped', -1],
    ['interrupted', true],
  ]) {
    it(`rejects malformed ${field} count (${String(value)}) instead of treating it as zero`, () => {
      const reportPath = makeReport({ expected: 12, unexpected: 0, flaky: 0, [field]: value });
      assert.ok(
        collectPlaywrightReportIssues(reportPath).includes(
          `playwright report has an invalid ${field} count; expected a non-negative safe integer.`
        )
      );
    });
  }

  for (const executed of [0, 1]) {
    it(`rejects critical omissions with ${executed} executed cases and names the case`, () => {
      const reportPath = makeRawReport({
        stats: { expected: executed, unexpected: 0, flaky: 0, skipped: 1 },
        suites: [
          {
            file: 'e2e/synthetic.spec.ts',
            specs: [
              {
                title: 'synthetic skipped case',
                tests: [{ status: 'skipped', results: [{ status: 'skipped' }] }],
              },
            ],
          },
        ],
      });
      const joined = collectPlaywrightReportIssues(reportPath, {
        label: 'critical-e2e',
        allowSkipped: false,
      }).join(' ');
      assert.ok(joined.includes('critical-e2e'));
      assert.ok(joined.includes('synthetic skipped case'));

      const cli = spawnSync(
        process.execPath,
        ['scripts/check-playwright-report-clean.mjs', reportPath, '--label', 'critical-e2e'],
        { encoding: 'utf8' }
      );
      assert.equal(cli.status, 1);
      assert.ok(cli.stderr.includes('critical-e2e'));
      assert.ok(cli.stderr.includes('synthetic skipped case'));
    });
  }

  it('accepts a collection report with skipped cases when execution is not required', () => {
    const reportPath = makeReport({ expected: 0, unexpected: 0, flaky: 0, skipped: 38 });
    assert.deepEqual(
      collectPlaywrightReportIssues(reportPath, { requireAnyRecordedTest: false }),
      []
    );
  });
});

describe('Playwright report path isolation', () => {
  const makeIsolationRoot = () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'playwright-report-isolation-'));
    tmpRoots.push(root);
    return root;
  };

  it('accepts two independent report files', () => {
    const root = makeIsolationRoot();
    assert.deepEqual(
      collectPlaywrightReportPathIsolationIssues(
        path.join(root, 'critical.json'),
        path.join(root, 'performance.json')
      ),
      []
    );
  });

  it('rejects normalized aliases for the same report file', () => {
    const root = makeIsolationRoot();
    const criticalPath = path.join(root, 'critical.json');
    assert.ok(
      collectPlaywrightReportPathIsolationIssues(
        criticalPath,
        path.join(root, '.', 'critical.json')
      ).includes('Critical E2E and flow performance reports must use different paths.')
    );
  });

  it('rejects a dangling symlink that could redirect critical evidence', () => {
    const root = makeIsolationRoot();
    const criticalPath = path.join(root, 'critical.json');
    const performancePath = path.join(root, 'performance.json');
    fs.symlinkSync(performancePath, criticalPath);
    assert.ok(
      collectPlaywrightReportPathIsolationIssues(criticalPath, performancePath).includes(
        'Critical E2E report path must not be a symbolic link.'
      )
    );
  });
});
