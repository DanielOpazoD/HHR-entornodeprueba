import fs from 'node:fs';
import os from 'node:os';
import { createRequire } from 'node:module';
import path from 'node:path';
import prettier from 'prettier';
import { afterEach, describe, expect, it } from 'vitest';
import {
  compareRulesTarget,
  firstDifferentLine,
  rulesTargets,
} from '../../../scripts/check-deployed-rules.mjs';
import { findHorasExtrasIsolationViolations } from '../../../scripts/check-repo-hygiene.mjs';
import { findOwnerProtectedFileChanges } from '../../../scripts/lib/ownerProtectedFiles.mjs';
import { parseWorkflow } from './workflowYamlTestSupport';

const require = createRequire(import.meta.url);
const readSource = (relativePath: string) => fs.readFileSync(relativePath, 'utf8');

const walk = (folder: string): string[] =>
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

    expect(
      strays,
      'Mueve estos módulos de imágenes a src/features/radiology (o, si son puros y Netlify los compila, a src/domain/radiology) con node scripts/move-modules.mjs'
    ).toEqual([]);
  });
});

describe('hotspot public API governance', () => {
  const importStatements = (source: string): string[] =>
    source
      .split('\n')
      .filter(line => line.trim().startsWith('import '))
      .map(line => line.trim());

  it('keeps dailyRecordCoreContracts as a type-only application boundary', () => {
    const source = readSource('src/application/shared/dailyRecordCoreContracts.ts');

    expect(importStatements(source).every(line => line.startsWith('import type '))).toBe(true);
    expect(source).not.toMatch(/export\s+(const|function|class|interface)\s+/);
    expect(source).not.toContain('@/services/');
    expect(source).not.toContain('@/hooks/');
    expect(source).not.toContain('@/features/');
  });

  it('keeps patientRowContracts as a stable type barrel plus device callback contract', () => {
    const source = readSource('src/features/census/components/patient-row/patientRowContracts.ts');

    expect(importStatements(source).every(line => line.startsWith('import type '))).toBe(true);
    expect(source).not.toMatch(/export\s+(const|function|class)\s+/);
    expect(source).not.toContain('@/services/');
    expect(source).not.toContain('@/hooks/');
    expect(source).toMatch(/export interface PatientDeviceCallbacks/);
  });

  it('keeps applicationOutcomeTypes independent from feature and service layers', () => {
    const source = readSource('src/shared/contracts/applicationOutcomeTypes.ts');

    expect(importStatements(source)).toEqual([]);
    expect(source).not.toContain('@/services/');
    expect(source).not.toContain('@/hooks/');
    expect(source).not.toContain('@/features/');
  });
});

describe('phase 1a split switch in the hhr-pruebas Functions deploy', () => {
  const { CLINICAL_DERIVED_SPLIT_FROM_ENV, readClinicalDerivedSplitFrom } =
    require('../../../functions/lib/daily-record/clinicalDerivedStore.js') as {
      CLINICAL_DERIVED_SPLIT_FROM_ENV: string;
      readClinicalDerivedSplitFrom: () => string | null;
    };
  const ENV_FILE = 'functions/.env.hhr-pruebas';
  const previous = process.env[CLINICAL_DERIVED_SPLIT_FROM_ENV];

  afterEach(() => {
    if (previous === undefined) delete process.env[CLINICAL_DERIVED_SPLIT_FROM_ENV];
    else process.env[CLINICAL_DERIVED_SPLIT_FROM_ENV] = previous;
  });

  it('writes exactly one start date, and the server reads it as on', () => {
    const workflow = parseWorkflow(readSource('.github/workflows/deploy-functions.yml'));
    const runs = Object.values(workflow.jobs)
      .flatMap(job => job.steps)
      .map(step => step.run ?? '')
      .filter(run => run.includes(ENV_FILE));
    const values = runs.flatMap(run =>
      [...run.matchAll(new RegExp(`'${CLINICAL_DERIVED_SPLIT_FROM_ENV}=([^']*)'`, 'g'))].map(
        match => match[1]
      )
    );
    expect(values).toHaveLength(1);

    process.env[CLINICAL_DERIVED_SPLIT_FROM_ENV] = values[0];
    expect(readClinicalDerivedSplitFrom()).toBe(values[0]);
  });
});

describe('published rules compared with main', () => {
  const firestore = rulesTargets('hhr-pruebas')[0];
  const ruleset = (content: string) => ({
    createTime: '2026-11-01T07:18:41Z',
    source: { files: [{ name: 'firestore.rules', content }] },
  });

  it('checks both rule files that main generates', () => {
    expect(rulesTargets('hhr-pruebas')).toEqual([
      { label: 'Firestore', release: 'cloud.firestore', file: 'firestore.rules' },
      {
        label: 'Storage',
        release: 'firebase.storage/hhr-pruebas.firebasestorage.app',
        file: 'storage.rules',
      },
    ]);
    for (const target of rulesTargets('hhr-pruebas')) {
      expect(fs.existsSync(target.file)).toBe(true);
    }
  });

  it('passes when the published ruleset is the generated file', () => {
    const local = readSource('firestore.rules');
    expect(compareRulesTarget(firestore, ruleset(local), local)).toEqual({
      ok: true,
      message: 'Firestore: lo publicado el 2026-11-01T07:18:41Z coincide con firestore.rules.',
    });
  });

  it('fails and names the first different line when main moved ahead', () => {
    const result = compareRulesTarget(firestore, ruleset('a\nb\nc\n'), 'a\nb\nchanged\n');
    expect(result.ok).toBe(false);
    expect(result.message).toContain('difiere de firestore.rules desde la línea 3');
  });

  it('fails on a missing trailing line or an unexpected published shape', () => {
    expect(firstDifferentLine('a\nb', 'a\nb\n')).toBe(3);
    expect(compareRulesTarget(firestore, { source: { files: [] } }, 'a').ok).toBe(false);
    expect(compareRulesTarget(firestore, undefined, 'a').ok).toBe(false);
  });
});

describe('Dependabot governance', () => {
  const configPath = path.join(process.cwd(), '.github/dependabot.yml');
  const config = fs.readFileSync(configPath, 'utf8');
  const updateBlocks = config.split(/(?=^ {2}- package-ecosystem:)/m).slice(1);
  const rootNpm = updateBlocks.find(
    block => block.includes('package-ecosystem: npm') && /directory: ['"]\/['"]/.test(block)
  );

  it('is valid YAML and keeps root groups in the root npm workspace', async () => {
    const options = (await prettier.resolveConfig(configPath)) ?? {};
    expect(await prettier.check(config, { ...options, filepath: configPath })).toBe(true);
    expect(rootNpm).toBeDefined();

    for (const group of [
      'react-runtime-minor',
      'document-runtime-minor',
      'data-runtime-minor',
      'cloud-api-runtime-minor',
      'ui-runtime-minor',
      'media-runtime-minor',
      'vitest-toolchain-minor',
      'vite-toolchain-minor',
      'lint-toolchain-minor',
      'browser-test-toolchain-minor',
      'firebase-toolchain-minor',
      'css-toolchain-minor',
      'pwa-toolchain-minor',
      'typescript-docs-toolchain-minor',
      'repository-tooling-minor',
    ]) {
      expect(rootNpm).toContain(`${group}:`);
    }
    expect(rootNpm).not.toContain('production-dependencies-minor:');
    expect(rootNpm).not.toContain('dev-dependencies-minor:');
    expect(rootNpm!.indexOf('pwa-toolchain-minor:')).toBeLessThan(
      rootNpm!.indexOf('vite-toolchain-minor:')
    );
  });

  it('does not retain retired Storybook grouping or Storybook-only major holds', () => {
    expect(rootNpm).not.toContain('storybook-toolchain-minor:');
    expect(rootNpm).not.toContain('storybook');
  });
});

describe('owner-protected files (AGENTS.md)', () => {
  const config = {
    neverDelete: ['Formularios/consentimiento.pdf', 'Hospital Salvador/Correos.txt'],
    askOwnerFirst: { 'printables/poster.pdf': 'aaa', 'Rapa.png': 'bbb' },
  };
  const tree = (changes: Record<string, string | null> = {}) => {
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
    expect(findOwnerProtectedFileChanges(config, tree())).toEqual([]);
  });

  it('asks to inventory a new form, so deleting it later is also caught', () => {
    const added = tree({ 'Formularios/nuevo.pdf': 'n1' });
    expect(findOwnerProtectedFileChanges(config, added)).toEqual([
      'Formularios/nuevo.pdf es nuevo y AGENTS.md prohíbe borrar Formularios/ y Hospital Salvador/: agrega "Formularios/nuevo.pdf" a neverDelete en scripts/config/owner-protected-files.json.',
    ]);
    const inventoried = {
      ...config,
      neverDelete: [...config.neverDelete, 'Formularios/nuevo.pdf'],
    };
    expect(findOwnerProtectedFileChanges(inventoried, added)).toEqual([]);
    expect(findOwnerProtectedFileChanges(inventoried, tree())).toEqual([
      'Formularios/nuevo.pdf ya no está en el repositorio. AGENTS.md prohíbe borrar Formularios/ y Hospital Salvador/: restáuralo con git checkout origin/main -- "Formularios/nuevo.pdf".',
    ]);
  });

  it('rejects deleting a form and says how to restore it', () => {
    expect(
      findOwnerProtectedFileChanges(config, tree({ 'Hospital Salvador/Correos.txt': null }))
    ).toEqual([
      'Hospital Salvador/Correos.txt ya no está en el repositorio. AGENTS.md prohíbe borrar Formularios/ y Hospital Salvador/: restáuralo con git checkout origin/main -- "Hospital Salvador/Correos.txt".',
    ]);
  });

  it('rejects changing, deleting or adding printables and root PNGs without the owner', () => {
    const failures = findOwnerProtectedFileChanges(
      config,
      tree({ 'printables/poster.pdf': 'zzz', 'Rapa.png': null, 'captura.PNG': 'ddd' })
    );
    expect(failures).toHaveLength(3);
    expect(failures[0]).toContain(
      'printables/poster.pdf cambió. AGENTS.md pide preguntar al responsable'
    );
    expect(failures[0]).toContain(
      'registra "printables/poster.pdf": "zzz" en scripts/config/owner-protected-files.json'
    );
    expect(failures[1]).toContain('Rapa.png se borró.');
    expect(failures[1]).toContain('quita "Rapa.png" de scripts/config/owner-protected-files.json');
    expect(failures[2]).toContain('captura.PNG es nuevo.');
    expect(failures[2]).toContain('registra "captura.PNG": "ddd"');
  });
});

describe('horas-extras isolation governance', () => {
  it('flags clinical Firebase or @/ leaks across server, netlify, worker and .mjs files while excluding tests', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hhr-horas-extras-isolation-'));
    try {
      const write = (relativePath: string, content: string) => {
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
      expect(violations.map((entry: { file: string }) => entry.file)).toEqual([
        'apps/horas-extras/server/firestore.mjs',
        'apps/horas-extras/worker/index.js',
      ]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
