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
 *   match some shipped source.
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
