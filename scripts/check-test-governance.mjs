#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { isDirectCliEntry } from './lib/cliEntry.mjs';
import { collectTestRuntimeGovernanceIssues } from './testRuntimeGovernanceSupport.mjs';
import { collectCurrentUnitShardBalanceIssues } from './unitShardBalanceSupport.mjs';

const testRoots = new Set(['it', 'test', 'describe']);
// Keep the existing name-based policy; inspect syntax rather than fixture text.
// This is not symbol resolution: renamed imports and dynamic keys need review.
export const findTestModifiers = (relative, content) => {
  if (!/\b(?:only|skip)\b/.test(content)) return [];
  const source = ts.createSourceFile(relative, content, ts.ScriptTarget.Latest, true);
  const chain = expression => {
    if (ts.isIdentifier(expression)) return [{ name: expression.text, node: expression }];
    if (ts.isPropertyAccessExpression(expression)) {
      const prefix = chain(expression.expression);
      return prefix.length
        ? [...prefix, { name: expression.name.text, node: expression.name }]
        : [];
    }
    if (
      ts.isElementAccessExpression(expression) &&
      ts.isStringLiteral(expression.argumentExpression)
    ) {
      const prefix = chain(expression.expression);
      return prefix.length
        ? [
            ...prefix,
            { name: expression.argumentExpression.text, node: expression.argumentExpression },
          ]
        : [];
    }
    if (ts.isCallExpression(expression)) return chain(expression.expression);
    if (ts.isTaggedTemplateExpression(expression)) return chain(expression.tag);
    if (
      ts.isParenthesizedExpression(expression) ||
      ts.isAsExpression(expression) ||
      ts.isTypeAssertionExpression(expression) ||
      ts.isSatisfiesExpression(expression) ||
      ts.isNonNullExpression(expression)
    ) {
      return chain(expression.expression);
    }
    return [];
  };
  const found = new Map();
  const visit = node => {
    if (ts.isCallExpression(node)) {
      const members = chain(node.expression);
      const rootIndex = members.findIndex(member => testRoots.has(member.name));
      if (rootIndex !== -1) {
        for (const modifier of members.slice(rootIndex + 1)) {
          if (modifier.name !== 'skip' && modifier.name !== 'only') continue;
          const position = modifier.node.getStart(source);
          found.set(`${modifier.name}:${position}`, {
            rule: modifier.name,
            line: source.getLineAndCharacterOfPosition(position).line + 1,
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return [...found.values()];
};

if (isDirectCliEntry(import.meta.url)) {
  const projectRoot = process.cwd();
  const testsRoot = path.join(projectRoot, 'src', 'tests');

  const allowedSkipFiles = new Set(['src/tests/security/firestore-rules.test.ts']);
  const testFilePattern = /\.(test|spec)\.(ts|tsx|js|jsx)$/;
  const violations = [];

  const toPosixRelative = filePath =>
    path.relative(projectRoot, filePath).split(path.sep).join('/');

  const walk = dir => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (!testFilePattern.test(entry.name)) {
        continue;
      }

      const relative = toPosixRelative(fullPath);
      const content = fs.readFileSync(fullPath, 'utf8');
      const lines = content.split('\n');
      for (const modifier of findTestModifiers(relative, content)) {
        if (modifier.rule === 'skip' && allowedSkipFiles.has(relative)) continue;
        violations.push({ relative, ...modifier, source: lines[modifier.line - 1].trim() });
      }
    }
  };

  const runtimeConfigPath = path.join(projectRoot, 'scripts/config/test-runtime-governance.json');
  const hasRuntimeConfig = fs.existsSync(runtimeConfigPath);

  if (!fs.existsSync(testsRoot) && !hasRuntimeConfig) {
    console.log('[test-governance] src/tests not found, skipping check.');
    process.exit(0);
  }

  if (fs.existsSync(testsRoot)) {
    walk(testsRoot);
  }

  const runtimeIssues = hasRuntimeConfig
    ? [
        ...collectTestRuntimeGovernanceIssues(projectRoot),
        ...collectCurrentUnitShardBalanceIssues(projectRoot),
      ]
    : [];

  if (violations.length > 0 || runtimeIssues.length > 0) {
    console.error('[test-governance] Found test governance violations:');
    for (const violation of violations) {
      console.error(
        `- ${violation.relative}:${violation.line} [${violation.rule}] ${violation.source}`
      );
    }
    for (const issue of runtimeIssues) {
      console.error(`- ${issue}`);
    }
    process.exit(1);
  }

  console.log('[test-governance] OK (skip/only markers, runtime contract, and unit shard balance)');
}
