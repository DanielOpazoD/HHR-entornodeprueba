#!/usr/bin/env node

import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isDirectCliEntry } from './lib/cliEntry.mjs';
import { isDomainTypeFacade } from './lib/domainTypeHome.mjs';
import {
  findOwnerProtectedFileChanges,
  OWNER_PROTECTED_FILES_CONFIG,
  readTrackedBlobs,
} from './lib/ownerProtectedFiles.mjs';
import {
  checkOperationalRunbooks,
  checkServerlessRuntimeGovernance,
} from './lib/repoGovernanceChecks.mjs';

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx']);
const HORAS_EXTRAS_CODE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);
const EDITABLE_MARKDOWN_EXTENSIONS = new Set(['.md', '.mdx']);
const LOCAL_DOC_LINK_PATTERNS = [/\/Users\//, /file:\/\//];
const HORAS_EXTRAS_LEAK = /from\s+['"]@\/|['"]hhr-pruebas['"]|\bsrc\/(?:features|services)\//;

export const findHorasExtrasIsolationViolations = (root, trackedFiles) => {
  const violations = [];
  for (const file of trackedFiles) {
    if (!file.startsWith('apps/horas-extras/') || file.startsWith('apps/horas-extras/tests/')) {
      continue;
    }
    if (!HORAS_EXTRAS_CODE_EXTENSIONS.has(path.extname(file))) continue;
    const fullPath = path.join(root, file);
    if (!fs.existsSync(fullPath)) continue;
    const content = fs.readFileSync(fullPath, 'utf8');
    if (HORAS_EXTRAS_LEAK.test(content)) {
      violations.push({
        file,
        rule: {
          id: 'horas-extras-isolation',
          description:
            'apps/horas-extras debe mantenerse aislada del runtime clínico, Firebase clínico (hhr-pruebas) y alias @/ de HHR.',
        },
      });
    }
  }
  return violations;
};

const runRepoHygieneCli = () => {
  const root = process.cwd();
  const HOOK_CONTROLLERS_DIR = path.join(root, 'src', 'hooks', 'controllers');
  const FEATURE_CENSUS_CONTROLLERS_DIR = path.join(
    root,
    'src',
    'features',
    'census',
    'controllers'
  );

  const trackedFiles = execSync('git ls-files -z', { encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);

  const ALLOWED_ROOT_MARKDOWN_FILES = new Set([
    'AGENTS.md',
    'CHANGELOG.md',
    'CLAUDE.md',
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
  const failures = [];

  const getSourceBasenameSet = dirPath => {
    if (!fs.existsSync(dirPath)) {
      return new Set();
    }

    return new Set(
      fs
        .readdirSync(dirPath, { withFileTypes: true })
        .filter(
          entry =>
            entry.isFile() && ['.ts', '.tsx', '.js', '.jsx'].includes(path.extname(entry.name))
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

    if (!isSourceFile(file) || !file.startsWith('src/') || file.startsWith('src/types/')) {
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
          'A census controller has one owner: keep it under features/census instead of reexporting it from hooks/controllers.',
      },
    });
  }

  // Every agent session loads AGENTS.md whole (CLAUDE.md includes it), so its size is a cost each session pays.
  // Ablation v2 proved minimal root instructions (<= 1 KB) beat bloated prose by +4.5 median points.
  const AGENT_DOC_CEILINGS = [
    ['AGENTS.md', 1_000],
    ['apps/horas-extras/AGENTS.md', 1_200],
  ];
  for (const [agentFile, maxBytes] of AGENT_DOC_CEILINGS) {
    const fullPath = path.join(root, agentFile);
    if (!fs.existsSync(fullPath)) continue;
    const size = fs.statSync(fullPath).size;
    if (size > maxBytes) {
      failures.push({
        file: agentFile,
        rule: {
          id: 'agents-size-ceiling',
          description: `${agentFile} pesa ${size} bytes y su techo es ${maxBytes}: convierte reglas mecánicas en tipos, lints o pruebas y deja aquí solo juicios irreducibles.`,
        },
      });
    }
  }

  // Keep standalone sub-apps isolated from HHR clinical runtime and Firebase project.
  failures.push(...findHorasExtrasIsolationViolations(root, trackedFiles));

  // Prevent stale docs/*.md pointers in production code/config/scripts (deleted docs mislead agents and humans).
  const DEAD_DOC_REF_PATTERN = /\bdocs\/[A-Za-z0-9_./-]+\.md\b/g;
  const isDeadDocRefCheckedFile = file =>
    !file.endsWith('.md') &&
    !file.startsWith('src/tests/') &&
    !file.startsWith('scripts/tests/') &&
    !/\.(?:test|spec)\./.test(file) &&
    (file.startsWith('src/') ||
      file.startsWith('functions/lib/') ||
      file.startsWith('scripts/') ||
      file === 'firestore.rules' ||
      file === 'storage.rules' ||
      file.startsWith('.github/workflows/') ||
      file === '.env.example');
  for (const file of trackedFiles) {
    if (!isDeadDocRefCheckedFile(file)) continue;
    const fullPath = path.join(root, file);
    if (!fs.existsSync(fullPath)) continue;
    const content = fs.readFileSync(fullPath, 'utf8');
    for (const docPath of new Set(content.match(DEAD_DOC_REF_PATTERN) || [])) {
      if (!fs.existsSync(path.join(root, docPath))) {
        failures.push({
          file,
          rule: {
            id: 'dead-doc-reference',
            description: `Referencia a documento inexistente "${docPath}": enlaza a código/runbook vigente o explica la invariante en una línea.`,
          },
        });
      }
    }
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

  for (const check of [checkServerlessRuntimeGovernance, checkOperationalRunbooks]) {
    const result = check(root);
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.status !== 0) process.exit(result.status);
  }
};

if (isDirectCliEntry(import.meta.url)) {
  runRepoHygieneCli();
}
