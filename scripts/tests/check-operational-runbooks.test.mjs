import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, it } from 'node:test';

const roots = [];

afterEach(() => {
  roots.splice(0).forEach(root => fs.rmSync(root, { recursive: true, force: true }));
});

const writeFixtureWorkspace = extraRunbookContent => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'operational-runbooks-check-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(root, 'functions'), { recursive: true });

  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({
      scripts: {
        'check:operational-runbooks': 'echo ok',
        'check:serverless-runtime-governance': 'echo ok',
        'check:netlify-functions-bundle': 'echo ok',
      },
    })
  );
  fs.writeFileSync(
    path.join(root, 'functions/package.json'),
    JSON.stringify({ scripts: { 'audit:legacy-viewer-alias': 'echo ok' } })
  );

  const docs = {
    'docs/DOCUMENTATION_MAP.md': [
      '- [Sync](./RUNBOOK_SYNC_RESILIENCE.md)',
      '- [Support](./RUNBOOK_SUPPORT_OPERATIONS.md)',
      '- [Auth](./RUNBOOK_AUTH_ACCESS_INCIDENTS.md)',
    ].join('\n'),
    'docs/RUNBOOK_SYNC_RESILIENCE.md': 'npm run check:operational-runbooks',
    'docs/RUNBOOK_SUPPORT_OPERATIONS.md':
      'npm run check:serverless-runtime-governance\nnpm run check:netlify-functions-bundle',
    'docs/RUNBOOK_AUTH_ACCESS_INCIDENTS.md':
      extraRunbookContent ?? 'cd functions && npm run audit:legacy-viewer-alias',
  };
  for (const [relativePath, content] of Object.entries(docs)) {
    fs.writeFileSync(path.join(root, relativePath), content);
  }

  return root;
};

describe('check-operational-runbooks.mjs', () => {
  it('passes when every npm run command in runbooks exists in its matching package.json', () => {
    const root = writeFixtureWorkspace();
    const result = spawnSync(
      process.execPath,
      [path.resolve('scripts/check-operational-runbooks.mjs')],
      { cwd: root, encoding: 'utf8' }
    );

    assert.equal(result.status, 0);
    assert.ok(result.stdout.includes('[operational-runbooks] OK'));
  });

  it('fails naming the runbook and missing script when an incident runbook references a nonexistent npm command', () => {
    const root = writeFixtureWorkspace('npm run report:does-not-exist');
    const result = spawnSync(
      process.execPath,
      [path.resolve('scripts/check-operational-runbooks.mjs')],
      { cwd: root, encoding: 'utf8' }
    );

    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes('docs/RUNBOOK_AUTH_ACCESS_INCIDENTS.md'));
    assert.ok(result.stderr.includes('npm run report:does-not-exist'));
    assert.ok(result.stderr.includes('package.json'));
  });

  it('fails when any nested markdown file under docs/ references a nonexistent npm command', () => {
    const root = writeFixtureWorkspace();
    fs.mkdirSync(path.join(root, 'docs/architecture'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'docs/architecture/GUIDE.md'),
      'Run `npm run check:ghost-command` before merging.'
    );
    const result = spawnSync(
      process.execPath,
      [path.resolve('scripts/check-operational-runbooks.mjs')],
      { cwd: root, encoding: 'utf8' }
    );

    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes('docs/architecture/GUIDE.md'));
    assert.ok(result.stderr.includes('npm run check:ghost-command'));
  });
});
