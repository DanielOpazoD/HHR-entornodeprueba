/**
 * Listing and resolving the app's source modules, shared by the checks that read the import
 * graph. Paths are POSIX and relative to the repository root.
 */

import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

export const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.mts', '.cts'];

export const toPosix = value => value.split(path.sep).join('/');

/** Code that ships: not a test, a story or an ambient type declaration. */
export const isProductionFile = relativePath =>
  !relativePath.startsWith('src/tests/') &&
  !/\.(?:test|spec|stories)\./.test(relativePath) &&
  !/\.d\.[cm]?ts$/.test(relativePath);

export const walkFiles = (
  root,
  relativePathOrDir,
  { accept = () => true, skipHidden = false, skipNodeModules = false } = {}
) => {
  const absolutePath = path.join(root, relativePathOrDir);
  if (!fs.existsSync(absolutePath)) return [];
  if (fs.statSync(absolutePath).isFile()) {
    const normalized = toPosix(relativePathOrDir);
    return accept(normalized) ? [normalized] : [];
  }
  const files = [];
  for (const entry of fs.readdirSync(absolutePath, { withFileTypes: true })) {
    if (skipNodeModules && entry.name === 'node_modules') continue;
    if (skipHidden && entry.name.startsWith('.')) continue;
    const relativePath = toPosix(path.join(relativePathOrDir, entry.name));
    if (entry.isDirectory()) {
      files.push(...walkFiles(root, relativePath, { accept, skipHidden, skipNodeModules }));
    } else if (entry.isFile() && accept(relativePath)) {
      files.push(relativePath);
    }
  }
  return files;
};

export const listProductionSources = (root, relativeDir) =>
  walkFiles(root, relativeDir, {
    accept: relativePath =>
      SOURCE_EXTENSIONS.includes(path.extname(relativePath)) && isProductionFile(relativePath),
  });

/** TypeScript sources Vite serves for a `.js`-style specifier, as `./x.js` → `./x.ts`. */
const TS_FOR_JS = [
  [/\.js$/, ['.ts', '.tsx']],
  [/\.jsx$/, ['.tsx']],
  [/\.mjs$/, ['.mts']],
  [/\.cjs$/, ['.cts']],
];

/**
 * The listed file a specifier points at, resolved as Vite does, or null for packages and files
 * outside the list: `@/` is `src/`, a leading `/` is the repository root (`/src/x.ts`), and
 * `./x.js` may be `./x.ts` (`.mjs` → `.mts`, `.cjs` → `.cts`). A specifier with a Vite query is
 * not a module import and resolves to null; `readClassifiedReferences` turns `?worker` into one.
 */
export const resolveSpecifier = (fromFile, bare, files) => {
  if (bare.includes('?')) return null;
  let base;
  if (bare.startsWith('@/')) base = `src/${bare.slice(2)}`;
  else if (bare.startsWith('.')) base = toPosix(path.join(path.dirname(fromFile), bare));
  else if (bare.startsWith('/')) base = toPosix(path.posix.normalize(bare.slice(1)));
  else return null;
  const candidates = [
    base,
    ...TS_FOR_JS.flatMap(([pattern, extensions]) =>
      pattern.test(base) ? extensions.map(extension => base.replace(pattern, extension)) : []
    ),
    ...SOURCE_EXTENSIONS.map(extension => `${base}${extension}`),
    ...SOURCE_EXTENSIONS.map(extension => `${base}/index${extension}`),
  ];
  return candidates.find(candidate => files.has(candidate)) ?? null;
};

export const parseSourceFile = (fileName, source, setParentNodes = false) =>
  ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    setParentNodes,
    /x$/.test(fileName) ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );

export const unwrapExpression = node => {
  let current = node;
  while (
    current &&
    (ts.isParenthesizedExpression(current) ||
      ts.isNonNullExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isTypeAssertionExpression(current) ||
      ts.isSatisfiesExpression(current))
  ) {
    current = current.expression;
  }
  return current;
};

/**
 * Shared file-walk, text, and classified-reference cache for multi-pass static checks running in
 * the same process. AST trees are intentionally NOT retained across files to avoid heap/GC bloat.
 */
export const createSourceCache = root => {
  const texts = new Map();
  const productionLists = new Map();
  const references = new Map();

  const readText = relativePath => {
    let text = texts.get(relativePath);
    if (text === undefined) {
      text = fs.readFileSync(path.join(root, relativePath), 'utf8');
      texts.set(relativePath, text);
    }
    return text;
  };

  const listProduction = relativeDir => {
    let files = productionLists.get(relativeDir);
    if (files === undefined) {
      files = listProductionSources(root, relativeDir);
      productionLists.set(relativeDir, files);
    }
    return files;
  };

  const getClassifiedReferences = (relativePath, preParsedTree) => {
    let refs = references.get(relativePath);
    if (refs === undefined) {
      refs = readClassifiedReferences(relativePath, readText(relativePath), preParsedTree);
      references.set(relativePath, refs);
    }
    return refs;
  };

  return { readText, listProduction, getClassifiedReferences };
};

const WORKER_QUERY = /^(?:worker|sharedworker)(?:&|$)/;

const isTypeOnlyImport = clause => {
  if (!clause) return false; // `import 'x'` runs the module.
  if (clause.isTypeOnly) return true;
  if (clause.name || !clause.namedBindings || ts.isNamespaceImport(clause.namedBindings))
    return false;
  const { elements } = clause.namedBindings;
  return elements.length > 0 && elements.every(element => element.isTypeOnly);
};

const isTypeOnlyExport = node =>
  node.isTypeOnly ||
  Boolean(
    node.exportClause &&
    ts.isNamedExports(node.exportClause) &&
    node.exportClause.elements.length > 0 &&
    node.exportClause.elements.every(element => element.isTypeOnly)
  );

const isImportMetaUrl = node =>
  ts.isPropertyAccessExpression(node) &&
  ts.isMetaProperty(node.expression) &&
  node.expression.keywordToken === ts.SyntaxKind.ImportKeyword &&
  node.name.text === 'url';

/**
 * Every literal module reference of a source file, with what it costs at runtime:
 * - `type`: erased when compiling (`import type`, `export type`, every named specifier marked
 *   `type`, or `import('x').T` in a type position);
 * - `value`: evaluated when the importing module loads (imports, side-effect imports, re-exports);
 * - `deferred`: loaded later, by `import('x')`, by `new URL('x', import.meta.url)` (how Vite is
 *   told about a worker), or by `import W from 'x?worker'` (also `?sharedworker`).
 * Imports with `?raw`, `?url` or `?inline` bring a file as text or a URL, not as code, and are not
 * references. Comments, strings and non-literal specifiers are not references either.
 */
export const readClassifiedReferences = (fileName, source, preParsedTree) => {
  const tree = preParsedTree ?? parseSourceFile(fileName, source, false);
  const references = [];
  const add = (literal, kind) => {
    const [specifier, query] = literal.text.split('?');
    // `?raw`, `?url` and `?inline` bring a file as text or a URL: no code of it runs.
    if (query !== undefined && !WORKER_QUERY.test(query)) return;
    references.push({
      specifier,
      kind: query !== undefined && kind !== 'type' ? 'deferred' : kind,
      line: tree.getLineAndCharacterOfPosition(literal.getStart(tree)).line + 1,
    });
  };
  const visit = node => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      add(node.moduleSpecifier, isTypeOnlyImport(node.importClause) ? 'type' : 'value');
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      add(node.moduleSpecifier, isTypeOnlyExport(node) ? 'type' : 'value');
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      add(node.moduleReference.expression, node.isTypeOnly ? 'type' : 'value');
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      add(node.arguments[0], 'deferred');
    } else if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'require' &&
      node.arguments.length === 1 &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      add(node.arguments[0], 'value');
    } else if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'URL' &&
      node.arguments?.length === 2 &&
      ts.isStringLiteralLike(node.arguments[0]) &&
      isImportMetaUrl(node.arguments[1])
    ) {
      add(node.arguments[0], 'deferred');
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      add(node.argument.literal, 'type');
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return references;
};

const GLOBAL_OBJECTS = new Set(['window', 'globalThis', 'self']);

const insideType = node => {
  for (let current = node.parent; current; current = current.parent) {
    if (ts.isTypeNode(current)) return true;
    if (ts.isStatement(current) || ts.isSourceFile(current)) return false;
  }
  return false;
};

/** `x.name` or `x['name']`, as the accessed name, or null. */
const accessedName = node =>
  ts.isPropertyAccessExpression(node)
    ? node.name.text
    : ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)
      ? node.argumentExpression.text
      : null;

const collectBindingNames = (nameNode, target) => {
  if (!nameNode) return;
  if (ts.isIdentifier(nameNode)) {
    target.add(nameNode.text);
  } else if (ts.isObjectBindingPattern(nameNode) || ts.isArrayBindingPattern(nameNode)) {
    for (const element of nameNode.elements) {
      if (ts.isBindingElement(element)) collectBindingNames(element.name, target);
    }
  }
};

const collectHoistedVarNames = (node, target) => {
  const visit = current => {
    if (
      ts.isFunctionDeclaration(current) ||
      ts.isFunctionExpression(current) ||
      ts.isArrowFunction(current) ||
      ts.isMethodDeclaration(current) ||
      ts.isGetAccessorDeclaration(current) ||
      ts.isSetAccessorDeclaration(current) ||
      ts.isConstructorDeclaration(current) ||
      ts.isClassDeclaration(current) ||
      ts.isClassExpression(current)
    ) {
      return;
    }
    if (
      ts.isVariableDeclarationList(current) &&
      !(current.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const))
    ) {
      for (const decl of current.declarations) collectBindingNames(decl.name, target);
    }
    ts.forEachChild(current, visit);
  };
  ts.forEachChild(node, visit);
};

const collectDirectBlockDeclarations = (statements, target) => {
  for (const stmt of statements) {
    if (ts.isVariableStatement(stmt)) {
      if (stmt.declarationList.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) {
        for (const decl of stmt.declarationList.declarations) {
          collectBindingNames(decl.name, target);
        }
      }
    } else if (
      (ts.isFunctionDeclaration(stmt) ||
        ts.isClassDeclaration(stmt) ||
        ts.isEnumDeclaration(stmt)) &&
      stmt.name
    ) {
      target.add(stmt.name.text);
    } else if (ts.isImportDeclaration(stmt) && stmt.importClause) {
      if (stmt.importClause.name) target.add(stmt.importClause.name.text);
      const bindings = stmt.importClause.namedBindings;
      if (bindings) {
        if (ts.isNamespaceImport(bindings)) target.add(bindings.name.text);
        else if (ts.isNamedImports(bindings)) {
          for (const element of bindings.elements) target.add(element.name.text);
        }
      }
    } else if (ts.isImportEqualsDeclaration(stmt) && stmt.name) {
      target.add(stmt.name.text);
    }
  }
};

const isDeclarationOrNonValueIdentifier = node => {
  const parent = node.parent;
  if (!parent) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return true;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return true;
  if (ts.isBindingElement(parent) && (parent.propertyName === node || parent.name === node))
    return true;
  if (
    (ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isFunctionExpression(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isClassExpression(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isEnumDeclaration(parent) ||
      ts.isEnumMember(parent) ||
      ts.isImportClause(parent) ||
      ts.isNamespaceImport(parent) ||
      ts.isImportEqualsDeclaration(parent)) &&
    parent.name === node
  ) {
    return true;
  }
  if (ts.isImportSpecifier(parent)) return true;
  if (ts.isExportSpecifier(parent) && parent.name === node && parent.propertyName) return true;
  if (
    (ts.isLabeledStatement(parent) || ts.isBreakOrContinueStatement(parent)) &&
    parent.label === node
  ) {
    return true;
  }
  if (ts.isJsxAttribute(parent) && parent.name === node) return true;
  return false;
};

/**
 * Returns the subset of `globals` used as browser globals in a single lexical-scope AST walk:
 * free identifiers (`indexedDB.open()`) or members of `window`, `globalThis`, or `self`
 * (`window.indexedDB`, `window['indexedDB']`). Property names, types and bindings in scope
 * shadowing the name are excluded; bindings in sibling functions do not hide outer global uses.
 */
export const findUsedGlobals = (fileName, source, globals, preParsedTree) => {
  const candidates = globals.filter(name => source.includes(name));
  if (candidates.length === 0) return new Set();
  const candidateSet = new Set(candidates);
  const tree = preParsedTree ?? parseSourceFile(fileName, source, true);
  const scopes = [];
  const found = new Set();

  const isBound = name => scopes.some(scope => scope.has(name));

  const withScope = (scope, fn) => {
    scopes.push(scope);
    try {
      fn();
    } finally {
      scopes.pop();
    }
  };

  const visit = node => {
    if (found.size === candidateSet.size) return;
    if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isTypeNode(node)) {
      return;
    }

    if (ts.isSourceFile(node)) {
      const scope = new Set();
      collectDirectBlockDeclarations(node.statements, scope);
      collectHoistedVarNames(node, scope);
      withScope(scope, () => ts.forEachChild(node, visit));
      return;
    }

    if (
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node) ||
      ts.isConstructorDeclaration(node)
    ) {
      const scope = new Set();
      if (ts.isFunctionExpression(node) && node.name) scope.add(node.name.text);
      withScope(scope, () => {
        for (const param of node.parameters) {
          if (param.initializer) visit(param.initializer);
          collectBindingNames(param.name, scope);
        }
        if (node.body) {
          if (ts.isBlock(node.body)) {
            collectDirectBlockDeclarations(node.body.statements, scope);
            collectHoistedVarNames(node.body, scope);
            ts.forEachChild(node.body, visit);
          } else {
            visit(node.body);
          }
        }
      });
      return;
    }

    if (ts.isBlock(node) || ts.isModuleBlock(node)) {
      const scope = new Set();
      collectDirectBlockDeclarations(node.statements, scope);
      withScope(scope, () => ts.forEachChild(node, visit));
      return;
    }

    if (ts.isCaseBlock(node)) {
      const scope = new Set();
      for (const clause of node.clauses) collectDirectBlockDeclarations(clause.statements, scope);
      withScope(scope, () => ts.forEachChild(node, visit));
      return;
    }

    if (ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node)) {
      const scope = new Set();
      if (
        node.initializer &&
        ts.isVariableDeclarationList(node.initializer) &&
        node.initializer.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)
      ) {
        for (const decl of node.initializer.declarations) collectBindingNames(decl.name, scope);
      }
      withScope(scope, () => ts.forEachChild(node, visit));
      return;
    }

    if (ts.isCatchClause(node)) {
      const scope = new Set();
      if (node.variableDeclaration) collectBindingNames(node.variableDeclaration.name, scope);
      withScope(scope, () => ts.forEachChild(node, visit));
      return;
    }

    const member = accessedName(node);
    if (
      member &&
      candidateSet.has(member) &&
      ts.isIdentifier(node.expression) &&
      GLOBAL_OBJECTS.has(node.expression.text) &&
      !isBound(node.expression.text)
    ) {
      found.add(member);
      // Do not return early: `window.localStorage` also references `window` if both are checked.
    }

    if (
      ts.isIdentifier(node) &&
      candidateSet.has(node.text) &&
      !isDeclarationOrNonValueIdentifier(node) &&
      !insideType(node) &&
      !isBound(node.text)
    ) {
      found.add(node.text);
    }

    ts.forEachChild(node, visit);
  };

  visit(tree);
  return found;
};

export const usesGlobal = (fileName, source, globals, preParsedTree) =>
  findUsedGlobals(fileName, source, globals, preParsedTree).size > 0;
