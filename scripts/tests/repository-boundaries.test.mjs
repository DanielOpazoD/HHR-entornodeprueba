import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { parse } from 'yaml';
import {
  checkServerlessRuntimeGovernance,
  findHorasExtrasIsolationViolations,
} from '../check-repo-hygiene.mjs';
import { findOwnerProtectedFileChanges } from '../lib/ownerProtectedFiles.mjs';

const require = createRequire(import.meta.url);
const readSource = relativePath => fs.readFileSync(relativePath, 'utf8');

const walk = folder =>
  fs.readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
    const child = path.posix.join(folder, entry.name);
    if (entry.isDirectory()) {
      return child === 'src/tests' ? [] : walk(child);
    }
    return [child];
  });

describe('radiology feature home', () => {
  const HOMES = ['src/features/radiology/', 'src/domain/radiology/'];
  const IMAGING_FILE = /(^|\/)radiology\/|\/(dicom|mmrad|radiology)[^/]*$/i;

  it('keeps every imaging module in features/radiology or domain/radiology', () => {
    const strays = walk('src').filter(
      file =>
        !file.startsWith('src/tests/') &&
        IMAGING_FILE.test(file) &&
        !HOMES.some(home => file.startsWith(home))
    );

    assert.deepEqual(
      strays,
      [],
      'Mueve estos módulos de imágenes a src/features/radiology (o, si son puros y Netlify los compila, a src/domain/radiology)'
    );
  });
});

describe('phase 1a split switch in the hhr-pruebas Functions deploy', () => {
  const {
    CLINICAL_DERIVED_SPLIT_FROM_ENV,
    readClinicalDerivedSplitFrom,
  } = require('../../functions/lib/daily-record/clinicalDerivedStore.js');
  const ENV_FILE = 'functions/.env.hhr-pruebas';
  const previous = process.env[CLINICAL_DERIVED_SPLIT_FROM_ENV];

  afterEach(() => {
    if (previous === undefined) delete process.env[CLINICAL_DERIVED_SPLIT_FROM_ENV];
    else process.env[CLINICAL_DERIVED_SPLIT_FROM_ENV] = previous;
  });

  it('writes exactly one start date, and the server reads it as on', () => {
    const workflow = parse(readSource('.github/workflows/deploy-functions.yml'));
    const runs = Object.values(workflow.jobs)
      .flatMap(job => job.steps ?? [])
      .map(step => step.run ?? '')
      .filter(run => run.includes(ENV_FILE));
    const values = runs.flatMap(run =>
      [...run.matchAll(new RegExp(`'${CLINICAL_DERIVED_SPLIT_FROM_ENV}=([^']*)'`, 'g'))].map(
        match => match[1]
      )
    );
    assert.equal(values.length, 1);

    process.env[CLINICAL_DERIVED_SPLIT_FROM_ENV] = values[0];
    assert.equal(readClinicalDerivedSplitFrom(), values[0]);
  });
});

describe('owner-protected files (AGENTS.md)', () => {
  const config = {
    neverDelete: ['Formularios/consentimiento.pdf', 'Hospital Salvador/Correos.txt'],
  };
  const tree = (changes = {}) => {
    const blobs = new Map([
      ['Formularios/consentimiento.pdf', 'f1'],
      ['Hospital Salvador/Correos.txt', 'h1'],
      ['src/assets/icon.png', 'ccc'],
    ]);
    for (const [file, blob] of Object.entries(changes)) {
      if (blob === null) blobs.delete(file);
      else blobs.set(file, blob);
    }
    return blobs;
  };

  it('accepts the recorded tree', () => {
    assert.deepEqual(findOwnerProtectedFileChanges(config, tree()), []);
  });

  it('asks to inventory a new form, so deleting it later is also caught', () => {
    const added = tree({ 'Formularios/nuevo.pdf': 'n1' });
    assert.deepEqual(findOwnerProtectedFileChanges(config, added), [
      'Formularios/nuevo.pdf es nuevo y AGENTS.md prohíbe borrar Formularios/ y Hospital Salvador/: agrega "Formularios/nuevo.pdf" a neverDelete en scripts/config/owner-protected-files.json.',
    ]);
    const inventoried = {
      ...config,
      neverDelete: [...config.neverDelete, 'Formularios/nuevo.pdf'],
    };
    assert.deepEqual(findOwnerProtectedFileChanges(inventoried, added), []);
    assert.deepEqual(findOwnerProtectedFileChanges(inventoried, tree()), [
      'Formularios/nuevo.pdf ya no está en el repositorio. AGENTS.md prohíbe borrar Formularios/ y Hospital Salvador/: restáuralo con git checkout origin/main -- "Formularios/nuevo.pdf".',
    ]);
  });

  it('rejects deleting a form and says how to restore it', () => {
    assert.deepEqual(
      findOwnerProtectedFileChanges(config, tree({ 'Hospital Salvador/Correos.txt': null })),
      [
        'Hospital Salvador/Correos.txt ya no está en el repositorio. AGENTS.md prohíbe borrar Formularios/ y Hospital Salvador/: restáuralo con git checkout origin/main -- "Hospital Salvador/Correos.txt".',
      ]
    );
  });
});

describe('serverless runtime Node parity', () => {
  const roots = [];
  const runGuard = (files = {}) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hhr-serverless-gov-'));
    roots.push(root);
    const tree = {
      '.nvmrc': '22\n',
      'package.json': JSON.stringify({ engines: { node: '22.x' } }),
      'functions/package.json': JSON.stringify({ engines: { node: '22' } }),
      'netlify.toml': '[build.environment]\nNODE_VERSION = "22"\n',
      ...files,
    };
    for (const [file, content] of Object.entries(tree)) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), content);
    }
    const result = checkServerlessRuntimeGovernance(root);
    return { status: result.status, output: `${result.stdout}${result.stderr}` };
  };

  afterEach(() => {
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  });

  it('passes when Node runtimes are aligned', () => {
    assert.equal(runGuard().status, 0);
    assert.equal(checkServerlessRuntimeGovernance(process.cwd()).status, 0);
  });

  it('rejects Node major drift between .nvmrc, package.json and netlify.toml', () => {
    const result = runGuard({
      'netlify.toml': '[build.environment]\nNODE_VERSION = "20"\n',
    });
    assert.equal(result.status, 1);
    assert.ok(result.output.includes('Root runtime drift'));
  });

  it('rejects missing functions engines.node', () => {
    const result = runGuard({ 'functions/package.json': JSON.stringify({}) });
    assert.equal(result.status, 1);
    assert.ok(result.output.includes('functions/package.json must declare engines.node'));
  });
});

describe('horas-extras isolation governance', () => {
  it('flags clinical Firebase or @/ leaks across server, netlify, worker and .mjs files while excluding tests', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hhr-horas-extras-isolation-'));
    try {
      const write = (relativePath, content) => {
        const target = path.join(root, relativePath);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, content, 'utf8');
      };
      write('apps/horas-extras/server/firestore.mjs', "const project = 'hhr-pruebas';\n");
      write(
        'apps/horas-extras/worker/index.js',
        "import { foo } from '@/services/foo';\nexport { foo };\n"
      );
      write('apps/horas-extras/netlify/functions/overtime.mjs', 'export default () => "ok";\n');
      write('apps/horas-extras/tests/server.test.mjs', "const allowedInTests = 'hhr-pruebas';\n");

      const violations = findHorasExtrasIsolationViolations(root, [
        'apps/horas-extras/server/firestore.mjs',
        'apps/horas-extras/worker/index.js',
        'apps/horas-extras/netlify/functions/overtime.mjs',
        'apps/horas-extras/tests/server.test.mjs',
      ]);
      assert.deepEqual(
        violations.map(entry => entry.file),
        ['apps/horas-extras/server/firestore.mjs', 'apps/horas-extras/worker/index.js']
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('CI supply-chain and coverage governance', () => {
  it('pins every external GitHub Action in workflows and composite actions to a 40-char commit SHA', () => {
    const workflowFiles = fs
      .readdirSync('.github/workflows')
      .filter(name => name.endsWith('.yml') || name.endsWith('.yaml'))
      .map(name => path.posix.join('.github/workflows', name));
    const actionFiles = fs
      .readdirSync('.github/actions', { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => path.posix.join('.github/actions', entry.name, 'action.yml'))
      .filter(file => fs.existsSync(file));

    const unpinned = [];
    for (const file of [...workflowFiles, ...actionFiles]) {
      const lines = readSource(file).split('\n');
      for (let index = 0; index < lines.length; index += 1) {
        const match = /^\s*-?\s*uses:\s*([^\s#]+)/.exec(lines[index]);
        if (!match) continue;
        const target = match[1];
        if (target.startsWith('./')) continue;
        if (!/@[0-9a-f]{40}$/.test(target)) {
          unpinned.push(`${file}:${index + 1} -> ${target}`);
        }
      }
    }

    assert.deepEqual(unpinned, []);
  });

  it('runs the unit coverage threshold gate in nightly-test-runtime.yml', () => {
    const workflow = parse(readSource('.github/workflows/nightly-test-runtime.yml'));
    const coverageJob = workflow.jobs['nightly-unit-coverage'];
    assert.ok(coverageJob, 'nightly-unit-coverage job must exist');
    assert.ok(
      (coverageJob.steps ?? []).some(step =>
        String(step.run ?? '').includes('npm run test:coverage')
      )
    );
  });
});
