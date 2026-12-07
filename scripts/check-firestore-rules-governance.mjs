#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { findCriticalAccessMatrixDrift } from './firestoreRulesCriticalAccessMatrixSupport.mjs';
import { isDirectCliEntry, runIssueListCli } from './lib/cliEntry.mjs';
import { RULE_ASSETS } from './rulesSourceSupport.mjs';

export const DEFAULT_RULES_SOURCE_GOVERNANCE_LIMITS = {
  maxGeneratedLines: 1050,
  maxFirestoreFragmentLines: 180,
};

const countSourceLines = content => {
  const normalized = content.replace(/\r\n/g, '\n');
  const withoutFinalNewline = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized;
  return withoutFinalNewline.length === 0 ? 0 : withoutFinalNewline.split('\n').length;
};

const defaultCountLines = (root, file) => {
  const absolutePath = path.join(root, file);
  if (!fs.existsSync(absolutePath)) {
    return 0;
  }
  return countSourceLines(fs.readFileSync(absolutePath, 'utf8'));
};

/**
 * @param {string} root
 * @param {{
 *   maxGeneratedLines?: number,
 *   maxFirestoreFragmentLines?: number,
 *   firestoreSources?: string[],
 *   generatedFile?: string,
 *   countLines?: (file: string) => number,
 *   fileExists?: (file: string) => boolean,
 * }} [options]
 * @returns {string[]}
 */
export const collectRulesSourceGovernanceIssues = (root, options = {}) => {
  const maxGeneratedLines =
    options.maxGeneratedLines ?? DEFAULT_RULES_SOURCE_GOVERNANCE_LIMITS.maxGeneratedLines;
  const maxFirestoreFragmentLines =
    options.maxFirestoreFragmentLines ??
    DEFAULT_RULES_SOURCE_GOVERNANCE_LIMITS.maxFirestoreFragmentLines;
  const firestoreSources = options.firestoreSources ?? RULE_ASSETS.firestore.sources;
  const generatedFile = options.generatedFile ?? RULE_ASSETS.firestore.output;
  const countLines = options.countLines ?? (file => defaultCountLines(root, file));
  const fileExists = options.fileExists ?? (file => fs.existsSync(path.join(root, file)));
  const issues = [];

  if (!fileExists(generatedFile)) {
    issues.push(`${generatedFile} is missing.`);
  } else {
    const generatedLines = countLines(generatedFile);
    if (generatedLines > maxGeneratedLines) {
      issues.push(
        `${generatedFile} has ${generatedLines} lines; keep generated rules within the ${maxGeneratedLines} line limit.`
      );
    }
  }

  for (const relativePath of firestoreSources) {
    if (!fileExists(relativePath)) {
      issues.push(`${relativePath} is missing from the editable Firestore rules source.`);
      continue;
    }

    const lineCount = countLines(relativePath);
    if (lineCount > maxFirestoreFragmentLines) {
      issues.push(
        `${relativePath} has ${lineCount} lines; split or simplify before exceeding ${maxFirestoreFragmentLines} lines.`
      );
    }
  }

  return issues;
};

if (isDirectCliEntry(import.meta.url)) {
  const root = process.cwd();
  const generatedFile = RULE_ASSETS.firestore.output;
  const generatedRulesPath = path.join(root, generatedFile);
  const sourceLimitIssues = collectRulesSourceGovernanceIssues(root);
  const matrixDriftIssues = fs.existsSync(generatedRulesPath)
    ? findCriticalAccessMatrixDrift(fs.readFileSync(generatedRulesPath, 'utf8'))
    : [];
  const generatedLines = defaultCountLines(root, generatedFile);
  runIssueListCli({
    tag: 'firestore-rules-governance',
    failureHeader: 'Governance gaps found:',
    issues: [...sourceLimitIssues, ...matrixDriftIssues],
    okMessage: `OK (${generatedLines}/${DEFAULT_RULES_SOURCE_GOVERNANCE_LIMITS.maxGeneratedLines} generated lines, ${RULE_ASSETS.firestore.sources.length} fragments and critical access matrix verified)`,
  });
}
