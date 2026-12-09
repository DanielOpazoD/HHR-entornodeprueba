import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  buildAuditAttemptEnv,
  buildAuditReproducibilityMetadata,
  classifyAuditFailure,
  getAuditFailureGuidance,
  shouldRetryAuditWithSystemCa,
} from '../lib/dependencyAuditSupport.mjs';

describe('dependency audit support', () => {
  it('classifies npm audit certificate trust failures distinctly', () => {
    assert.equal(
      classifyAuditFailure({
        stdout: '',
        stderr:
          'request to https://registry.npmjs.org/-/npm/v1/security/advisories/bulk failed, reason: unable to verify the first certificate',
      }),
      'certificate_untrusted'
    );

    assert.equal(
      classifyAuditFailure({
        stdout: '',
        stderr: 'curl: (60) SSL certificate problem: unable to get local issuer certificate',
      }),
      'certificate_untrusted'
    );

    assert.equal(
      classifyAuditFailure({
        stdout: '',
        stderr: 'npm ERR! code SELF_SIGNED_CERT_IN_CHAIN',
      }),
      'certificate_untrusted'
    );
  });

  it('classifies registry policy blocks separately from generic audit failures', () => {
    assert.equal(
      classifyAuditFailure({
        stdout:
          '<html><title>Application Blocked</title><body>FortiGate Application Control blocked Npmjs</body></html>',
        stderr: 'npm error 403 Forbidden - registry.npmjs.org',
      }),
      'registry_policy_blocked'
    );
  });

  it('returns operator guidance for external audit blockers', () => {
    assert.ok(getAuditFailureGuidance('certificate_untrusted').includes('npm CA'));
    assert.ok(
      getAuditFailureGuidance('certificate_untrusted').includes(
        'docs/CI_GATES_AND_FAILURE_RUNBOOKS.md'
      )
    );
    assert.ok(getAuditFailureGuidance('registry_policy_blocked').includes('allowlist'));
  });

  it('builds exact local and CI repro steps for dependency audit blockers', () => {
    const metadata = buildAuditReproducibilityMetadata({
      failureCategories: ['certificate_untrusted', 'network_unavailable'],
    });

    assert.equal(metadata.status, 'external_blocker');
    assert.deepEqual(metadata.localCommands, [
      'NODE_OPTIONS=--use-system-ca npm run check:dependency-vulnerabilities',
      'npm config get cafile',
      'npm ping --registry=https://registry.npmjs.org',
    ]);
    assert.ok(metadata.ciEvidence.includes('GitHub Actions'));
    assert.ok(metadata.mustNotDo.includes('npm config set strict-ssl false'));
  });

  it('retries certificate failures with the system CA option exactly once', () => {
    assert.equal(
      shouldRetryAuditWithSystemCa({
        failureCategory: 'certificate_untrusted',
        nodeOptions: '',
      }),
      true
    );

    const retryEnv = buildAuditAttemptEnv({ NODE_OPTIONS: '--trace-warnings' });
    assert.equal(retryEnv.NODE_OPTIONS, '--trace-warnings --use-system-ca');

    assert.equal(
      shouldRetryAuditWithSystemCa({
        failureCategory: 'certificate_untrusted',
        nodeOptions: '--use-system-ca',
      }),
      false
    );
  });

  it('lets the dependency audit script recover from a certificate-only npm audit failure', () => {
    const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dependency-audit-'));
    try {
      const fakeBinDir = path.join(fixtureDir, 'bin');
      const functionsDir = path.join(fixtureDir, 'functions');
      const horasExtrasDir = path.join(fixtureDir, 'apps', 'horas-extras');
      fs.mkdirSync(fakeBinDir);
      fs.mkdirSync(functionsDir);
      fs.mkdirSync(horasExtrasDir, { recursive: true });

      const manifest = JSON.stringify({ name: 'audit-fixture', version: '1.0.0' });
      const lockfile = JSON.stringify({ name: 'audit-fixture', lockfileVersion: 3, packages: {} });
      fs.writeFileSync(path.join(fixtureDir, 'package.json'), manifest);
      fs.writeFileSync(path.join(fixtureDir, 'package-lock.json'), lockfile);
      fs.writeFileSync(path.join(functionsDir, 'package.json'), manifest);
      fs.writeFileSync(path.join(functionsDir, 'package-lock.json'), lockfile);
      fs.writeFileSync(path.join(horasExtrasDir, 'package.json'), manifest);
      fs.writeFileSync(path.join(horasExtrasDir, 'package-lock.json'), lockfile);

      const fakeNpmPath = path.join(fakeBinDir, 'npm');
      const recordedArgsPath = path.join(fixtureDir, 'npm-args.log');
      fs.writeFileSync(
        fakeNpmPath,
        [
          '#!/bin/sh',
          `printf '%s\\n' "$*" >> "${recordedArgsPath}"`,
          'if printf "%s" "$NODE_OPTIONS" | grep -q -- "--use-system-ca"; then',
          '  printf \'{"metadata":{"vulnerabilities":{"info":0,"low":0,"moderate":0,"high":0,"critical":0,"total":0}},"vulnerabilities":{}}\\n\'',
          '  exit 0',
          'fi',
          'echo "request to https://registry.npmjs.org/-/npm/v1/security/advisories/bulk failed, reason: unable to verify the first certificate" >&2',
          'exit 1',
          '',
        ].join('\n')
      );
      fs.chmodSync(fakeNpmPath, 0o755);

      const scriptPath = path.join(process.cwd(), 'scripts/check-dependency-vulnerabilities.mjs');
      execFileSync(process.execPath, [scriptPath], {
        cwd: fixtureDir,
        env: {
          ...process.env,
          PATH: `${fakeBinDir}${path.delimiter}${process.env.PATH || ''}`,
          NODE_OPTIONS: '',
        },
        encoding: 'utf8',
      });

      const recordedInvocations = fs.readFileSync(recordedArgsPath, 'utf8').trim().split('\n');
      assert.ok(recordedInvocations.length >= 2);
      assert.deepEqual(new Set(recordedInvocations), new Set(['audit --audit-level=high --json']));

      const report = JSON.parse(
        fs.readFileSync(path.join(fixtureDir, 'reports/security/dependency-audit.json'), 'utf8')
      );

      assert.equal(report.overallStatus, 'ok');
      assert.equal(report.workspaces.length, 3);
      assert.equal(
        report.workspaces.every(
          workspace =>
            workspace.firstFailureCategory === 'certificate_untrusted' &&
            workspace.recoveryAttempted === 'system_ca_retry' &&
            workspace.retriedWithSystemCa
        ),
        true
      );

      const markdown = fs.readFileSync(
        path.join(fixtureDir, 'reports/security/dependency-audit.md'),
        'utf8'
      );
      assert.ok(markdown.includes('- First failure category: `certificate_untrusted`'));
      assert.ok(markdown.includes('- Retried with system CA: `yes`'));
      assert.ok(markdown.includes('## Reproducibility'));
      assert.ok(markdown.includes('npm ping --registry=https://registry.npmjs.org'));
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });
});
