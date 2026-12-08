import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { QUALITY_CHECKS, runQualityChecks } from '../../../scripts/check-quality-aggregate.mjs';

describe('quality aggregate support', () => {
  it('keeps real quality checks inline and wired to package.json scripts', () => {
    const ids = QUALITY_CHECKS.map((entry: { id: string }) => entry.id);
    expect(ids).toContain('check:repo-hygiene');
    expect(ids).toContain('check:security');
    expect(ids).toContain('check:cudyr-source-parser');
    expect(ids).toContain('check:shared-functions-contracts');
    expect(ids).not.toContain('check:domain-hotspot-boundary');
    const scripts = JSON.parse(fs.readFileSync('package.json', 'utf8')).scripts;
    for (const id of ids) {
      expect(scripts[id], `missing package.json script ${id}`).toBeDefined();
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
      expect(passing.passed).toBe(true);
      expect(passing.failures).toEqual([]);
      expect(passing.results[0]).toMatchObject({ id: 'check:ok-step', status: 'passed' });
      expect(passing.results[0].stdout).toContain('123456');

      const failing = await runQualityChecks(
        [
          { id: 'check:ok-step', group: 'governance' },
          { id: 'check:fail-step', group: 'tests' },
        ],
        { root }
      );
      expect(failing.passed).toBe(false);
      expect(failing.failures).toEqual(['check:fail-step']);
      expect(failing.results.map((r: { status: string }) => r.status)).toEqual([
        'passed',
        'failed',
      ]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
