import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  analyzeFolderDependencies,
  checkFolderDependencies,
  runBoundaryChecks,
} from '../check-folder-dependencies.mjs';

const POLICY = 'scripts/folder-dependency-matrix.json';
const livePolicy = JSON.parse(readFileSync(POLICY, 'utf8'));
const liveLayers = livePolicy.layers;
const policyText = () =>
  JSON.stringify({
    layers: liveLayers,
    dataAccess: livePolicy.dataAccess,
    netlifyBoundary: livePolicy.netlifyBoundary,
  });
const roots = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const createRepository = files => {
  const root = mkdtempSync(path.join(tmpdir(), 'hhr-folder-dependencies-'));
  roots.push(root);
  const policy = policyText();
  for (const [relativePath, content] of Object.entries({ [POLICY]: policy, ...files })) {
    const destination = path.join(root, relativePath);
    mkdirSync(path.dirname(destination), { recursive: true });
    writeFileSync(destination, content);
  }
  return root;
};

const check = files => {
  const result = checkFolderDependencies(createRepository(files));
  return { ...result, output: `${result.stdout}${result.stderr}` };
};

const target = file => ({ [file]: 'export const x = 1;' });
const relativeFrom = (from, to) => {
  const relative = path.posix.relative(path.posix.dirname(from), to.replace(/\.tsx?$/, ''));
  return relative.startsWith('.') ? relative : `./${relative}`;
};

const spellings = (from, to) => {
  const alias = `@/${to.replace(/^src\//, '').replace(/\.tsx?$/, '')}`;
  const relative = relativeFrom(from, to);
  return {
    alias: `import { x } from '${alias}';`,
    'alias .ts': `import { x } from '${alias}.ts';`,
    relativa: `import { x } from '${relative}';`,
    'relativa .ts': `import { x } from '${relative}.ts';`,
    reexportación: `export { x } from '${alias}';`,
    'sin nombres': `import '${relative}';`,
    'import()': `export const load = () => import(${`'${alias}'`});`,
    'new URL (worker)': `export const w = new URL('${relative}.ts', import.meta.url);`,
    'reexportación .js': `export { x } from '${relative}.js';`,
    'absoluta /src/': `export * from '/${to}';`,
    '?worker': `import W from '${relative}.ts?worker';\nexport { W };`,
    '?sharedworker': `import S from '${relative}.ts?sharedworker';\nexport { S };`,
  };
};

const formerBoundaryCases = [
  {
    name: 'servicios → feature',
    from: 'src/services/admin/probe.ts',
    to: 'src/features/census/public.ts',
    now: 'rejected',
  },
  {
    name: 'servicios → application',
    from: 'src/services/admin/probe.ts',
    to: 'src/application/census/public.ts',
    now: 'rejected',
  },
  {
    name: 'hooks/<sub> → feature',
    from: 'src/hooks/controllers/probe.ts',
    to: 'src/features/census/public.ts',
    now: 'rejected',
  },
  {
    name: 'components/<sub> → feature',
    from: 'src/components/layout/probe.tsx',
    to: 'src/features/census/public.ts',
    now: 'rejected',
  },
  {
    name: 'servicios → servicios (otra subcarpeta)',
    from: 'src/services/admin/probe.ts',
    to: 'src/services/session/sessionOwnerKey.ts',
    now: 'allowed',
  },
  {
    name: 'feature → application',
    from: 'src/features/reminders/probe.ts',
    to: 'src/application/census/public.ts',
    now: 'allowed',
  },
  {
    name: 'hooks/<sub> → application',
    from: 'src/hooks/controllers/probe.ts',
    to: 'src/application/census/public.ts',
    now: 'allowed',
  },
  {
    name: 'components/<sub> → application',
    from: 'src/components/layout/probe.tsx',
    to: 'src/application/census/public.ts',
    now: 'allowed',
  },
  {
    name: 'components/<sub> → servicios sin datos',
    from: 'src/components/layout/probe.tsx',
    to: 'src/services/session/sessionOwnerKey.ts',
    now: 'allowed',
  },
  {
    name: 'components/<sub> → servicio de datos',
    from: 'src/components/layout/probe.tsx',
    to: 'src/services/repositories/PatientMasterRepository.ts',
    content: "import { getFirestore } from 'firebase/firestore';\nexport const x = getFirestore;",
    now: 'rejected',
  },
  {
    name: 'utils → servicios',
    from: 'src/utils/probe.ts',
    to: 'src/services/admin/auditCore.ts',
    now: 'rejected',
  },
  {
    name: 'hooks → application',
    from: 'src/hooks/probe.ts',
    to: 'src/application/census/public.ts',
    now: 'allowed',
  },
  {
    name: 'servicios → hooks',
    from: 'src/services/admin/probe.ts',
    to: 'src/hooks/useDailyRecord.ts',
    now: 'rejected',
  },
  {
    name: 'application → feature',
    from: 'src/application/census/probe.ts',
    to: 'src/features/census/census-view.ts',
    now: 'rejected',
  },
  {
    name: 'servicios → utils',
    from: 'src/services/admin/probe.ts',
    to: 'src/utils/stringUtils.ts',
    now: 'allowed',
  },
];

describe('one direction rule between the folders of src/', () => {
  describe('the spelling table of the former boundaries block', () => {
    for (const fixture of formerBoundaryCases) {
      for (const [spelling, code] of Object.entries(spellings(fixture.from, fixture.to))) {
        it(`${fixture.name}, ${spelling}: ${fixture.now}`, () => {
          const result = check({
            [fixture.from]: code,
            [fixture.to]: fixture.content ?? 'export const x = 1;',
          });
          assert.equal(result.status, fixture.now === 'rejected' ? 1 : 0, result.output);
        });
      }
    }
  });

  for (const [from, to] of [
    ['utils', 'services'],
    ['shared', 'services'],
    ['schemas', 'services'],
    ['constants', 'services'],
    ['domain', 'application'],
    ['types', 'hooks'],
    ['services', 'application'],
    ['config', 'application'],
    ['services', 'components'],
    ['application', 'hooks'],
    ['application', 'context'],
    ['hooks', 'components'],
    ['context', 'components'],
    ['components', 'features'],
    ['components', 'views'],
    ['hooks', 'app-shell'],
    ['features', 'app-shell'],
    ['features', 'views'],
  ]) {
    it(`rejects a new value import ${from} → ${to}`, () => {
      const result = check({
        [`src/${from}/probe.ts`]: `import { x } from '@/${to}/target';`,
        ...target(`src/${to}/target.ts`),
      });
      assert.equal(result.status, 1, result.output);
    });
  }

  for (const [from, to] of [
    ['types', 'domain'],
    ['domain', 'shared'],
    ['utils', 'schemas'],
    ['services', 'config'],
    ['config', 'services'],
    ['application', 'services'],
    ['hooks', 'context'],
    ['context', 'hooks'],
    ['components', 'services'],
    ['features', 'application'],
    ['features', 'components'],
    ['app-shell', 'features'],
  ]) {
    it(`accepts ${from} → ${to}`, () => {
      const result = check({
        [`src/${from}/probe.ts`]: `import { x } from '@/${to}/target';`,
        ...target(`src/${to}/target.ts`),
      });
      assert.equal(result.status, 0, result.output);
    });
  }

  it('rejects a file of services that imports one directly in src/', () => {
    const result = check({
      'src/services/probe.ts': "import { x } from '../firebaseConfig';",
      ...target('src/firebaseConfig.ts'),
    });
    assert.ok(
      result.stderr.includes('services está en la capa 1 (servicios) y (raíz) en la capa 6')
    );
  });

  it('names origin, line, destination, class, both layers and the fix', () => {
    const result = check({
      'src/services/probe.ts': "// synthetic\nimport { x } from '@/application/target';",
      ...target('src/application/target.ts'),
    });
    assert.equal(result.status, 1);
    assert.ok(
      result.stderr.includes(
        '- src/services/probe.ts:2 → src/application/target.ts (valor, «@/application/target»)'
      )
    );
    assert.ok(
      result.stderr.includes(
        'services está en la capa 1 (servicios) y application en la capa 2 (casos de uso compartidos)'
      )
    );
    assert.ok(result.stderr.includes('mueve hacia abajo lo que comparten'));
    assert.ok(result.stderr.includes('«import type»'));
  });

  for (const query of ['?worker', '?sharedworker']) {
    it(`counts a ${query} import as a deferred load`, () => {
      const result = check({
        'src/utils/probe.ts': `import W from '../services/target.ts${query}';\nexport { W };`,
        ...target('src/services/target.ts'),
      });
      assert.ok(
        result.stderr.includes('→ src/services/target.ts (carga diferida, «../services/target.ts»)')
      );
    });
  }

  for (const query of ['?raw', '?url', '?inline']) {
    it(`does not count a ${query} import as a dependency`, () => {
      const result = check({
        'src/utils/probe.ts': `import text from '../services/target.ts${query}';\nexport { text };`,
        ...target('src/services/target.ts'),
      });
      assert.equal(result.status, 0, result.output);
    });
  }

  for (const [written, actual] of [
    ['.mjs', '.mts'],
    ['.cjs', '.cts'],
    ['.js', '.ts'],
  ]) {
    it(`resolves a ${written} specifier to the ${actual} module`, () => {
      const result = check({
        'src/utils/entry.ts': `export { x } from '../services/target${written}';`,
        [`src/services/target${actual}`]: 'export const x = 1;',
      });
      assert.equal(result.status, 1);
      assert.ok(
        result.stderr.includes(
          `- src/utils/entry.ts:1 → src/services/target${actual} (valor, «../services/target${written}»)`
        )
      );
    });
  }

  it('rejects a deferred upward load and names its class', () => {
    const result = check({
      'src/components/probe.tsx': "export const load = () => import('@/features/census/public');",
      ...target('src/features/census/public.ts'),
    });
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes('(carga diferida, «@/features/census/public»)'));
  });

  for (const code of [
    "import type { x } from '@/hooks/target';",
    "import { type x } from '@/hooks/target';",
    "import { type x, type y } from '@/hooks/target';",
    "export type { x } from '@/hooks/target';",
    "export type T = import('@/hooks/target').X;",
  ]) {
    it(`lets a type-only reference cross upward: ${code}`, () => {
      const result = check({ 'src/services/probe.ts': code, ...target('src/hooks/target.ts') });
      assert.equal(result.status, 0, result.output);
      assert.ok(result.stdout.includes('1 de tipo permitidas'));
    });
  }

  it('treats a mixed type and value import as a value import', () => {
    const result = check({
      'src/services/probe.ts': "import { type x, y } from '@/hooks/target';",
      ...target('src/hooks/target.ts'),
    });
    assert.equal(result.status, 1);
  });

  it('suggests the feature only when that feature is the only consumer', () => {
    const files = {
      'src/services/onlyCensus.ts': "import { x } from '@/features/census/model';\nexport { x };",
      'src/features/census/view.ts': "import { x } from '@/services/onlyCensus';\nexport { x };",
      ...target('src/features/census/model.ts'),
    };
    assert.ok(
      check(files).stderr.includes(
        'src/services/onlyCensus.ts solo lo usa features/census: muévelo a src/features/census/.'
      )
    );
    const shared = check({
      ...files,
      'netlify/functions/fn.ts':
        "import { x } from '../../src/services/onlyCensus';\nexport { x };",
    });
    assert.ok(!shared.stderr.includes('muévelo a'));
    assert.ok(shared.stderr.includes('mueve hacia abajo lo que comparten'));
  });

  describe('intra-layer architecture rules (AST)', () => {
    it('flags controllers and hooks importing component implementations and cross-feature imports in restricted layers', () => {
      const result = check({
        'src/features/alpha/components/AlphaCard.tsx': 'export const AlphaCard = () => null;\n',
        'src/features/beta/domain/betaHelper.ts': 'export const beta = 1;\n',
        'src/features/alpha/controllers/alphaController.ts':
          "import { AlphaCard } from '../components/AlphaCard';\nexport const x = AlphaCard;\n",
        'src/features/alpha/hooks/useAlpha.ts':
          "export const load = () => import('@/features/beta/domain/betaHelper');\n",
      });
      assert.equal(result.status, 1);
      assert.ok(
        result.stderr.includes(
          '[controllers-must-not-import-component-implementation] src/features/alpha/controllers/alphaController.ts -> src/features/alpha/components/AlphaCard.tsx'
        )
      );
      assert.ok(
        result.stderr.includes(
          '[feature-restricted-layers-must-not-cross-import] src/features/alpha/hooks/useAlpha.ts -> src/features/beta/domain/betaHelper.ts'
        )
      );
    });

    it('ignores comment and string decoys that resemble import statements', () => {
      const result = check({
        'src/features/alpha/components/AlphaCard.tsx': 'export const AlphaCard = () => null;\n',
        'src/features/beta/domain/betaHelper.ts': 'export const beta = 1;\n',
        'src/features/alpha/controllers/alphaController.ts': [
          "// import { AlphaCard } from '../components/AlphaCard';",
          'const example = `',
          "import { beta } from '@/features/beta/domain/betaHelper';",
          '`;',
          'export const note = example;',
        ].join('\n'),
      });
      assert.equal(result.status, 0, result.output);
    });
  });

  describe('domain purity guard (AST)', () => {
    for (const [label, targetFile] of [
      ['src/services', 'src/services/storage/store.ts'],
      ['src/hooks', 'src/hooks/useCensus.ts'],
      ['src/context', 'src/context/AuthContext.tsx'],
      ['src/components', 'src/components/shared/Card.tsx'],
      ['same-feature services', 'src/features/alpha/services/alphaService.ts'],
      ['same-feature hooks', 'src/features/alpha/hooks/useAlpha.ts'],
      ['same-feature bridge', 'src/features/alpha/bridge/alphaBridge.ts'],
      ['same-feature workflow', 'src/features/alpha/workflow/alphaWorkflow.ts'],
      ['same-feature components', 'src/features/alpha/components/AlphaCard.tsx'],
    ]) {
      it(`rejects runtime import from feature domain into ${label}`, () => {
        const alias = `@/${targetFile.replace(/^src\//, '').replace(/\.tsx?$/, '')}`;
        const result = check({
          'src/features/alpha/domain/purePolicy.ts': `import { x } from '${alias}';\nexport const y = x;\n`,
          ...target(targetFile),
        });
        assert.equal(result.status, 1, result.output);
        assert.ok(
          result.stderr.includes(
            `[domain-must-not-import-impure-layer] src/features/alpha/domain/purePolicy.ts -> ${targetFile}`
          ),
          result.stderr
        );
      });
    }

    it('rejects deferred import() from feature domain into impure layer', () => {
      const result = check({
        'src/features/alpha/domain/purePolicy.ts':
          "export const load = () => import('@/services/storage/store');\n",
        ...target('src/services/storage/store.ts'),
      });
      assert.equal(result.status, 1, result.output);
      assert.ok(
        result.stderr.includes(
          '[domain-must-not-import-impure-layer] src/features/alpha/domain/purePolicy.ts -> src/services/storage/store.ts'
        )
      );
    });

    it('allows type-only imports and pure sibling imports from feature domain', () => {
      const result = check({
        'src/features/alpha/domain/purePolicy.ts': [
          "import type { x } from '@/services/storage/store';",
          "import type { s } from '../services/alphaService';",
          "import { helper } from './helper';",
          "import { contract } from '../contracts/alphaContract';",
          'export type T = typeof x | typeof s;',
          'export const out = helper + contract;',
        ].join('\n'),
        ...target('src/services/storage/store.ts'),
        'src/features/alpha/services/alphaService.ts': 'export const s = 1;\n',
        'src/features/alpha/domain/helper.ts': 'export const helper = 1;\n',
        'src/features/alpha/contracts/alphaContract.ts': 'export const contract = 2;\n',
      });
      assert.equal(result.status, 0, result.output);
    });

    for (const [file, globalName, snippet] of [
      [
        'src/domain/census/rule.ts',
        'document',
        'export const parse = (s: string) => document.createElement("div");\n',
      ],
      [
        'src/domain/census/rule.ts',
        'fetch',
        'export const load = () => fetch("https://example.invalid");\n',
      ],
      [
        'src/features/alpha/domain/prefs.ts',
        'localStorage',
        'export const read = () => localStorage.getItem("k");\n',
      ],
      [
        'src/features/alpha/domain/prefs.ts',
        'sessionStorage',
        'export const read = () => globalThis.sessionStorage.getItem("k");\n',
      ],
      [
        'src/features/alpha/domain/prefs.ts',
        'window',
        'export const width = () => window.innerWidth;\n',
      ],
    ]) {
      it(`rejects ${globalName} global in ${file}`, () => {
        const result = check({ [file]: snippet });
        assert.equal(result.status, 1, result.output);
        assert.ok(
          result.stderr.includes(
            `[domain-must-not-use-browser-globals] ${file} usa global «${globalName}»`
          ),
          result.stderr
        );
      });
    }

    it('allows local variables, parameters, and property names matching browser global names in domain', () => {
      const result = check({
        'src/features/alpha/domain/safe.ts': [
          'export interface Doc { document: string; window: number; }',
          'export const read = (document: Doc, fetch: boolean) => ({ localStorage: document.document, fetch });',
        ].join('\n'),
      });
      assert.equal(result.status, 0, result.output);
    });

    it('still rejects a browser global when an unrelated sibling function has a parameter of the same name', () => {
      const result = check({
        'src/domain/census/rule.ts': [
          'export const id = (document: { id: string }) => document.id;',
          'export const load = () => document.createElement("div");',
        ].join('\n'),
      });
      assert.equal(result.status, 1, result.output);
      assert.ok(
        result.stderr.includes(
          '[domain-must-not-use-browser-globals] src/domain/census/rule.ts usa global «document»'
        ),
        result.stderr
      );
    });

    it('rejects a concise arrow expression returning a bare global or window member', () => {
      const bare = check({
        'src/domain/census/bare.ts': 'export const getDoc = () => document;\n',
      });
      assert.equal(bare.status, 1, bare.output);
      assert.ok(
        bare.stderr.includes(
          '[domain-must-not-use-browser-globals] src/domain/census/bare.ts usa global «document»'
        )
      );

      const member = check({
        'src/domain/census/member.ts': 'export const getStorage = () => globalThis.localStorage;\n',
      });
      assert.equal(member.status, 1, member.output);
      assert.ok(
        member.stderr.includes(
          '[domain-must-not-use-browser-globals] src/domain/census/member.ts usa global «localStorage»'
        )
      );
    });

    it('still rejects a browser global shadowed only inside a nested block', () => {
      const result = check({
        'src/features/alpha/domain/rule.ts': [
          'export const run = () => {',
          '  { const localStorage = { getItem: () => null }; localStorage.getItem("a"); }',
          '  return localStorage.getItem("b");',
          '};',
        ].join('\n'),
      });
      assert.equal(result.status, 1, result.output);
      assert.ok(
        result.stderr.includes(
          '[domain-must-not-use-browser-globals] src/features/alpha/domain/rule.ts usa global «localStorage»'
        ),
        result.stderr
      );
    });
  });

  it('rejects a top-level folder without a layer', () => {
    const result = check({ 'src/platform/probe.ts': 'export const x = 1;' });
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes('src/platform/ no tiene capa'));
  });

  for (const [name, file] of [
    ['test', 'src/services/probe.test.ts'],
    ['spec', 'src/services/probe.spec.ts'],
    ['story', 'src/services/probe.stories.tsx'],
    ['declaration', 'src/services/probe.d.ts'],
    ['test tree', 'src/tests/services/probe.ts'],
  ]) {
    it(`leaves out a ${name} file`, () => {
      const result = check({
        [file]: "import { x } from '@/hooks/target';",
        ...target('src/hooks/target.ts'),
      });
      assert.equal(result.status, 0, result.output);
    });
  }

  for (const [name, code] of [
    ['unresolved', "import('@/hooks/missing');"],
    ['package', "import('react');"],
    ['non-literal', 'import(target);'],
    ['comment', "// import('@/hooks/target');"],
    ['string', 'export const s = "import(\'@/hooks/target\')";'],
    ['same folder', "import { x } from './local';"],
  ]) {
    it(`ignores a ${name} reference`, () => {
      const result = check({
        'src/services/probe.ts': code,
        ...target('src/hooks/target.ts'),
        ...target('src/services/local.ts'),
      });
      assert.equal(result.status, 0, result.output);
    });
  }

  it('leaves feature to feature imports to the feature matrix in ESLint', () => {
    const result = check({
      'src/features/reminders/probe.ts': "import { x } from '@/features/census/controllers/x';",
      ...target('src/features/census/controllers/x.ts'),
    });
    assert.equal(result.status, 0, result.output);
  });

  describe('ownership report', () => {
    const consumers = (files, module) => {
      const analysis = analyzeFolderDependencies(createRepository(files));
      return [...(analysis.consumersOf?.get(module) ?? [])].sort();
    };
    const module = { 'src/services/m.ts': 'export const x = 1;' };

    it('names the single feature that reaches a shared module through shared layers', () => {
      assert.deepEqual(
        consumers(
          {
            ...module,
            'src/hooks/useM.ts': "import { x } from '@/services/m';\nexport { x };",
            'src/features/census/view.ts': "import { x } from '@/hooks/useM';\nexport { x };",
          },
          'src/services/m.ts'
        ),
        ['features/census']
      );
    });

    it('counts workers, Netlify, composition and declared server entries as consumers', () => {
      assert.deepEqual(
        consumers(
          {
            'src/services/m.worker.ts': 'export {};',
            'src/features/cudyr/read.ts':
              "export const w = new URL('../../services/m.worker.ts', import.meta.url);",
          },
          'src/services/m.worker.ts'
        ),
        ['features/cudyr']
      );
      assert.deepEqual(
        consumers(
          {
            ...module,
            'src/features/cudyr/a.ts': "import { x } from '@/services/m';",
            'netlify/functions/fn.ts': "import { x } from '../../src/services/m';",
            'src/app-shell/boot.ts': "import type { x } from '@/services/m';",
          },
          'src/services/m.ts'
        ),
        ['Netlify Functions', 'composición', 'features/cudyr']
      );
      assert.deepEqual(
        consumers(
          {
            ...module,
            'src/features/cudyr/a.ts': "import { x } from '@/services/m';",
            'scripts/config/unreachable-modules.json': JSON.stringify({
              entryPoints: [{ file: 'src/services/m.ts', declaredIn: 'scripts/build.mjs' }],
            }),
          },
          'src/services/m.ts'
        ),
        ['entrada: scripts/build.mjs', 'features/cudyr']
      );
    });

    it('is a report: the command passes whatever it finds', () => {
      const root = createRepository({
        ...module,
        'src/features/census/view.ts': "import { x } from '@/services/m';",
      });
      const result = spawnSync(
        process.execPath,
        [path.resolve('scripts/check-folder-dependencies.mjs'), '--ownership'],
        { cwd: root, encoding: 'utf8' }
      );
      assert.equal(result.status, 0);
      assert.ok(result.stdout.includes('features/census (1):\n- src/services/m.ts'));
    });
  });

  describe('shared UI opens no data', () => {
    const firestore =
      "import { getFirestore } from 'firebase/firestore';\nexport const x = getFirestore;";
    const component = code => ({ 'src/components/probe.tsx': code });

    it('rejects a component that imports a service which imports Firestore', () => {
      const result = check({
        ...component("import { x } from '@/services/bookmarks/bookmarkService';"),
        'src/services/bookmarks/bookmarkService.ts': firestore,
      });
      assert.equal(result.status, 1);
      assert.ok(
        result.stderr.includes(
          '- src/components/probe.tsx:1 → src/services/bookmarks/bookmarkService.ts (valor'
        )
      );
      assert.ok(
        result.stderr.includes(
          'components es interfaz compartida sin acceso a datos, y src/services/bookmarks/bookmarkService.ts abre datos: usa firebase/firestore.'
        )
      );
      assert.ok(result.stderr.includes('sube la lectura o la escritura a un hook o contexto'));
    });

    for (const [name, content] of [
      ['Storage', "import { ref } from 'firebase/storage';\nexport const x = ref;"],
      ['Dexie', "import Dexie from 'dexie';\nexport const x = Dexie;"],
      ['a lazy Firestore load', "export const x = () => import('firebase/firestore');"],
      ['the raw indexedDB global', 'export const x = () => indexedDB.deleteDatabase("db");'],
    ]) {
      it(`treats a service that opens ${name} as data`, () => {
        const result = check({
          ...component("import { x } from '@/services/bookmarks/bookmarkService';"),
          'src/services/bookmarks/bookmarkService.ts': content,
        });
        assert.equal(result.status, 1, result.output);
      });
    }

    it('follows services that reach data through other services, and names the path', () => {
      const result = check({
        ...component("export const load = () => import('@/services/patient/history');"),
        'src/services/patient/history.ts': "export { x } from './loader';",
        'src/services/patient/loader.ts': "export { x } from '@/services/storage/db';",
        'src/services/storage/db.ts': "import Dexie from 'dexie';\nexport const x = Dexie;",
      });
      assert.equal(result.status, 1);
      assert.ok(result.stderr.includes('(carga diferida'));
      assert.ok(
        result.stderr.includes('abre datos: llega a dexie por src/services/patient/loader.ts.')
      );
    });

    for (const [name, code] of [
      ['a type-only import', "import type { x } from '@/services/bookmarks/bookmarkService';"],
      ['a service without data', "import { y } from '@/services/bookmarks/format';"],
      ['a mention of indexedDB in a comment', "import { z } from '@/services/bookmarks/note';"],
    ]) {
      it(`accepts ${name}`, () => {
        const result = check({
          ...component(code),
          'src/services/bookmarks/bookmarkService.ts': firestore,
          'src/services/bookmarks/format.ts': 'export const y = 1;',
          'src/services/bookmarks/note.ts':
            '// indexedDB is opened elsewhere\nexport const z = "indexedDB";',
        });
        assert.equal(result.status, 0, result.output);
      });
    }

    for (const [name, leaf, status] of [
      ['window.indexedDB', "export const x = () => window.indexedDB.open('db');", 1],
      ["window['indexedDB']", "export const x = () => window['indexedDB'].open('db');", 1],
      ['globalThis.indexedDB', "export const x = () => globalThis.indexedDB.open('db');", 1],
      ['a property type', 'export interface Caps { indexedDB: boolean }\nexport const x = 1;', 0],
      ['an object property', 'export const x = { indexedDB: true };', 0],
      ['a parameter', 'export const x = (indexedDB: number) => indexedDB + 1;', 0],
      ['a member of another object', 'export const x = (o: { indexedDB: 1 }) => o.indexedDB;', 0],
      [
        'a destructured property key',
        'export const x = ({ indexedDB: enabled }: { indexedDB: boolean }) => enabled;',
        0,
      ],
      ['self.indexedDB', "export const x = () => self.indexedDB.open('db');", 1],
    ]) {
      it(`reads ${name} through an intermediate service as ${status}`, () => {
        const result = check({
          ...component("import { x } from '@/services/bookmarks/bookmarkService';"),
          'src/services/bookmarks/bookmarkService.ts':
            "export { x } from '@/services/storage/leaf';",
          'src/services/storage/leaf.ts': leaf,
        });
        assert.equal(result.status, status, result.output);
      });
    }

    for (const [file, label] of [
      [
        'src/services/storage/firestore/firestoreServerDocumentRead.ts',
        'the Firestore REST reader',
      ],
      ['src/services/storage/localpersistence/localPersistenceService.ts', 'the local backup'],
    ]) {
      it(`treats ${file} (${label}) as data`, () => {
        const alias = `@/${file.replace(/^src\//, '').replace(/\.ts$/, '')}`;
        const result = check({
          ...component(`import { x } from '${alias}';`),
          [file]: 'export const x = 1;',
          'src/services/storage/format.ts': 'export const y = 1;',
        });
        assert.equal(result.status, 1);
        assert.ok(result.stderr.includes(`${file} abre datos: figura en "dataAccess.modules".`));
        const helper = check({
          ...component("import { y } from '@/services/storage/format';"),
          [file]: 'export const x = 1;',
          'src/services/storage/format.ts': 'export const y = 1;',
        });
        assert.equal(helper.status, 0, helper.output);
      });
    }

    it('binds shared UI only: hooks and features may read data', () => {
      for (const from of ['src/hooks/useProbe.ts', 'src/features/census/probe.ts']) {
        const result = check({
          [from]: "import { x } from '@/services/bookmarks/bookmarkService';",
          'src/services/bookmarks/bookmarkService.ts': firestore,
        });
        assert.equal(result.status, 0, result.output);
      }
    });
  });

  describe('Netlify Functions import only Layer 0 from src/', () => {
    it('enforces netlifyBoundary with allowedMaxLayer 0 in the live matrix', () => {
      assert.equal(livePolicy.netlifyBoundary?.allowedMaxLayer, 0);
    });

    for (const [label, code, targetFile] of [
      [
        'features (value)',
        "import { x } from '../../src/features/census/policy';",
        'src/features/census/policy.ts',
      ],
      [
        'services (value)',
        "import { x } from '../../src/services/exporters/helper';",
        'src/services/exporters/helper.ts',
      ],
      [
        'services (deferred)',
        "export const load = () => import('../../src/services/exporters/helper');",
        'src/services/exporters/helper.ts',
      ],
    ]) {
      it(`rejects a Netlify import above Layer 0: ${label}`, () => {
        const result = check({
          'netlify/functions/probe.ts': code,
          ...target(targetFile),
        });
        assert.equal(result.status, 1);
        assert.ok(result.stderr.includes('Funciones de Netlify importando capas no puras de src/'));
      });
    }

    for (const [label, code, targetFile] of [
      [
        'domain',
        "import { x } from '../../src/domain/census/policy';",
        'src/domain/census/policy.ts',
      ],
      [
        'shared',
        "import { x } from '../../src/shared/contracts/serverless';",
        'src/shared/contracts/serverless.ts',
      ],
      [
        'utils',
        "import { x } from '../../src/utils/excelValidation';",
        'src/utils/excelValidation.ts',
      ],
      ['constants', "import { x } from '../../src/constants/email';", 'src/constants/email.ts'],
      [
        'type-only from services',
        "import type { x } from '../../src/services/exporters/helper';\nexport type T = typeof x;",
        'src/services/exporters/helper.ts',
      ],
    ]) {
      it(`accepts Layer 0 and type-only Netlify imports: ${label}`, () => {
        const result = check({
          'netlify/functions/probe.ts': code,
          ...target(targetFile),
        });
        assert.equal(result.status, 0, result.output);
      });
    }
  });

  it('prints and exits as the command exactly what it decides in process', () => {
    const baseManifest = {
      'package.json': JSON.stringify({ name: 'fixture-app', dependencies: {} }),
      'index.html': '<script type="module" src="/src/services/target.ts"></script>\n',
    };
    for (const [files, status] of [
      [{ ...baseManifest, ...target('src/services/target.ts') }, 0],
      [
        {
          ...baseManifest,
          'src/utils/probe.ts': "import('@/services/target');",
          ...target('src/services/target.ts'),
        },
        1,
      ],
    ]) {
      const root = createRepository(files);
      const result = spawnSync(
        process.execPath,
        [path.resolve('scripts/check-folder-dependencies.mjs')],
        { cwd: root, encoding: 'utf8' }
      );
      assert.equal(result.error, undefined);
      assert.equal(result.status, status);
      assert.deepEqual(
        { status: result.status, stdout: result.stdout, stderr: result.stderr },
        runBoundaryChecks(root)
      );
    }
  });
});
