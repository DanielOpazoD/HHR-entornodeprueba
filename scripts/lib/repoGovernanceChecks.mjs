import fs from 'node:fs';
import path from 'node:path';

const REQUIRED_RUNBOOKS = [
  'docs/RUNBOOK_NETLIFY_SERVERLESS_DEPLOY.md',
  'docs/RUNBOOK_AI_PROVIDER_OPERATIONS.md',
];

const parseNodeMajor = value => {
  if (typeof value !== 'string') return null;
  const match = value.match(/(\d{1,2})/);
  return match ? Number(match[1]) : null;
};

export const checkServerlessRuntimeGovernance = (root = process.cwd()) => {
  const readJson = rel => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
  const nvmrc = fs.readFileSync(path.join(root, '.nvmrc'), 'utf8').trim();
  const rootEngine = readJson('package.json')?.engines?.node || null;
  const functionsEngine = readJson('functions/package.json')?.engines?.node || null;
  const netlifyToml = fs.readFileSync(path.join(root, 'netlify.toml'), 'utf8');
  const netlifyNode = netlifyToml.match(/NODE_VERSION\s*=\s*"([^"]+)"/)?.[1]?.trim() || null;

  const issues = [];
  const nvmrcMajor = parseNodeMajor(nvmrc);
  if (
    nvmrcMajor === null ||
    nvmrcMajor !== parseNodeMajor(rootEngine) ||
    nvmrcMajor !== parseNodeMajor(netlifyNode)
  ) {
    issues.push(
      `Root runtime drift: .nvmrc=${nvmrc}, package.json=${rootEngine}, netlify=${netlifyNode}`
    );
  }
  if (!functionsEngine) {
    issues.push('functions/package.json must declare engines.node');
  }

  for (const doc of REQUIRED_RUNBOOKS) {
    if (!fs.existsSync(path.join(root, doc))) {
      issues.push(`Missing serverless runbook: ${doc}`);
    }
  }

  if (issues.length > 0) {
    return {
      status: 1,
      stdout: '',
      stderr: `[serverless-runtime-governance] Governance gaps found:\n${issues.map(i => `- ${i}`).join('\n')}\n`,
    };
  }
  return {
    status: 0,
    stdout: `[serverless-runtime-governance] OK (root=${nvmrc}, firebase-functions=${functionsEngine})\n`,
    stderr: '',
  };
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

export const checkOperationalRunbooks = (workspaceRoot = process.cwd()) => {
  const fail = message => ({
    status: 1,
    stdout: '',
    stderr: `[operational-runbooks] ${message}\n`,
  });

  const read = relativePath => {
    const absolutePath = path.join(workspaceRoot, relativePath);
    if (!fs.existsSync(absolutePath)) return null;
    return fs.readFileSync(absolutePath, 'utf8');
  };

  const docsDirectory = path.join(workspaceRoot, 'docs');
  const documentationMap = path.join(docsDirectory, 'DOCUMENTATION_MAP.md');
  if (!fs.existsSync(documentationMap)) {
    return fail('Required documentation map missing: docs/DOCUMENTATION_MAP.md');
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
    return fail(`Documentation index/link drift:\n- ${docDriftIssues.join('\n- ')}`);
  }

  const rootPkgRaw = read('package.json');
  if (!rootPkgRaw) return fail('Required file missing: package.json.');
  const rootScripts = JSON.parse(rootPkgRaw).scripts || {};
  const functionsPkgRaw = read('functions/package.json');
  const functionsScripts = functionsPkgRaw ? JSON.parse(functionsPkgRaw).scripts || {} : {};

  const brokenCommands = [];
  const NPM_RUN_PATTERN = /(?:cd\s+functions\s*&&\s*)?npm\s+run(?:\s+-s)?\s+([a-zA-Z0-9:_-]+)/g;

  for (const relativeFile of collectDocsMarkdownFiles(docsDirectory)) {
    const content = read(relativeFile) ?? '';
    for (const match of content.matchAll(NPM_RUN_PATTERN)) {
      const fullMatch = match[0];
      const scriptName = match[1];
      const isFunctionsScoped = /^cd\s+functions\b/.test(fullMatch);
      const targetScripts = isFunctionsScoped ? functionsScripts : rootScripts;
      const targetPkg = isFunctionsScoped ? 'functions/package.json' : 'package.json';
      if (!Object.prototype.hasOwnProperty.call(targetScripts, scriptName)) {
        brokenCommands.push(
          `${relativeFile}: "npm run ${scriptName}" is missing from ${targetPkg}`
        );
      }
    }
  }

  if (brokenCommands.length > 0) {
    return fail(
      `Unexecutable npm commands found in docs:\n  - ${[...new Set(brokenCommands)].join('\n  - ')}`
    );
  }

  return { status: 0, stdout: '[operational-runbooks] OK\n', stderr: '' };
};
