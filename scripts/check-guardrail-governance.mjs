#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { collectCiArtifactContractIssues } from './ciArtifactContractSupport.mjs';
import { EVIDENCE_DEPENDENCY_GRAPH } from './evidenceDependencyGraph.mjs';
import { loadBundleRiskLedgerReport } from './lib/bundleRiskLedger.mjs';
import { isDirectCliEntry, runIssueListCli } from './lib/cliEntry.mjs';

const CONFIG_PATH = 'scripts/config/guardrail-governance.json';
const PACKAGE_JSON_PATH = 'package.json';
const RELEASE_CONFIDENCE_CONFIG_PATH = 'scripts/config/release-confidence-pack.json';
const CI_WORKFLOW_PATH = '.github/workflows/ci-cd.yml';

const readJson = filePath => JSON.parse(fs.readFileSync(filePath, 'utf8'));

export const countCheckScriptFiles = root => {
  const scriptsDir = path.join(root, 'scripts');
  if (!fs.existsSync(scriptsDir)) {
    return 0;
  }
  return fs
    .readdirSync(scriptsDir, { withFileTypes: true })
    .filter(entry => entry.isFile() && /^check-.*\.mjs$/.test(entry.name)).length;
};

export const readGuardrailGovernanceSummary = root => {
  const config = readJson(path.join(root, CONFIG_PATH));
  const packageJson = readJson(path.join(root, PACKAGE_JSON_PATH));
  const blockingTiers = Array.isArray(config.blockingTiers) ? config.blockingTiers : [];
  const reportOnly = Array.isArray(config.reportOnly) ? config.reportOnly : [];
  const qualityChecks = Array.isArray(config.qualityAggregate?.checks)
    ? config.qualityAggregate.checks
    : [];

  return {
    blockingTierCount: blockingTiers.length,
    qualityCheckCount: qualityChecks.length,
    reportOnlyCount: reportOnly.length,
    checkScriptFileCount: countCheckScriptFiles(root),
    packageScriptCount: Object.keys(packageJson.scripts || {}).length,
  };
};

export const extractReferencedScripts = command =>
  Array.from(String(command).matchAll(/npm run ([A-Za-z0-9:_-]+)/g)).map(match => match[1]);

const extractShellEntrypoints = command =>
  Array.from(String(command).matchAll(/(?:^|[\s;&|])(?:ba)?sh\s+(scripts\/[^\s"']+\.sh)\b/g)).map(
    match => match[1]
  );

export const collectReferencedScripts = (scripts, scriptNames, visited = new Set(), root = '') => {
  const referencedScripts = new Set();

  for (const scriptName of scriptNames) {
    if (visited.has(scriptName)) {
      continue;
    }
    visited.add(scriptName);
    referencedScripts.add(scriptName);

    const scriptCommand = scripts[scriptName];
    if (typeof scriptCommand !== 'string') {
      continue;
    }

    const nestedTargets = [...extractReferencedScripts(scriptCommand)];
    if (root) {
      for (const relativeShellPath of extractShellEntrypoints(scriptCommand)) {
        const shellPath = path.join(root, relativeShellPath);
        if (fs.existsSync(shellPath)) {
          nestedTargets.push(...extractReferencedScripts(fs.readFileSync(shellPath, 'utf8')));
        }
      }
    }

    for (const nestedScriptName of nestedTargets) {
      referencedScripts.add(nestedScriptName);
      for (const transitiveScriptName of collectReferencedScripts(
        scripts,
        [nestedScriptName],
        visited,
        root
      )) {
        referencedScripts.add(transitiveScriptName);
      }
    }
  }

  return referencedScripts;
};

export const collectGuardrailGovernanceIssues = root => {
  const configPath = path.join(root, CONFIG_PATH);
  const packageJsonPath = path.join(root, PACKAGE_JSON_PATH);
  const releaseConfidenceConfigPath = path.join(root, RELEASE_CONFIDENCE_CONFIG_PATH);
  const missingCoreFiles = [
    !fs.existsSync(configPath) ? `Missing ${CONFIG_PATH}` : null,
    !fs.existsSync(packageJsonPath) ? `Missing ${PACKAGE_JSON_PATH}` : null,
  ].filter(Boolean);

  if (missingCoreFiles.length > 0) {
    return missingCoreFiles;
  }

  const config = readJson(configPath);
  const packageJson = readJson(packageJsonPath);
  const releaseConfidenceConfig = fs.existsSync(releaseConfidenceConfigPath)
    ? readJson(releaseConfidenceConfigPath)
    : null;
  const issues = [];

  if (config.version !== 1) {
    issues.push(`Expected version 1, received ${String(config.version || 'unknown')}`);
  }

  const scripts = packageJson.scripts || {};
  const blockingTiers = Array.isArray(config.blockingTiers) ? config.blockingTiers : [];
  const reportOnly = Array.isArray(config.reportOnly) ? config.reportOnly : [];
  const releaseConfidence =
    config.releaseConfidence && typeof config.releaseConfidence === 'object'
      ? config.releaseConfidence
      : null;
  const qualityAggregate =
    config.qualityAggregate && typeof config.qualityAggregate === 'object'
      ? config.qualityAggregate
      : null;

  const ensureScriptExists = (scriptName, ownerLabel) => {
    if (typeof scripts[scriptName] !== 'string') {
      issues.push(`${ownerLabel}: missing package.json script ${scriptName}`);
      return false;
    }
    return true;
  };

  for (const tier of blockingTiers) {
    const label = `blockingTiers.${tier?.id || 'unknown'}`;
    const gateScript = String(tier?.script || '');
    const requiredScripts = Array.isArray(tier?.requiredScripts) ? tier.requiredScripts : [];

    if (!gateScript) {
      issues.push(`${label}: missing script`);
      continue;
    }

    if (!ensureScriptExists(gateScript, label)) {
      continue;
    }

    if (!['inner-loop', 'merge-gate', 'release-gate'].includes(String(tier?.level || ''))) {
      issues.push(`${label}: invalid level ${String(tier?.level || 'unknown')}`);
    }

    const referencedScripts = extractReferencedScripts(scripts[gateScript]);
    for (const requiredScript of requiredScripts) {
      ensureScriptExists(requiredScript, label);
      if (!referencedScripts.includes(requiredScript)) {
        issues.push(`${label}: ${gateScript} does not reference ${requiredScript}`);
      }
    }
  }

  if (!releaseConfidence) {
    issues.push('Missing releaseConfidence section');
  } else {
    const label = 'releaseConfidence';
    const scriptName = String(releaseConfidence.script || '');
    const requiredScripts = Array.isArray(releaseConfidence.requiredScripts)
      ? releaseConfidence.requiredScripts
      : [];

    ensureScriptExists(scriptName, label);
    for (const requiredScript of requiredScripts) {
      ensureScriptExists(requiredScript, label);
    }

    if (!releaseConfidenceConfig || !Array.isArray(releaseConfidenceConfig.steps)) {
      issues.push('releaseConfidence: missing scripts/config/release-confidence-pack.json');
    } else {
      const directConfiguredScripts = releaseConfidenceConfig.steps.flatMap(step =>
        extractReferencedScripts(step?.command || '')
      );
      const configuredScripts = [
        ...collectReferencedScripts(scripts, directConfiguredScripts, new Set(), root),
      ];

      for (const requiredScript of requiredScripts) {
        if (!configuredScripts.includes(requiredScript)) {
          issues.push(`releaseConfidence: release-confidence-pack is missing ${requiredScript}`);
        }
      }
    }
  }

  if (!qualityAggregate) {
    issues.push('Missing qualityAggregate section');
  } else {
    const label = 'qualityAggregate';
    const scriptName = String(qualityAggregate.script || '');
    const checks = Array.isArray(qualityAggregate.checks) ? qualityAggregate.checks : [];

    ensureScriptExists(scriptName, label);

    const checkIds = checks.map(entry => entry?.id).filter(Boolean);
    const duplicateCheckIds = checkIds.filter((id, index) => checkIds.indexOf(id) !== index);
    if (duplicateCheckIds.length > 0) {
      issues.push(`${label}: duplicate checks ${[...new Set(duplicateCheckIds)].join(', ')}`);
    }

    for (const check of checks) {
      const checkId = String(check?.id || '');
      const group = String(check?.group || '');
      if (!checkId) {
        issues.push(`${label}: check entry missing id`);
        continue;
      }
      ensureScriptExists(checkId, label);
      if (!group) {
        issues.push(`${label}: ${checkId} missing group`);
      }
    }
  }

  for (const reportEntry of reportOnly) {
    const label = `reportOnly.${reportEntry?.id || 'unknown'}`;
    const scriptName = String(reportEntry?.script || '');
    const artifact = String(reportEntry?.artifact || '');
    if (!scriptName) {
      issues.push(`${label}: missing script`);
      continue;
    }
    ensureScriptExists(scriptName, label);
    if (!artifact) {
      issues.push(`${label}: missing artifact`);
      continue;
    }

    const evidenceNode = Object.values(EVIDENCE_DEPENDENCY_GRAPH).find(
      node => node.command === scriptName
    );
    if (!evidenceNode) {
      issues.push(`${label}: ${scriptName} is not declared in the evidence dependency graph`);
      continue;
    }
    if (!evidenceNode.artifacts.includes(artifact)) {
      issues.push(
        `${label}: ${artifact} is not produced by ${scriptName} in the evidence dependency graph`
      );
    }
  }

  const budgets = config.budgets && typeof config.budgets === 'object' ? config.budgets : null;
  if (budgets) {
    const enforceCeiling = (budgetKey, actual, subject) => {
      const limit = budgets[budgetKey];
      if (limit === undefined) return;
      if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 0) {
        issues.push(
          `budgets.${budgetKey}: expected non-negative integer, received ${String(limit)}`
        );
        return;
      }
      if (actual > limit) {
        issues.push(
          `budgets.${budgetKey}: ${subject} count ${actual} exceeds ceiling ${limit}; consolidate or retire an existing entry instead of expanding meta-governance.`
        );
      }
    };

    const qualityChecks = Array.isArray(qualityAggregate?.checks) ? qualityAggregate.checks : [];
    enforceCeiling('maxQualityChecks', qualityChecks.length, 'qualityAggregate.checks');
    enforceCeiling('maxReportOnlyGuards', reportOnly.length, 'reportOnly');
    enforceCeiling('maxCheckScriptFiles', countCheckScriptFiles(root), 'scripts/check-*.mjs');
    enforceCeiling('maxPackageScripts', Object.keys(scripts).length, 'package.json scripts');
  }

  const ciWorkflowPath = path.join(root, CI_WORKFLOW_PATH);
  if (fs.existsSync(ciWorkflowPath)) {
    const workflow = fs.readFileSync(ciWorkflowPath, 'utf8');
    for (const issue of collectCiArtifactContractIssues(workflow)) {
      issues.push(`ci-artifacts: ${issue}`);
    }
  }

  const ledgerPath = path.join(root, 'scripts/config/bundle-risk-ledger.json');
  const budgetPath = path.join(root, 'scripts/config/bundle-budget.json');
  if (fs.existsSync(ledgerPath) && fs.existsSync(budgetPath)) {
    const ledgerReport = loadBundleRiskLedgerReport(root);
    for (const issue of ledgerReport.issues) {
      issues.push(`bundle-risk-ledger: ${issue}`);
    }
  }

  return issues;
};

if (isDirectCliEntry(import.meta.url)) {
  const root = process.cwd();
  const issues = collectGuardrailGovernanceIssues(root);
  if (!fs.existsSync(path.join(root, CI_WORKFLOW_PATH))) {
    issues.push(`ci-artifacts: Missing workflow file: ${CI_WORKFLOW_PATH}`);
  }
  const summary = issues.length === 0 ? readGuardrailGovernanceSummary(root) : null;
  runIssueListCli({
    tag: 'guardrail-governance',
    failureHeader: 'Governance gaps found:',
    issues,
    okMessage: summary
      ? `OK (${summary.qualityCheckCount} quality checks, ${summary.reportOnlyCount} report-only guards, ${summary.checkScriptFileCount} check-*.mjs, ${summary.packageScriptCount} package scripts, CI artifact contract verified)`
      : 'OK',
  });
}
