#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { isDirectCliEntry } from './lib/cliEntry.mjs';

const REQUIRED_RUNBOOKS = [
  'docs/RUNBOOK_NETLIFY_SERVERLESS_DEPLOY.md',
  'docs/RUNBOOK_AI_PROVIDER_OPERATIONS.md',
];

// Endpoints the owner retired on purpose: reopening one is his decision, not a refactor's.
const RETIRED_ENDPOINTS = [
  {
    endpoint: 'clinical-ai-summary',
    reason:
      'resumen clínico con IA que ninguna pantalla usaba; decisión del responsable del 2026-10-22, PR #959',
  },
  {
    endpoint: 'whatsapp-proxy',
    reason:
      'integración de WhatsApp retirada por completo de la aplicación; decisión del responsable del 2026-11-22',
  },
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

  const netlifyDir = path.join(root, 'netlify/functions');
  if (fs.existsSync(netlifyDir)) {
    const files = fs
      .readdirSync(netlifyDir, { withFileTypes: true })
      .filter(entry => entry.isFile() && /\.(?:ts|mts|js)$/.test(entry.name))
      .map(entry => entry.name);
    for (const { endpoint, reason } of RETIRED_ENDPOINTS) {
      for (const file of files) {
        if (path.parse(file).name === endpoint) {
          issues.push(
            `netlify/functions/${file}: el endpoint ${endpoint} se retiró a propósito (${reason}). No lo reabras sin que el responsable lo pida.`
          );
        }
      }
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

if (isDirectCliEntry(import.meta.url)) {
  const result = checkServerlessRuntimeGovernance(process.cwd());
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  process.exit(result.status);
}
