import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { QUALITY_CHECKS, runQualityChecks } from '../check-quality-aggregate.mjs';

describe('quality aggregate support', () => {
  it('keeps real quality checks inline and wired to package.json scripts', () => {
    const ids = QUALITY_CHECKS.map(entry => entry.id);
    assert.ok(ids.length <= 6, `expected <= 6 quality checks, got ${ids.length}`);
    assert.ok(ids.includes('check:repo-hygiene'));
    assert.ok(ids.includes('check:secret-leaks'));
    assert.ok(ids.includes('check:shared-functions-contracts'));
    assert.ok(!ids.includes('check:domain-hotspot-boundary'));
    const scripts = JSON.parse(fs.readFileSync('package.json', 'utf8')).scripts;
    for (const id of ids) {
      assert.notEqual(scripts[id], undefined, `missing package.json script ${id}`);
    }
  });

  it('executes checks and reports passing and failing steps', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hhr-quality-cli-'));
    try {
      fs.writeFileSync(
        path.join(root, 'package.json'),
        JSON.stringify({
          scripts: {
            'check:ok-step': 'node -e "console.log(123456)"',
            'check:fail-step': 'node -e "console.error(\'boom\'); process.exit(17)"',
          },
        })
      );

      const passing = await runQualityChecks([{ id: 'check:ok-step', group: 'size' }], { root });
      assert.equal(passing.passed, true);
      assert.deepEqual(passing.failures, []);
      assert.equal(passing.results[0].id, 'check:ok-step');
      assert.equal(passing.results[0].status, 'passed');
      assert.ok(passing.results[0].stdout.includes('123456'));

      const failing = await runQualityChecks(
        [
          { id: 'check:ok-step', group: 'governance' },
          { id: 'check:fail-step', group: 'tests' },
        ],
        { root }
      );
      assert.equal(failing.passed, false);
      assert.deepEqual(failing.failures, ['check:fail-step']);
      assert.deepEqual(
        failing.results.map(r => r.status),
        ['passed', 'failed']
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
