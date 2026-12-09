#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';

const workspaceRoot = process.cwd();

const fail = message => {
  console.error(`[operational-runbooks] ${message}`);
  process.exit(1);
};

const read = relativePath => {
  const absolutePath = path.join(workspaceRoot, relativePath);
  if (!fs.existsSync(absolutePath)) {
    fail(`Required file missing: ${relativePath}.`);
  }
  return fs.readFileSync(absolutePath, 'utf8');
};

const readJson = relativePath => {
  const raw = read(relativePath);
  try {
    return JSON.parse(raw);
  } catch (error) {
    fail(`Cannot parse JSON at ${relativePath}: ${error.message}`);
  }
};

const getLocalLinks = filePath => {
  const content = fs.readFileSync(filePath, 'utf8');
  const stripped = content
    .replace(/^([ \t]{0,3})(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1\2[ \t]*$/gm, '')
    .replace(/`[^`\n]+`/g, 'code');
  const hrefs = [];
  for (const match of stripped.matchAll(
    /(?<!!)\[[^\]\n]+\]\(\s*(?:<([^>\n]+)>|([^\s)\n]+))(?:\s+[^)\n]*)?\)/g
  )) {
    hrefs.push(match[1] || match[2]);
  }
  for (const match of stripped.matchAll(/^[ \t]{0,3}\[[^\]\n]+\]:\s*(?:<([^>\n]+)>|(\S+))/gm)) {
    hrefs.push(match[1] || match[2]);
  }
  return hrefs
    .filter(Boolean)
    .filter(target => !/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(target))
    .map(target => decodeURIComponent(target.split(/[?#]/)[0]))
    .filter(Boolean)
    .map(target => path.resolve(path.dirname(filePath), target));
};

const docsDirectory = path.join(workspaceRoot, 'docs');
const documentationMap = path.join(docsDirectory, 'DOCUMENTATION_MAP.md');
if (!fs.existsSync(documentationMap)) {
  fail('Required documentation map missing: docs/DOCUMENTATION_MAP.md');
}

const indexedFiles = getLocalLinks(documentationMap);
const indexedPaths = new Set(indexedFiles);
const docDriftIssues = [];

for (const fileName of fs.readdirSync(docsDirectory)) {
  if (!/^(?:ADR_|RUNBOOK_).+\.md$/.test(fileName)) continue;
  const absolutePath = path.join(docsDirectory, fileName);
  if (!indexedPaths.has(absolutePath)) docDriftIssues.push(`Not indexed: docs/${fileName}`);
}

const adrDirectory = path.join(docsDirectory, 'adr');
if (fs.existsSync(adrDirectory)) {
  for (const fileName of fs.readdirSync(adrDirectory)) {
    if (!/^ADR_.+\.md$/.test(fileName)) continue;
    const absolutePath = path.join(adrDirectory, fileName);
    if (!indexedPaths.has(absolutePath)) docDriftIssues.push(`Not indexed: docs/adr/${fileName}`);
  }
}

const activeDocuments = new Set([
  documentationMap,
  ...indexedFiles.filter(filePath => filePath.endsWith('.md') && fs.existsSync(filePath)),
]);
for (const filePath of activeDocuments) {
  for (const target of getLocalLinks(filePath)) {
    if (!fs.existsSync(target)) {
      docDriftIssues.push(
        `${path.relative(workspaceRoot, filePath)} links to missing ${path.relative(workspaceRoot, target)}`
      );
    }
  }
}
if (docDriftIssues.length > 0) {
  fail(`Documentation index/link drift:\n- ${docDriftIssues.join('\n- ')}`);
}

const collectDocsMarkdownFiles = (dirPath, relativePrefix = 'docs') => {
  const files = [];
  if (!fs.existsSync(dirPath)) return files;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const nextRelative = `${relativePrefix}/${entry.name}`;
    const nextAbsolute = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectDocsMarkdownFiles(nextAbsolute, nextRelative));
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      files.push(nextRelative);
    }
  }
  return files.sort();
};

const rootScripts = readJson('package.json').scripts || {};
const functionsPkgPath = path.join(workspaceRoot, 'functions', 'package.json');
const functionsScripts = fs.existsSync(functionsPkgPath)
  ? readJson('functions/package.json').scripts || {}
  : {};

const brokenCommands = [];
const NPM_RUN_PATTERN = /(?:cd\s+functions\s*&&\s*)?npm\s+run(?:\s+-s)?\s+([a-zA-Z0-9:_-]+)/g;

for (const relativeFile of collectDocsMarkdownFiles(docsDirectory)) {
  const content = read(relativeFile);
  for (const match of content.matchAll(NPM_RUN_PATTERN)) {
    const fullMatch = match[0];
    const scriptName = match[1];
    const isFunctionsScoped = /^cd\s+functions\b/.test(fullMatch);
    const targetScripts = isFunctionsScoped ? functionsScripts : rootScripts;
    const targetPkg = isFunctionsScoped ? 'functions/package.json' : 'package.json';
    if (!Object.prototype.hasOwnProperty.call(targetScripts, scriptName)) {
      brokenCommands.push(`${relativeFile}: "npm run ${scriptName}" is missing from ${targetPkg}`);
    }
  }
}

if (brokenCommands.length > 0) {
  fail(
    `Unexecutable npm commands found in docs:\n  - ${[...new Set(brokenCommands)].join('\n  - ')}`
  );
}

console.log('[operational-runbooks] OK');
