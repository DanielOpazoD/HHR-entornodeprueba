#!/usr/bin/env node

import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isDirectCliEntry } from './lib/cliEntry.mjs';
import {
  findOwnerProtectedFileChanges,
  OWNER_PROTECTED_FILES_CONFIG,
  readTrackedBlobs,
} from './lib/ownerProtectedFiles.mjs';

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

const HORAS_EXTRAS_CODE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);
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
  const trackedFiles = execSync('git ls-files -z', { encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);

  const forbiddenPatterns = [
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

  for (const file of trackedFiles) {
    const absolutePath = path.join(root, file);
    if (!fs.existsSync(absolutePath)) continue;
    for (const rule of forbiddenPatterns) {
      if (rule.match(file)) {
        failures.push({ file, rule });
      }
    }
  }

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

  const runtimeResult = checkServerlessRuntimeGovernance(root);
  if (runtimeResult.stdout) process.stdout.write(runtimeResult.stdout);
  if (runtimeResult.stderr) process.stderr.write(runtimeResult.stderr);
  if (runtimeResult.status !== 0) process.exit(runtimeResult.status);
};

if (isDirectCliEntry(import.meta.url)) {
  runRepoHygieneCli();
}
