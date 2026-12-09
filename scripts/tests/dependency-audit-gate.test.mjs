import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { runDependencyAudit } from '../check-dependency-vulnerabilities.mjs';

const WORKSPACES = ['root', 'functions', 'horas-extras'];
const workspaceDir = (root, workspace) =>
  workspace === 'root'
    ? root
    : workspace === 'functions'
      ? path.join(root, 'functions')
      : path.join(root, 'apps', 'horas-extras');

const auditReport = (severity, name = 'fixture-package') => ({
  auditReportVersion: 2,
  vulnerabilities: severity
    ? {
        [name]: {
          name,
          severity,
          nodes: [`node_modules/${name}`],
          via: [{ name, dependency: name, severity, url: 'https://example.test/advisory' }],
        },
      }
    : {},
  metadata: {
    vulnerabilities: {
      info: 0,
      low: 0,
      moderate: Number(severity === 'moderate'),
      high: Number(severity === 'high'),
      critical: Number(severity === 'critical'),
      total: Number(Boolean(severity)),
    },
  },
});

const runAudit = (outputs = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dependency-audit-gate-'));
  try {
    for (const workspace of WORKSPACES) {
      const directory = workspaceDir(root, workspace);
      fs.mkdirSync(directory, { recursive: true });
      fs.writeFileSync(path.join(directory, 'package.json'), '{}');
      fs.writeFileSync(path.join(directory, 'package-lock.json'), '{"packages":{}}');
    }
    const result = runDependencyAudit({
      root,
      env: { ...process.env, NODE_OPTIONS: '' },
      runWorkspaceAudit: workspace => {
        const output = outputs[workspace.id] ?? {
          stdout: JSON.stringify(auditReport()),
          exitCode: 0,
        };
        return {
          status: output.exitCode,
          stdout: output.stdout,
          stderr: '',
        };
      },
    });
    return {
      ...result,
      summary: JSON.parse(
        fs.readFileSync(path.join(root, 'reports/security/dependency-audit.json'), 'utf8')
      ),
      markdown: fs.readFileSync(path.join(root, 'reports/security/dependency-audit.md'), 'utf8'),
    };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
};

const runAuditCli = (outputs = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dependency-audit-gate-cli-'));
  try {
    fs.mkdirSync(path.join(root, 'bin'));
    for (const workspace of WORKSPACES) {
      const directory = workspaceDir(root, workspace);
      fs.mkdirSync(directory, { recursive: true });
      fs.writeFileSync(path.join(directory, 'package.json'), '{}');
      fs.writeFileSync(path.join(directory, 'package-lock.json'), '{"packages":{}}');
      fs.writeFileSync(
        path.join(directory, 'audit-output.json'),
        JSON.stringify(outputs[workspace] ?? { stdout: JSON.stringify(auditReport()), exitCode: 0 })
      );
    }
    const npm = path.join(root, 'bin/npm');
    fs.writeFileSync(
      npm,
      [
        '#!/usr/bin/env node',
        'const fs = require("node:fs");',
        'if (JSON.stringify(process.argv.slice(2)) !== JSON.stringify(["audit", "--audit-level=high", "--json"])) process.exit(2);',
        'const result = JSON.parse(fs.readFileSync("audit-output.json", "utf8"));',
        'process.stdout.write(result.stdout);',
        'process.exit(result.exitCode);',
      ].join('\n')
    );
    fs.chmodSync(npm, 0o755);
    const result = spawnSync(
      process.execPath,
      [path.resolve('scripts/check-dependency-vulnerabilities.mjs')],
      {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...process.env,
          NODE_OPTIONS: '',
          PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH}`,
        },
      }
    );
    return {
      ...result,
      summary: JSON.parse(
        fs.readFileSync(path.join(root, 'reports/security/dependency-audit.json'), 'utf8')
      ),
      markdown: fs.readFileSync(path.join(root, 'reports/security/dependency-audit.md'), 'utf8'),
    };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
};

describe('dependency audit gate after retiring the withdrawn braces advisory exception', () => {
  it('accepts all workspaces without blocking findings and preserves moderate findings', () => {
    const report = auditReport('moderate');
    const result = runAudit({ root: { stdout: JSON.stringify(report), exitCode: 0 } });
    assert.equal(result.status, 0);
    assert.equal(result.summary.overallStatus, 'ok');
    assert.equal(result.summary.policy.scope, 'all dependencies');
    assert.deepEqual(result.summary.policy.blockingSeverities, ['high', 'critical']);
    assert.equal(result.summary.workspaces[0].id, 'root');
    assert.equal(result.summary.workspaces[0].status, 'ok');
    assert.equal(result.summary.workspaces[0].counts.moderate, 1);
    assert.deepEqual(result.summary.workspaces[0].report, report);
    assert.equal(result.summary.workspaces[1].id, 'functions');
    assert.equal(result.summary.workspaces[1].status, 'ok');
    assert.equal(result.summary.workspaces[2].id, 'horas-extras');
    assert.equal(result.summary.workspaces[2].status, 'ok');
    assert.equal('exception' in result.summary, false);
    assert.ok(result.markdown.includes('fixture-package [moderate]'));
  });

  for (const [workspace, severity] of [
    ['root', 'high'],
    ['root', 'critical'],
    ['functions', 'high'],
    ['functions', 'critical'],
    ['horas-extras', 'high'],
    ['horas-extras', 'critical'],
  ]) {
    it(`blocks ${workspace} ${severity} findings while preserving raw evidence`, () => {
      const report = auditReport(severity);
      const result = runAudit({ [workspace]: { stdout: JSON.stringify(report), exitCode: 1 } });
      assert.equal(result.status, 1);
      assert.equal(result.summary.overallStatus, 'failed');
      const ws = result.summary.workspaces.find(w => w.id === workspace);
      assert.ok(ws);
      assert.equal(ws.status, 'vulnerable');
      assert.equal(ws.exitCode, 1);
      assert.deepEqual(ws.report, report);
      assert.ok(result.stderr.includes('Dependency audit failed'));
      assert.ok(result.markdown.includes(`fixture-package [${severity}]`));
    });
  }

  it('blocks braces if npm ever reports it as high again', () => {
    const report = auditReport('high', 'braces');
    const result = runAudit({ root: { stdout: JSON.stringify(report), exitCode: 1 } });
    assert.equal(result.status, 1);
    assert.equal(result.summary.overallStatus, 'failed');
    assert.deepEqual(result.summary.workspaces[0].report, report);
    assert.ok(result.markdown.includes('braces [high]'));
  });

  it('does not treat unavailable audit evidence as a clean report', () => {
    const result = runAudit({ root: { stdout: JSON.stringify(auditReport()), exitCode: 1 } });
    assert.equal(result.status, 1);
    assert.equal(result.summary.workspaces[0].status, 'unavailable');
    assert.equal(result.summary.workspaces[0].exitCode, 1);
  });

  it('blocks invalid audit output', () => {
    const result = runAudit({ functions: { stdout: 'not JSON', exitCode: 0 } });
    assert.equal(result.status, 1);
    assert.equal(result.summary.workspaces[1].status, 'invalid_output');
  });

  it('invokes npm audit with exact expected flags when executed as CLI', () => {
    const report = auditReport('moderate');
    const result = runAuditCli({ root: { stdout: JSON.stringify(report), exitCode: 0 } });
    assert.equal(result.status, 0);
    assert.equal(result.summary.overallStatus, 'ok');
    assert.ok(result.markdown.includes('fixture-package [moderate]'));
  });
});
