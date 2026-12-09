import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { parse } from 'yaml';
import { compareRulesTarget, firstDifferentLine, rulesTargets } from '../check-deployed-rules.mjs';
import { findHorasExtrasIsolationViolations } from '../check-repo-hygiene.mjs';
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

describe('hotspot public API governance', () => {
  const importStatements = source =>
    source
      .split('\n')
      .filter(line => line.trim().startsWith('import '))
      .map(line => line.trim());

  it('keeps dailyRecordCoreContracts as a type-only application boundary', () => {
    const source = readSource('src/application/shared/dailyRecordCoreContracts.ts');

    assert.equal(
      importStatements(source).every(line => line.startsWith('import type ')),
      true
    );
    assert.doesNotMatch(source, /export\s+(const|function|class|interface)\s+/);
    assert.ok(!source.includes('@/services/'));
    assert.ok(!source.includes('@/hooks/'));
    assert.ok(!source.includes('@/features/'));
  });

  it('keeps patientRowContracts as a stable type barrel plus device callback contract', () => {
    const source = readSource('src/features/census/components/patient-row/patientRowContracts.ts');

    assert.equal(
      importStatements(source).every(line => line.startsWith('import type ')),
      true
    );
    assert.doesNotMatch(source, /export\s+(const|function|class)\s+/);
    assert.ok(!source.includes('@/services/'));
    assert.ok(!source.includes('@/hooks/'));
    assert.match(source, /export interface PatientDeviceCallbacks/);
  });

  it('keeps applicationOutcomeTypes independent from feature and service layers', () => {
    const source = readSource('src/shared/contracts/applicationOutcomeTypes.ts');

    assert.deepEqual(importStatements(source), []);
    assert.ok(!source.includes('@/services/'));
    assert.ok(!source.includes('@/hooks/'));
    assert.ok(!source.includes('@/features/'));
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

describe('published rules compared with main', () => {
  const firestore = rulesTargets('hhr-pruebas')[0];
  const ruleset = content => ({
    createTime: '2026-11-01T07:18:41Z',
    source: { files: [{ name: 'firestore.rules', content }] },
  });

  it('checks both rule files that main generates', () => {
    assert.deepEqual(rulesTargets('hhr-pruebas'), [
      { label: 'Firestore', release: 'cloud.firestore', file: 'firestore.rules' },
      {
        label: 'Storage',
        release: 'firebase.storage/hhr-pruebas.firebasestorage.app',
        file: 'storage.rules',
      },
    ]);
    for (const target of rulesTargets('hhr-pruebas')) {
      assert.equal(fs.existsSync(target.file), true);
    }
  });

  it('passes when the published ruleset is the generated file', () => {
    const local = readSource('firestore.rules');
    assert.deepEqual(compareRulesTarget(firestore, ruleset(local), local), {
      ok: true,
      message: 'Firestore: lo publicado el 2026-11-01T07:18:41Z coincide con firestore.rules.',
    });
  });

  it('fails and names the first different line when main moved ahead', () => {
    const result = compareRulesTarget(firestore, ruleset('a\nb\nc\n'), 'a\nb\nchanged\n');
    assert.equal(result.ok, false);
    assert.ok(result.message.includes('difiere de firestore.rules desde la línea 3'));
  });

  it('fails on a missing trailing line or an unexpected published shape', () => {
    assert.equal(firstDifferentLine('a\nb', 'a\nb\n'), 3);
    assert.equal(compareRulesTarget(firestore, { source: { files: [] } }, 'a').ok, false);
    assert.equal(compareRulesTarget(firestore, undefined, 'a').ok, false);
  });
});

describe('owner-protected files (AGENTS.md)', () => {
  const config = {
    neverDelete: ['Formularios/consentimiento.pdf', 'Hospital Salvador/Correos.txt'],
    askOwnerFirst: { 'printables/poster.pdf': 'aaa', 'Rapa.png': 'bbb' },
  };
  const tree = (changes = {}) => {
    const blobs = new Map([
      ['Formularios/consentimiento.pdf', 'f1'],
      ['Hospital Salvador/Correos.txt', 'h1'],
      ['printables/poster.pdf', 'aaa'],
      ['Rapa.png', 'bbb'],
      ['src/assets/icon.png', 'ccc'],
    ]);
    for (const [file, blob] of Object.entries(changes)) {
      if (blob === null) blobs.delete(file);
      else blobs.set(file, blob);
    }
    return blobs;
  };

  it('accepts the recorded tree and PNGs outside the root', () => {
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

  it('rejects changing, deleting or adding printables and root PNGs without the owner', () => {
    const failures = findOwnerProtectedFileChanges(
      config,
      tree({ 'printables/poster.pdf': 'zzz', 'Rapa.png': null, 'captura.PNG': 'ddd' })
    );
    assert.equal(failures.length, 3);
    assert.ok(
      failures[0].includes('printables/poster.pdf cambió. AGENTS.md pide preguntar al responsable')
    );
    assert.ok(
      failures[0].includes(
        'registra "printables/poster.pdf": "zzz" en scripts/config/owner-protected-files.json'
      )
    );
    assert.ok(failures[1].includes('Rapa.png se borró.'));
    assert.ok(
      failures[1].includes('quita "Rapa.png" de scripts/config/owner-protected-files.json')
    );
    assert.ok(failures[2].includes('captura.PNG es nuevo.'));
    assert.ok(failures[2].includes('registra "captura.PNG": "ddd"'));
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
