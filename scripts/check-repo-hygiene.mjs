#!/usr/bin/env node

import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isDomainTypeFacade } from './lib/domainTypeHome.mjs';
import {
  findOwnerProtectedFileChanges,
  OWNER_PROTECTED_FILES_CONFIG,
  readTrackedBlobs,
} from './lib/ownerProtectedFiles.mjs';

const root = process.cwd();
const HOOK_CONTROLLERS_DIR = path.join(root, 'src', 'hooks', 'controllers');
const FEATURE_CENSUS_CONTROLLERS_DIR = path.join(root, 'src', 'features', 'census', 'controllers');
const FEATURE_PUBLIC_BOUNDARIES = [
  {
    featurePath: 'src/features/census/',
    importPrefix: '@/features/census/',
    ruleId: 'census-public-api-boundary',
    description:
      'Code outside src/features/census must import census only from "@/features/census"; internal subpaths are reserved for the feature itself.',
    allowBypass: file => file.startsWith('src/features/census/') || file.startsWith('src/tests/'),
    // Sanctioned heavy-component barrel, kept separate from @/features/census
    // so the authenticated-shell chunk does not pull CensusView through the
    // light public surface. Listed callers must load it via dynamic import.
    allowedSubpathImports: [
      {
        importPath: '@/features/census/census-view',
        callers: new Set([
          'src/app-shell/routing/LazyViews.ts',
          'src/app-shell/routing/CensusRouteView.tsx',
        ]),
      },
      {
        importPath: '@/features/census/public-components',
        callers: new Set(['src/app-shell/routing/LazyViews.ts']),
      },
      // The census email hook is loaded lazily behind CensusEmailRuntimeBridge so it stays out of
      // app-authenticated-shell and out of the light census barrel used during bootstrap.
      {
        importPath: '@/features/census/email/hooks/useCensusEmail',
        callers: new Set(['src/app-shell/runtime/CensusEmailRuntimeBridge.tsx']),
      },
    ],
  },
  {
    featurePath: 'src/features/handoff/',
    importPrefix: '@/features/handoff/',
    ruleId: 'handoff-public-api-boundary',
    description:
      'Code outside src/features/handoff must import handoff only from "@/features/handoff"; internal subpaths are reserved for the feature itself.',
    allowBypass: file => file.startsWith('src/features/handoff/') || file.startsWith('src/tests/'),
    // Narrow route-level entrypoint: exposes only the spreadsheet action and
    // keeps the full medical-handoff view out of the census route chunk.
    allowedSubpathImports: [
      {
        importPath: '@/features/handoff/medical-handoff-spreadsheet',
        callers: new Set(['src/app-shell/routing/CensusRouteView.tsx']),
      },
    ],
  },
  {
    featurePath: 'src/features/clinical-documents/',
    importPrefix: '@/features/clinical-documents/',
    ruleId: 'clinical-documents-public-api-boundary',
    description:
      'Code outside src/features/clinical-documents must import clinical documents only from "@/features/clinical-documents"; internal subpaths are reserved for the feature itself.',
    allowBypass: file =>
      file.startsWith('src/features/clinical-documents/') || file.startsWith('src/tests/'),
  },
];

const trackedFiles = execSync('git ls-files -z', { encoding: 'utf8' }).split('\0').filter(Boolean);
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx']);
const EDITABLE_MARKDOWN_EXTENSIONS = new Set(['.md', '.mdx']);
const LOCAL_DOC_LINK_PATTERNS = [/\/Users\//, /file:\/\//];

const ALLOWED_ROOT_MARKDOWN_FILES = new Set([
  'AGENTS.md',
  'ARCHITECTURE.md',
  'CHANGELOG.md',
  'CLAUDE.md',
  'CONTRIBUTING.md',
  'PROJECT_STATUS.md',
  'README.md',
]);

const forbiddenPatterns = [
  {
    id: 'root-stray-markdown',
    description:
      'One-off root markdown files (e.g. QA dumps) must not be tracked at repo root; move canonical docs under docs/ or delete scratch notes.',
    match: file =>
      !file.includes('/') && file.endsWith('.md') && !ALLOWED_ROOT_MARKDOWN_FILES.has(file),
  },
  {
    id: 'macos-metadata',
    description: 'macOS metadata files must not be tracked.',
    match: file => path.basename(file) === '.DS_Store',
  },
  {
    id: 'office-temp',
    description: 'Office temporary files must not be tracked.',
    match: file => /(^|\/)~\$[^/]+$/.test(file),
  },
  {
    id: 'accidental-copy-suffix',
    description: 'Accidental duplicate files with " 2" suffix must not be tracked.',
    match: file => /(^|\/)[^/]+ 2\.(ts|tsx|js|jsx|md)$/.test(file),
  },
  {
    id: 'empty-file',
    description: 'Unexpected empty files must not be tracked.',
    match: file => {
      const absolutePath = path.join(root, file);
      if (!fs.existsSync(absolutePath)) return false;
      const stat = fs.statSync(absolutePath);
      return stat.isFile() && stat.size === 0;
    },
  },
];
const DEPRECATED_IMPORTS = [
  {
    importPath: '@/shared/controllerResult',
    ruleId: 'deprecated-shared-controller-result',
    description:
      'Generic controller result contracts must import from "@/shared/contracts/controllerResult"; shared/controllerResult is a compatibility shim.',
    allowBypass: file => file === 'src/shared/controllerResult.ts' || file.startsWith('src/tests/'),
  },
];
const failures = [];

const getSourceBasenameSet = dirPath => {
  if (!fs.existsSync(dirPath)) {
    return new Set();
  }

  return new Set(
    fs
      .readdirSync(dirPath, { withFileTypes: true })
      .filter(
        entry => entry.isFile() && ['.ts', '.tsx', '.js', '.jsx'].includes(path.extname(entry.name))
      )
      .map(entry => entry.name)
  );
};

const isSourceFile = file => SOURCE_EXTENSIONS.has(path.extname(file));

const isEditableMarkdownFile = file => {
  if (!EDITABLE_MARKDOWN_EXTENSIONS.has(path.extname(file))) return false;
  if (file.startsWith('docs/api/')) return false;
  if (file.startsWith('reports/')) return false;
  return true;
};

for (const file of trackedFiles) {
  const absolutePath = path.join(root, file);
  if (!fs.existsSync(absolutePath)) continue;

  for (const rule of forbiddenPatterns) {
    if (rule.match(file)) {
      failures.push({ file, rule });
    }
  }

  if (isEditableMarkdownFile(file)) {
    const markdown = fs.readFileSync(absolutePath, 'utf8');
    const hasLocalDocPath = LOCAL_DOC_LINK_PATTERNS.some(pattern => pattern.test(markdown));
    if (hasLocalDocPath) {
      failures.push({
        file,
        rule: {
          id: 'local-doc-link',
          description:
            'Editable documentation must use repo-relative links and must not contain local filesystem paths or local file URLs.',
        },
      });
    }
  }

  if (!isSourceFile(file)) {
    continue;
  }

  const source = fs.readFileSync(absolutePath, 'utf8');

  if (isDomainTypeFacade(file, source)) {
    failures.push({
      file,
      rule: {
        id: 'domain-types-one-home',
        description:
          'Import domain types directly from their home in @/types/domain/*; remove pure aliases and reexports, and give narrower shapes their own names.',
      },
    });
  }

  for (const boundary of FEATURE_PUBLIC_BOUNDARIES) {
    if (boundary.allowBypass(file) || !source.includes(boundary.importPrefix)) {
      continue;
    }

    // Strip occurrences of explicitly-sanctioned subpath imports for this
    // file before deciding whether a forbidden subpath remains.
    let residualSource = source;
    for (const allowance of boundary.allowedSubpathImports ?? []) {
      if (allowance.callers.has(file)) {
        residualSource = residualSource.split(allowance.importPath).join('');
      }
    }
    if (!residualSource.includes(boundary.importPrefix)) {
      continue;
    }

    failures.push({
      file,
      rule: {
        id: boundary.ruleId,
        description: boundary.description,
      },
    });
  }

  for (const deprecatedImport of DEPRECATED_IMPORTS) {
    if (deprecatedImport.allowBypass(file) || !source.includes(deprecatedImport.importPath)) {
      continue;
    }

    failures.push({
      file,
      rule: {
        id: deprecatedImport.ruleId,
        description: deprecatedImport.description,
      },
    });
  }
}

const featureControllerBasenames = getSourceBasenameSet(FEATURE_CENSUS_CONTROLLERS_DIR);

// One module, one owner: a census controller lives in the feature, never also in
// hooks/controllers (not even as a reexport shim).
for (const basename of getSourceBasenameSet(HOOK_CONTROLLERS_DIR)) {
  if (!featureControllerBasenames.has(basename)) continue;
  failures.push({
    file: path.relative(root, path.join(HOOK_CONTROLLERS_DIR, basename)),
    rule: {
      id: 'census-controller-single-owner',
      description:
        'A census controller has one owner: import it from @/application/census/public or move it, instead of reexporting it from hooks/controllers.',
    },
  });
}

// Every agent session loads AGENTS.md whole (CLAUDE.md includes it), so its size is a cost each session pays.
const AGENTS_FILE = 'AGENTS.md';
const AGENTS_MAX_BYTES = 3_500;
const agentsBytes = fs.statSync(path.join(root, AGENTS_FILE)).size;
if (agentsBytes > AGENTS_MAX_BYTES) {
  failures.push({
    file: AGENTS_FILE,
    rule: {
      id: 'agents-size-ceiling',
      description: `AGENTS.md pesa ${agentsBytes} bytes y su techo es ${AGENTS_MAX_BYTES}: convierte reglas mecánicas en tipos, lints o pruebas y deja aquí solo juicios irreducibles.`,
    },
  });
}

const ownerProtectedConfig = JSON.parse(
  fs.readFileSync(path.join(root, OWNER_PROTECTED_FILES_CONFIG), 'utf8')
);
for (const description of findOwnerProtectedFileChanges(
  ownerProtectedConfig,
  readTrackedBlobs(root)
)) {
  failures.push({
    file: OWNER_PROTECTED_FILES_CONFIG,
    rule: { id: 'owner-protected-files', description },
  });
}

if (failures.length > 0) {
  console.error('\nRepository hygiene checks failed:\n');
  for (const failure of failures) {
    console.error(`- [${failure.rule.id}] ${failure.rule.description} (${failure.file})`);
  }
  process.exit(1);
}

console.log('Repository hygiene checks passed.');
