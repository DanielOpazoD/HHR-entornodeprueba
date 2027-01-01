/**
 * The offline/online split is kept by hand as lists of module paths in the chunking and precache
 * policies. A path left behind after its file moves or disappears stops matching without any
 * error, so every one must still name something that exists:
 *
 * - a string starting with `/` and a name is a fragment of a module id under `src/`: some shipped
 *   source must end with it when it names a file, or contain it when it names a folder;
 * - a string with `/node_modules/` names a package, checked against `package-lock.json` only
 *   (a sub-path inside the package is not verified);
 * - a module-level regular expression is a list written as alternatives: each alternative must
 *   match some shipped source;
 * - the online-only areas and paths that `chunkingPolicy.ts` reads from
 *   `scripts/feature-dependency-matrix.json` are checked the same way, and every area that ships
 *   source under `src/features/` must be declared there once, as online-only or as offline, so a
 *   new area cannot ship without that decision;
 * - the files of an offline area that `chunkingPolicy.ts` reads from the same declaration to fill
 *   that area's offline bundle must each be a shipped source of an offline area, and none may sit
 *   under a path the area declares online-only;
 * - the shared files that the same declaration keeps out of the offline bundles must each be a
 *   shipped source.
 *
 * Chunk names, precached public assets and the regular expressions written inline in a function
 * describe the build output or a general shape, not a source path; only a build can check them.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import ts from 'typescript';
import { isProductionFile, walkFiles } from '../lib/sourceModules.mjs';

const POLICY_FILES = ['scripts/config/chunkingPolicy.ts', 'scripts/config/pwaPrecacheGraph.ts'];
const FEATURE_MATRIX_FILE = 'scripts/feature-dependency-matrix.json';

const sourceIds = walkFiles('.', 'src', { accept: isProductionFile }).map(file => `/${file}`);
const packageIds = Object.keys(JSON.parse(fs.readFileSync('package-lock.json', 'utf8')).packages)
  .filter(Boolean)
  .map(key => `/${key}/`);

/** `a(?:b|c)d` becomes `abd` and `acd`. Any other kind of group is refused, not guessed at. */
const expandAlternatives = source => {
  let index = 0;
  const readAlternatives = () => {
    const finished = [];
    let current = [''];
    for (;;) {
      const char = source[index];
      if (char === undefined || char === ')') return [...finished, ...current];
      if (char === '|') {
        finished.push(...current);
        current = [''];
        index += 1;
      } else if (char === '(') {
        assert.ok(source.startsWith('(?:', index), `unsupported group in /${source}/`);
        index += 3;
        const inner = readAlternatives();
        index += 1;
        assert.ok(!/[?*+{]/.test(source[index] ?? ''), `quantified group in /${source}/`);
        current = current.flatMap(prefix => inner.map(alternative => prefix + alternative));
      } else {
        // An escape, a character class or a single character, taken whole.
        const [atom] = /^(?:\\.|\[(?:\\.|[^\]\\])*\]|.)/s.exec(source.slice(index));
        index += atom.length;
        current = current.map(prefix => prefix + atom);
      }
    }
  };
  const alternatives = readAlternatives();
  assert.equal(index, source.length, `unbalanced group in /${source}/`);
  return alternatives;
};

/**
 * The package a path names is the one after its last `/node_modules/`, so a nested package is
 * checked itself, not through the package that contains it. A complete name must be in the
 * lockfile exactly; an unfinished one (`/node_modules/d3-`, `/node_modules/@firebase/`) is a
 * prefix of several packages. What follows the package name is a path inside it, not verified.
 */
const packageIsAlive = (text, ids = packageIds) => {
  const marker = '/node_modules/';
  const at = text.lastIndexOf(marker) + marker.length;
  const [name] = /^(?:@[^/]+\/[^/]+|[^@/][^/]*)\//.exec(text.slice(at)) ?? [];
  return name ? ids.includes(text.slice(0, at) + name) : ids.some(id => id.startsWith(text));
};

/** Every path the policy file names, as `{ line, kind, text, alive }`. */
const readPolicyPaths = file => {
  const sourceFile = ts.createSourceFile(
    file,
    fs.readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true
  );
  const found = [];
  const add = (node, kind, text, alive) => {
    const line = sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    found.push({ line, kind, text, alive });
  };
  const visit = node => {
    if (ts.isStringLiteralLike(node)) {
      const text = node.text;
      if (text.includes('/node_modules/')) {
        add(node, 'package', text, packageIsAlive(text));
      } else if (/^\/\w/.test(text)) {
        const matches = /\.\w+$/.test(text) ? 'endsWith' : 'includes';
        add(
          node,
          'source',
          text,
          sourceIds.some(id => id[matches](text))
        );
      }
    } else if (
      node.kind === ts.SyntaxKind.RegularExpressionLiteral &&
      ts.isVariableDeclaration(node.parent) &&
      ts.isSourceFile(node.parent.parent.parent.parent)
    ) {
      const [, source, flags] = /^\/(.*)\/(\w*)$/s.exec(node.text);
      for (const alternative of expandAlternatives(source)) {
        const pattern = new RegExp(alternative, flags);
        add(
          node,
          'pattern',
          `${node.parent.name.getText()}: ${alternative}`,
          sourceIds.some(id => pattern.test(id))
        );
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
};

/**
 * What is wrong with the offline declaration of the areas: `onlineOnlyFeatures` lists the areas
 * that need the network, `onlineOnlyPathsByOfflineFeature` the offline ones, each with the paths
 * inside it (a folder ending in `/`, or the start of a file name) that need the network, and
 * `offlineBundleFilesByOfflineFeature` the files of an offline area (whole paths, with extension)
 * that travel together in its precached offline bundle. `sharedFilesOutsideOfflineBundles` names
 * files outside the areas, by their whole path from the repository root.
 */
const areaDeclarationProblems = (matrix, ids) => {
  const areas = [...new Set(ids.map(id => /^\/src\/features\/([^/]+)\//.exec(id)?.[1]))].filter(
    Boolean
  );
  const offline = Object.entries(matrix.onlineOnlyPathsByOfflineFeature);
  const declared = [...matrix.onlineOnlyFeatures, ...offline.map(([area]) => area)];
  const bundleFileProblem = (area, file) => {
    const onlineOnlyPaths = matrix.onlineOnlyPathsByOfflineFeature[area];
    if (!onlineOnlyPaths) return 'offline bundle file of an area not declared offline';
    if (!ids.includes(`/src/features/${area}/${file}`)) return 'is not a shipped source';
    if (onlineOnlyPaths.some(path => file.startsWith(path))) {
      return 'offline bundle file under an online-only path';
    }
    return undefined;
  };
  return [
    ...areas
      .filter(area => !declared.includes(area))
      .map(area => `${area}: not declared as online-only or offline`),
    ...declared
      .filter((area, index) => declared.indexOf(area) !== index)
      .map(area => `${area}: declared more than once`),
    ...declared
      .filter(area => !areas.includes(area))
      .map(area => `${area}: no shipped source under src/features/`),
    ...offline.flatMap(([area, paths]) =>
      paths
        .filter(path => !ids.some(id => id.includes(`/src/features/${area}/${path}`)))
        .map(path => `${area}/${path}: matches no shipped source`)
    ),
    ...Object.entries(matrix.offlineBundleFilesByOfflineFeature).flatMap(([area, files]) =>
      files.flatMap(file => {
        const problem = bundleFileProblem(area, file);
        return problem ? [`${area}/${file}: ${problem}`] : [];
      })
    ),
    ...matrix.sharedFilesOutsideOfflineBundles
      .filter(file => !ids.includes(`/${file}`))
      .map(file => `${file}: is not a shipped source`),
  ];
};

describe('chunking and precache policy paths', () => {
  it('expands nested alternatives and refuses groups it cannot expand', () => {
    assert.deepEqual(expandAlternatives('\\/a\\/(?:b|c(?:d|e)\\.ts)$|f[|)\\]]|\\|'), [
      '\\/a\\/b$',
      '\\/a\\/cd\\.ts$',
      '\\/a\\/ce\\.ts$',
      'f[|)\\]]',
      '\\|',
    ]);
    assert.throws(() => expandAlternatives('a(b|c)'), /unsupported group/);
    assert.throws(() => expandAlternatives('a(?:b|c)?'), /quantified group/);
    assert.throws(() => expandAlternatives('a(?:b|c'), /unbalanced group/);
  });

  it('checks a nested package itself, not the package that contains it', () => {
    const ids = ['/node_modules/pdf-lib/', '/node_modules/pdf-lib/node_modules/pako/'];
    assert.equal(packageIsAlive('/node_modules/pdf-lib/node_modules/pako/', ids), true);
    assert.equal(packageIsAlive('/node_modules/pdf-lib/node_modules/pakoo/', ids), false);
    assert.equal(packageIsAlive('/node_modules/pdf-lib/cjs/index.js', ids), true);
    assert.equal(packageIsAlive('/node_modules/pdf-', ids), true);
    assert.equal(packageIsAlive('/node_modules/pdf-lib-extra/', ids), false);
    assert.equal(packageIsAlive('/node_modules/@pdf-lib/', ['/node_modules/@pdf-lib/upng/']), true);
    assert.equal(
      packageIsAlive('/node_modules/@pdf-lib/fontkit/', ['/node_modules/@pdf-lib/upng/']),
      false
    );
  });

  it('reports an area left undeclared, declared twice or gone, and a dead online-only path', () => {
    const matrix = {
      onlineOnlyFeatures: ['admin', 'census', 'gone'],
      onlineOnlyPathsByOfflineFeature: { census: ['components/explorer/', 'components/Dead'] },
      offlineBundleFilesByOfflineFeature: {},
      sharedFilesOutsideOfflineBundles: ['src/App.tsx', 'src/utils/gone.ts'],
    };
    const ids = [
      '/src/App.tsx',
      '/src/features/admin/index.ts',
      '/src/features/census/components/explorer/Panel.tsx',
      '/src/features/handoff/index.ts',
    ];
    assert.deepEqual(areaDeclarationProblems(matrix, ids), [
      'handoff: not declared as online-only or offline',
      'census: declared more than once',
      'gone: no shipped source under src/features/',
      'census/components/Dead: matches no shipped source',
      'src/utils/gone.ts: is not a shipped source',
    ]);
  });

  it('reports an offline bundle file that is gone, online-only or outside an offline area', () => {
    const matrix = {
      onlineOnlyFeatures: ['admin'],
      onlineOnlyPathsByOfflineFeature: { library: ['tools/Form', 'tools/pharmacy/'] },
      offlineBundleFilesByOfflineFeature: {
        library: [
          'tools/Frame.tsx',
          'tools/Frame',
          'tools/Gone.tsx',
          'tools/FormTool.tsx',
          'tools/pharmacy/Act.tsx',
        ],
        admin: ['index.ts'],
        nowhere: ['index.ts'],
      },
      sharedFilesOutsideOfflineBundles: [],
    };
    const ids = [
      '/src/features/admin/index.ts',
      '/src/features/library/tools/Frame.tsx',
      '/src/features/library/tools/FormTool.tsx',
      '/src/features/library/tools/pharmacy/Act.tsx',
      '/src/services/library/tools/Gone.tsx',
    ];
    assert.deepEqual(areaDeclarationProblems(matrix, ids), [
      'library/tools/Frame: is not a shipped source',
      'library/tools/Gone.tsx: is not a shipped source',
      'library/tools/FormTool.tsx: offline bundle file under an online-only path',
      'library/tools/pharmacy/Act.tsx: offline bundle file under an online-only path',
      'admin/index.ts: offline bundle file of an area not declared offline',
      'nowhere/index.ts: offline bundle file of an area not declared offline',
    ]);
  });

  it(`${FEATURE_MATRIX_FILE} declares every area of src/features as online-only or offline, with paths that exist`, () => {
    assert.deepEqual(
      areaDeclarationProblems(JSON.parse(fs.readFileSync(FEATURE_MATRIX_FILE, 'utf8')), sourceIds),
      [],
      'List each area once: in onlineOnlyFeatures if it needs the network, or as a key of onlineOnlyPathsByOfflineFeature with the paths inside it that do. A file in offlineBundleFilesByOfflineFeature must exist in an offline area, outside its online-only paths; one in sharedFilesOutsideOfflineBundles must exist under src/. Remove what no longer exists.'
    );
  });

  for (const file of POLICY_FILES) {
    it(`${file} names only sources and packages that exist`, () => {
      const paths = readPolicyPaths(file);
      assert.ok(
        paths.some(entry => entry.kind === 'source'),
        `${file}: no source paths were read`
      );
      const dead = paths
        .filter(entry => !entry.alive)
        .map(entry => `${file}:${entry.line} (${entry.kind}) ${entry.text}`);
      assert.deepEqual(
        dead,
        [],
        'These paths match nothing in the repository. Remove them, or point them at the file that replaced them.'
      );
    });
  }
});
