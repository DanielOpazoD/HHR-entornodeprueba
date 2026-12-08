import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkServerlessRuntimeGovernance } from '../../../scripts/check-serverless-runtime-governance.mjs';

const roots: string[] = [];

const runGuard = (files: Record<string, string> = {}) => {
  const root = mkdtempSync(path.join(tmpdir(), 'hhr-serverless-gov-'));
  roots.push(root);
  const tree: Record<string, string> = {
    '.nvmrc': '22\n',
    'package.json': JSON.stringify({ engines: { node: '22.x' } }),
    'functions/package.json': JSON.stringify({ engines: { node: '22' } }),
    'netlify.toml': '[build.environment]\nNODE_VERSION = "22"\n',
    'docs/RUNBOOK_NETLIFY_SERVERLESS_DEPLOY.md': '',
    'docs/RUNBOOK_AI_PROVIDER_OPERATIONS.md': '',
    'netlify/functions/operational-telemetry.ts': 'export const handler = () => {};',
    ...files,
  };
  for (const [file, content] of Object.entries(tree)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), content);
  }
  const result = checkServerlessRuntimeGovernance(root);
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
};

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('check-serverless-runtime-governance', () => {
  it('passes when Node runtimes, runbooks and retired endpoints are aligned', () => {
    expect(runGuard().status).toBe(0);
    expect(checkServerlessRuntimeGovernance(process.cwd()).status).toBe(0);
  });

  it('rejects Node major drift between .nvmrc, package.json and netlify.toml', () => {
    const result = runGuard({
      'netlify.toml': '[build.environment]\nNODE_VERSION = "20"\n',
    });
    expect(result.status).toBe(1);
    expect(result.output).toContain('Root runtime drift');
  });

  it('rejects missing functions engines.node', () => {
    const result = runGuard({ 'functions/package.json': JSON.stringify({}) });
    expect(result.status).toBe(1);
    expect(result.output).toContain('functions/package.json must declare engines.node');
  });

  it('rejects reopening endpoints retired by the owner', () => {
    const result = runGuard({ 'netlify/functions/clinical-ai-summary.ts': '' });
    expect(result.status).toBe(1);
    expect(result.output).toContain('el endpoint clinical-ai-summary se retiró a propósito');
  });
});
