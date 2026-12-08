import fs, { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ESLint } from 'eslint';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkFolderDependencies } from '../../../scripts/check-folder-dependencies.mjs';

const ROOT = path.resolve(__dirname, '../../../');
const eslint = new ESLint({ cwd: ROOT });

/** Boundary messages ESLint reports for `code` if it lived at `filePath`. */
const boundaryMessages = async (filePath: string, code: string): Promise<string[]> => {
  const [result] = await eslint.lintText(code, { filePath: path.join(ROOT, filePath) });
  return (result?.messages ?? [])
    .filter(
      message =>
        (message.ruleId === 'hhr/feature-boundaries' ||
          message.ruleId === 'no-restricted-imports') &&
        message.severity === 2
    )
    .map(message => message.message);
};

describe('feature boundaries in ESLint (from scripts/feature-dependency-matrix.json)', () => {
  const forms = [
    ['import', (target: string) => `import { x } from '${target}';`],
    ['export', (target: string) => `export { x } from '${target}';`],
    ['export-all', (target: string) => `export * from '${target}';`],
    ['side-effect', (target: string) => `import '${target}';`],
    ['dynamic', (target: string) => `import('${target}');`],
    ['require', (target: string) => `require('${target}');`],
  ] satisfies [string, (target: string) => string][];

  for (const extension of ['ts', 'tsx', 'js', 'jsx']) {
    for (const [form, code] of forms) {
      for (const relative of [false, true]) {
        it(`rejects forbidden and deep ${form} in ${extension} (${relative ? 'relative' : 'alias'})`, async () => {
          const prefix = relative ? '../../' : '@/features/';
          for (const [feature, target] of [
            ['laboratory', 'census'],
            ['census', 'laboratory/hooks/useSyslabAccess'],
          ]) {
            const file = `src/features/${feature}/components/Probe.${extension}`;
            expect(await boundaryMessages(file, code(`${prefix}${target}`))).toHaveLength(1);
          }
        });
      }
    }
  }

  it('accepts relative public imports and imports within the same feature', async () => {
    for (const [, code] of forms) {
      for (const target of [
        '../../laboratory/public',
        '../hooks/internal',
        '@/features/census/hooks/internal',
      ]) {
        expect(
          await boundaryMessages('src/features/census/components/Probe.ts', code(target))
        ).toEqual([]);
      }
    }
  });

  it('rejects undeclared dynamic dependencies in the recovery panel', async () => {
    expect(
      await boundaryMessages(
        'src/features/cudyr/components/CudyrRecoveryPanel.tsx',
        "import('@/features/laboratory/public');"
      )
    ).toHaveLength(1);
  });

  it('checks dynamic imports in the recovery panel and allows declared clinical navigation', async () => {
    for (const file of [
      'src/features/cudyr/components/CudyrRecoveryPanel.tsx',
      'src/features/cudyr/components/Probe.tsx',
    ]) {
      for (const [, code] of forms) {
        expect(
          await boundaryMessages(file, code('@/features/rayen-import/clinical-panel'))
        ).toEqual([]);
        expect(await boundaryMessages(file, code('@/features/laboratory/public'))).toHaveLength(1);
        expect(
          await boundaryMessages(
            file,
            code('@/features/rayen-import/bridge/encounterNavigationBridge')
          )
        ).toHaveLength(1);
      }
    }
  });

  it('keeps the matrix in parity with the feature directories', () => {
    const matrix = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'scripts/feature-dependency-matrix.json'), 'utf8')
    );
    const directories = fs
      .readdirSync(path.join(ROOT, 'src/features'), { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name)
      .sort();
    expect(Object.keys(matrix.features).sort()).toEqual(directories);
  });

  it.each(['Probe.spec.ts', 'Probe.d.ts', 'Probe.config.ts'])(
    'enforces the existing or broader scope in %s',
    async name => {
      expect(
        await boundaryMessages(
          `src/features/laboratory/${name}`,
          "import type { X } from '@/features/census';"
        )
      ).toHaveLength(1);
    }
  );

  it.each([
    'src/features/laboratory/Probe.test.ts',
    'src/features/laboratory/Probe.stories.tsx',
    'src/tests/Probe.ts',
    'e2e/Probe.ts',
    'scripts/Probe.ts',
    'functions/Probe.js',
    'netlify/functions/Probe.js',
  ])('keeps files outside the feature rule scope: %s', async file => {
    expect(await boundaryMessages(file, "import { x } from '@/features/census';")).toEqual([]);
    expect(await boundaryMessages(file, "vi.mock('@/features/census');")).toEqual([]);
  });

  it.each(['ts', 'tsx'])('rejects type-only dependencies in %s', async extension => {
    expect(
      await boundaryMessages(
        `src/features/laboratory/Probe.${extension}`,
        "import type { X } from '@/features/census';"
      )
    ).toHaveLength(1);
  });

  it('rejects a feature the matrix does not list', async () => {
    const messages = await boundaryMessages(
      'src/features/laboratory/components/Probe.tsx',
      "import { x } from '@/features/census';\nexport const y = x;\n"
    );
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('feature-dependency-matrix.json');
  });

  it('accepts the public surface of an allowed feature and rejects its internals', async () => {
    const file = 'src/features/census/components/Probe.tsx';
    expect(
      await boundaryMessages(
        file,
        "import { a } from '@/features/laboratory';\nimport { b } from '@/features/laboratory/public';\nexport const c = [a, b];\n"
      )
    ).toEqual([]);
    const deep = await boundaryMessages(
      file,
      "import { a } from '@/features/laboratory/hooks/useSyslabAccess';\nexport const c = a;\n"
    );
    expect(deep).toHaveLength(1);
    expect(deep[0]).toContain('superficie pública');
  });

  it('accepts a governed entry point listed in publicModulesByFeature', async () => {
    expect(
      await boundaryMessages(
        'src/features/census/components/Probe.tsx',
        "import { a } from '@/features/laboratory/quick-action';\nexport const c = a;\n"
      )
    ).toEqual([]);
  });

  it('accepts a narrow public module and rejects the internals behind it', async () => {
    const messages = await boundaryMessages(
      'src/features/census/components/Probe.tsx',
      "import { RayenImportButton } from '@/features/rayen-import/RayenImportButton';\nimport { y } from '@/features/rayen-import/bridge/encounterNavigationBridge';\nexport const z = [RayenImportButton, y];\n"
    );
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('@/features/rayen-import/bridge/encounterNavigationBridge');
  });

  it('keeps the data-access rule of cudyr and handoff next to their feature boundaries', async () => {
    const messages = await boundaryMessages(
      'src/features/handoff/components/Probe.tsx',
      "import { repo } from '@/services/repositories/PatientMasterRepository';\nimport { w } from '@/features/wound-care';\nexport const z = [repo, w];\n"
    );
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('controllers/use-cases/ports');
  });

  it('keeps the feature-matrix rule limited to src/features', async () => {
    expect(
      await boundaryMessages(
        'src/views/Probe.tsx',
        "import { a } from '@/features/laboratory/hooks/useSyslabAccess';\nexport const c = a;\n"
      )
    ).toEqual([]);
  });
});

const publicImportErrors = async (file: string, code: string) => {
  const [result] = await eslint.lintText(code, { filePath: path.join(ROOT, file) });
  return result.messages.filter(
    message => message.ruleId === 'hhr/public-import-boundaries' && message.severity === 2
  );
};

// Parse declarations instead of matching text: comments and strings are not consumers.
const importTargets = (file: string, source: string): Set<string> => {
  const targets = new Set<string>();
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const visit = (node: ts.Node) => {
    const target =
      ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
        ? node.moduleSpecifier
        : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
          ? node.arguments[0]
          : undefined;
    if (target && ts.isStringLiteral(target)) targets.add(target.text);
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return targets;
};

const realImports = (file: string) =>
  importTargets(file, fs.readFileSync(path.join(ROOT, file), 'utf8'));

const productionFiles = (directory: string): string[] =>
  fs.readdirSync(path.join(ROOT, directory), { withFileTypes: true }).flatMap(entry => {
    const file = `${directory}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === 'tests' ? [] : productionFiles(file);
    return /\.[jt]sx?$/.test(file) && !/\.(test|spec|stories|d)\./.test(file) ? [file] : [];
  });

const publicImportForms = [
  (target: string) => `import { x } from '${target}';`,
  (target: string) => `import '${target}';`,
  (target: string) => `export { x } from '${target}';`,
  (target: string) => `export * from '${target}';`,
  (target: string) => `import('${target}');`,
];

describe('public imports in ESLint', () => {
  it('counts actual static, type-only, re-export and dynamic imports, not comments or strings', () => {
    expect([
      ...importTargets(
        'probe.ts',
        `
      // import './comment';
      /* export * from './block-comment'; */
      const example = "import('./string')";
      import type { T } from './type';
      import './side-effect';
      export { x } from './named';
      export * from './star';
      const lazy = () => import('./dynamic');
    `
      ),
    ]).toEqual(['./type', './side-effect', './named', './star', './dynamic']);
  });

  for (const extension of ['ts', 'tsx', 'js', 'jsx']) {
    for (const [index, code] of publicImportForms.entries()) {
      it(`rejects resolved deep alias/relative imports (${extension}, form ${index})`, async () => {
        for (const feature of ['laboratory', 'census', 'clinical-documents']) {
          const module =
            feature === 'laboratory'
              ? 'hooks/useSyslabAccess'
              : feature === 'census'
                ? 'controllers/censusCmaController'
                : 'controllers/clinicalDocumentWorkspaceController';
          const target = `${feature}/${module}.ts`;
          for (const prefix of ['@/features/', '../features/']) {
            expect(
              await publicImportErrors(`src/views/Probe.${extension}`, code(`${prefix}${target}`))
            ).toHaveLength(1);
          }
        }
      });

      // Whether a shared layer may depend on a feature is check:folder-dependencies' rule
      // (checkFolderDependencies.test.ts); this rule only asks for the public surface.
      it(`leaves the direction of shared layers to the folder rule (${extension}, form ${index})`, async () => {
        for (const layer of ['components', 'hooks', 'services', 'context', 'domain']) {
          expect(
            await publicImportErrors(
              `src/${layer}/Probe.${extension}`,
              code('@/features/census/public')
            )
          ).toEqual([]);
          expect(
            await publicImportErrors(
              `src/${layer}/Probe.${extension}`,
              code('@/features/census/controllers/censusCmaController')
            )
          ).toHaveLength(1);
        }
      });
    }
  }

  it('accepts public surfaces, own internals, unresolved imports and non-feature imports', async () => {
    for (const target of [
      '@/features/laboratory',
      '@/features/laboratory/public',
      '@/features/laboratory/index',
      '@/features/laboratory/census-inbox',
      '@/features/laboratory/not-a-file',
      '@/utils/rutUtils',
    ]) {
      expect(await publicImportErrors('src/views/Probe.ts', publicImportForms[0](target))).toEqual(
        []
      );
    }
    expect(
      await publicImportErrors(
        'src/features/laboratory/Probe.ts',
        publicImportForms[0]('@/features/laboratory/hooks/useSyslabAccess')
      )
    ).toEqual([]);
  });

  it('distinguishes synthetic features sharing a prefix while allowing own internals', async () => {
    const target = '@/features/n5-probe/internal';
    const resolved = path.join(ROOT, 'src/features/n5-probe/internal.ts');
    const exists = fs.existsSync.bind(fs);
    const stat = fs.statSync.bind(fs);
    const fileStat = stat(path.join(ROOT, 'eslint.config.js'));
    vi.spyOn(fs, 'existsSync').mockImplementation(file => file === resolved || exists(file));
    vi.spyOn(fs, 'statSync').mockImplementation(file =>
      file === resolved ? fileStat : stat(file)
    );
    try {
      for (const code of publicImportForms) {
        expect(await publicImportErrors('src/features/n5-probe/Probe.ts', code(target))).toEqual(
          []
        );
        expect(
          await publicImportErrors('src/features/n5-probe-extra/Probe.ts', code(target))
        ).toHaveLength(1);
      }
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('accepts every governed additional public module', async () => {
    const { publicModulesByFeature }: { publicModulesByFeature: Record<string, string[]> } =
      JSON.parse(
        fs.readFileSync(path.join(ROOT, 'scripts/feature-dependency-matrix.json'), 'utf8')
      );
    const consumers = productionFiles('src').map(file => ({ file, targets: realImports(file) }));
    for (const [feature, targets] of Object.entries(publicModulesByFeature))
      for (const target of targets) {
        expect(
          consumers.some(
            consumer =>
              !consumer.file.startsWith(`src/features/${feature}/`) && consumer.targets.has(target)
          ),
          `Remove unused public module authorization: ${target}`
        ).toBe(true);
        for (const code of publicImportForms)
          expect(await publicImportErrors('src/views/Probe.ts', code(target))).toEqual([]);
      }
  });

  it('keeps no feature-internal bypass on the census application facade', async () => {
    const target = '@/features/census/components/global-search/globalSearchContracts';
    expect(
      await publicImportErrors('src/application/census/public.ts', publicImportForms[0](target))
    ).toHaveLength(1);
    expect(
      await publicImportErrors('src/views/Probe.ts', publicImportForms[0](target))
    ).toHaveLength(1);
  });

  it('keeps no census shim or overlay exception', async () => {
    const target = '@/features/census/controllers/censusCmaController';
    const file = 'src/hooks/controllers/censusCmaController.ts';
    expect(await publicImportErrors(file, `export * from '${target}';`)).toHaveLength(1);
    expect(await publicImportErrors(file, `import('${target}');`)).toHaveLength(1);
    // The overlay import is a public surface; the folder rule rejects it from components below.
    for (const code of publicImportForms)
      expect(
        await publicImportErrors(
          'src/components/layout/app-content/AppContentOverlays.tsx',
          code('@/features/census/public-components')
        )
      ).toEqual([]);
  });

  it.each([
    'src/views/Probe.test.ts',
    'src/views/Probe.spec.ts',
    'src/views/Probe.stories.tsx',
    'src/views/Probe.d.ts',
    'src/tests/Probe.ts',
  ])('preserves generic exclusions %s', async file => {
    expect(
      await publicImportErrors(
        file,
        publicImportForms[0]('@/features/laboratory/hooks/useSyslabAccess')
      )
    ).toEqual([]);
  });

  it('leaves shared tests out and keeps relative public spelling restricted by the generic policy', async () => {
    expect(
      await publicImportErrors(
        'src/hooks/tests/Probe.ts',
        publicImportForms[0]('@/features/census/controllers/x')
      )
    ).toEqual([]);
    expect(
      await publicImportErrors(
        'src/hooks/Probe.ts',
        publicImportForms[0]('../features/census/public')
      )
    ).toHaveLength(1);
  });

  it('does not add require/mock restrictions', async () => {
    for (const code of [
      "require('@/features/census/public');",
      "vi.mock('@/features/census/public');",
    ])
      expect(await publicImportErrors('src/hooks/Probe.ts', code)).toEqual([]);
  });
});

// Former source-text tests, now ESLint restrictions whose message names the fix.
describe('module homes in ESLint', () => {
  const restrictions = async (file: string, code: string) => {
    const [result] = await eslint.lintText(code, { filePath: path.join(ROOT, file) });
    return result.messages
      .filter(message => /^no-restricted-(syntax|imports)$/.test(message.ruleId ?? ''))
      .map(message => message.message);
  };
  const key = 'export const k = (a: string, b: string) => `${a}__${b}`;';
  const parse = "export const p = (episodeKey: string) => episodeKey.split('__');";

  it('keeps extensionless deep feature imports behind the public surface', async () => {
    for (const target of [
      '@/features/laboratory/hooks/useSyslabAccess',
      '@/features/clinical-documents/components/ClinicalDocumentsWorkspace',
    ])
      expect(await publicImportErrors('src/views/Probe.ts', `import '${target}';`)).toHaveLength(1);
  });

  it('builds and parses episode keys only in the patient-flow resolver', async () => {
    expect(await restrictions('src/views/Probe.ts', key)).toEqual([
      expect.stringContaining('buildClinicalEpisodeKey()'),
    ]);
    expect(await restrictions('src/tests/Probe.test.ts', key)).toHaveLength(1);
    expect(await restrictions('src/features/reminders/services/reminderShared.ts', key)).toEqual(
      []
    );
    for (const code of [
      parse,
      "export const p = (x: { episodeKey: string }) => x.episodeKey.includes('__');",
    ])
      expect(await restrictions('src/views/Probe.ts', code)).toEqual([
        expect.stringContaining('parseLegacyClinicalEpisodeKey()'),
      ]);
    expect(await restrictions('src/tests/Probe.test.ts', parse)).toEqual([]);
    const home = 'src/domain/clinical-episode/clinicalEpisode.ts';
    expect(await restrictions(home, `${key}\n${parse}`)).toEqual([]);
  });

  it('keeps public entrypoints as re-exports of their focused modules', async () => {
    for (const [file, code] of [
      ['src/utils/clinicalDayUtils.ts', 'export const getShiftSchedule = () => 1;'],
      ['src/utils/clinicalDayUtils.ts', "import { isHoliday } from './chileanHolidays';"],
      ['src/components/shared/BaseModal.tsx', "import { createPortal } from 'react-dom';"],
      ['src/components/shared/BaseModal.tsx', 'export interface BaseModalProps { id: string }'],
    ])
      expect(await restrictions(file, code), `${file}: ${code}`).toHaveLength(1);
    expect(
      await restrictions('src/utils/clinicalDayUtils.ts', "export { getShiftSchedule } from './x';")
    ).toEqual([]);
  });

  it('passes on the real homes and entrypoints', async () => {
    for (const file of [
      'src/domain/clinical-episode/clinicalEpisode.ts',
      'src/features/reminders/services/reminderShared.ts',
      'src/utils/clinicalDayUtils.ts',
      'src/components/shared/BaseModal.tsx',
      'src/features/census/components/patient-row/patientRowContracts.ts',
    ])
      expect(
        await restrictions(file, fs.readFileSync(path.join(ROOT, file), 'utf8')),
        file
      ).toEqual([]);
  });
});

describe('shared layers import no feature in runtime', () => {
  const OVERLAYS = 'src/components/layout/app-content/AppContentOverlays.tsx';
  const FORMER_EXCEPTION = `
export const ReintroducedSearch = lazyWithRetry(() =>
  import('@/features/census/public-components').then(m => ({
    default: m.GlobalPatientSearchModal,
  }))
);
`;
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  const boundaryRules = async (file: string, code: string) => {
    const [result] = await eslint.lintText(code, { filePath: path.join(ROOT, file) });
    return [
      ...new Set(
        result.messages
          .filter(message => /^hhr\//.test(message.ruleId ?? '') && message.severity === 2)
          .map(message => message.ruleId)
      ),
    ];
  };

  it('keeps no folder exception list file', () => {
    expect(fs.existsSync(path.join(ROOT, 'scripts/folder-dependency-allowlist.json'))).toBe(false);
  });

  it('lints the overlays without any feature import', async () => {
    expect(
      await boundaryRules(OVERLAYS, fs.readFileSync(path.join(ROOT, OVERLAYS), 'utf8'))
    ).toEqual([]);
  });

  it('rejects the former overlay exception in the real overlays module', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'hhr-shared-layer-'));
    roots.push(root);
    const policy = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'scripts/folder-dependency-matrix.json'), 'utf8')
    );
    const files = {
      'scripts/folder-dependency-matrix.json': JSON.stringify({
        layers: policy.layers,
        dataAccess: policy.dataAccess,
      }),
      [OVERLAYS]: `${fs.readFileSync(path.join(ROOT, OVERLAYS), 'utf8')}${FORMER_EXCEPTION}`,
      'src/features/census/public-components.ts': 'export const GlobalPatientSearchModal = 1;',
    };
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), content);
    }
    const result = checkFolderDependencies(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`- ${OVERLAYS}:`);
    expect(result.stderr).toContain(
      '→ src/features/census/public-components.ts (carga diferida, «@/features/census/public-components»)'
    );
  });

  // The feature to feature rows of the former boundaries spelling table (W15-A1): ESLint still
  // owns them, in every spelling, after the boundaries plugin left.
  it.each([
    ['alias', '@/features/census/controllers/patientRowBindingsController'],
    ['alias .ts', '@/features/census/controllers/patientRowBindingsController.ts'],
    ['relativa', '../census/controllers/patientRowBindingsController'],
    ['relativa .ts', '../census/controllers/patientRowBindingsController.ts'],
    ['public surface without permission', '@/features/census/public'],
  ])('rejects a feature import the matrix does not allow (%s)', async (_spelling, target) => {
    const rules = await boundaryRules(
      'src/features/reminders/public.ts',
      `import * as probe from '${target}';\nexport const __probe = probe;\n`
    );
    expect(rules).toContain('hhr/feature-boundaries');
  });
});
