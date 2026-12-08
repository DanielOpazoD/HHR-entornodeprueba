import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const readProjectFile = (relativePath: string): string =>
  readFileSync(path.join(process.cwd(), relativePath), 'utf8');

describe('firebase testing project isolation', () => {
  it('deploys Firebase Functions only to the old testing Firebase project and never re-exports retired targets', () => {
    const deployWorkflow = readProjectFile('.github/workflows/deploy-functions.yml');

    expect(deployWorkflow).toContain('--project hhr-pruebas');
    expect(deployWorkflow).not.toContain('--project hhr-serviciohospitalizados');
    expect(deployWorkflow).toContain('functions:delete');

    const retired = (deployWorkflow.match(/RETIRED_FUNCTIONS=\(([^)]*)\)/)?.[1] ?? '')
      .split(/\s+/)
      .filter(Boolean);
    const exported = new Set(
      execFileSync(process.execPath, ['scripts/list-firebase-function-targets.mjs'], {
        cwd: process.cwd(),
        encoding: 'utf8',
      })
        .trim()
        .split(',')
        .filter(Boolean)
        .map(target => target.replace(/^functions:/, ''))
    );

    expect(retired.length).toBeGreaterThan(0);
    for (const name of retired) {
      expect(exported.has(name), name).toBe(false);
    }
  });
});
