#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { isDirectCliEntry } from './lib/cliEntry.mjs';
import { collectCurrentUnitShardBalanceIssues } from './unitShardBalanceSupport.mjs';

const testRoots = new Set(['it', 'test', 'describe']);
const HAS_MODIFIER_CANDIDATE = /(?:\.|\[)\s*['"]?(?:only|skip)\b/;

// Keep the existing name-based policy; inspect syntax rather than fixture text.
// This is not symbol resolution: renamed imports and dynamic keys need review.
export const findTestModifiers = (relative, content) => {
  if (!HAS_MODIFIER_CANDIDATE.test(content)) return [];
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

export const runTestGovernanceCheck = (projectRoot = process.cwd()) => {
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
      const modifiers = findTestModifiers(relative, content);
      if (modifiers.length === 0) continue;
      const lines = content.split('\n');
      for (const modifier of modifiers) {
        if (modifier.rule === 'skip' && allowedSkipFiles.has(relative)) continue;
        violations.push({ relative, ...modifier, source: lines[modifier.line - 1].trim() });
      }
    }
  };

  const shardConfigPath = path.join(projectRoot, 'scripts/config/unit-shard-balance.json');
  const hasShardConfig = fs.existsSync(shardConfigPath);

  if (!fs.existsSync(testsRoot) && !hasShardConfig) {
    return {
      status: 0,
      stdout: '[test-governance] src/tests not found, skipping check.\n',
      stderr: '',
    };
  }

  if (fs.existsSync(testsRoot)) {
    walk(testsRoot);
  }

  const runtimeIssues = hasShardConfig ? collectCurrentUnitShardBalanceIssues(projectRoot) : [];

  if (violations.length > 0 || runtimeIssues.length > 0) {
    const lines = [
      '[test-governance] Found test governance violations:',
      ...violations.map(v => `- ${v.relative}:${v.line} [${v.rule}] ${v.source}`),
      ...runtimeIssues.map(issue => `- ${issue}`),
    ];
    return { status: 1, stdout: '', stderr: `${lines.join('\n')}\n` };
  }

  return {
    status: 0,
    stdout: '[test-governance] OK (skip/only markers and unit shard balance)\n',
    stderr: '',
  };
};

if (isDirectCliEntry(import.meta.url)) {
  const { status, stdout, stderr } = runTestGovernanceCheck();
  if (stdout) process.stdout.write(stdout);
  if (stderr) process.stderr.write(stderr);
  process.exit(status);
}
