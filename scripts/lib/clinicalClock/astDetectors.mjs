import ts from 'typescript';
import { parseSourceFile, unwrapExpression } from '../sourceModules.mjs';

export const lineOf = (source, index) => source.slice(0, index).split('\n').length;

const HAS_INSTANT_SLICE_CANDIDATE =
  /\.(?:slice|substring|substr)\s*\(\s*0\s*,\s*10\s*\)|\.split\s*\(\s*['"]T['"]\s*\)/;

// Follow syntax and local aliases so assertions, fallbacks and arbitrary alias names cannot
// conceal an instant. Explicit UTC calendar arithmetic stays calendar; ambiguous fields need a local reason.
export const instantCalendarSliceLines = (source, relativePath, getTree) => {
  if (!HAS_INSTANT_SLICE_CANDIDATE.test(source)) return [];
  const tree = getTree ? getTree() : parseSourceFile(relativePath, source, true);
  const scopes = new Map();
  const isScope = node => ts.isSourceFile(node) || ts.isBlock(node) || ts.isFunctionLike(node);
  const scopeOf = node => {
    for (let current = node.parent; current; current = current.parent) {
      if (isScope(current)) return current;
    }
    return tree;
  };
  const collect = node => {
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node)) && ts.isIdentifier(node.name)) {
      const scope = scopeOf(node);
      if (!scopes.has(scope)) scopes.set(scope, new Map());
      scopes.get(scope).set(node.name.text, node.initializer);
    }
    ts.forEachChild(node, collect);
  };
  collect(tree);

  const initializerOf = node => {
    for (let scope = scopeOf(node); scope; scope = scope.parent && scopeOf(scope)) {
      if (scopes.get(scope)?.has(node.text)) return scopes.get(scope).get(node.text);
    }
  };
  const isCalendar = (node, seen = new Set()) => {
    const expr = unwrapExpression(node);
    if (!expr || seen.has(expr)) return false;
    seen.add(expr);
    if (ts.isIdentifier(expr)) return isCalendar(initializerOf(expr), seen);
    if (ts.isStringLiteralLike(expr) || ts.isTemplateExpression(expr)) {
      return /T(?:00|12):00:00(?:\.000)?Z$/.test(
        ts.isStringLiteralLike(expr) ? expr.text : (expr.templateSpans.at(-1)?.literal.text ?? '')
      );
    }
    if (
      ts.isNewExpression(expr) &&
      ts.isIdentifier(expr.expression) &&
      expr.expression.text === 'Date'
    ) {
      return expr.arguments?.length === 1 && isCalendar(expr.arguments[0], seen);
    }
    if (ts.isCallExpression(expr)) {
      if (ts.isIdentifier(expr.expression))
        return ['parseCalendarDateUtcNoon', 'calendarDayAtUtcNoon'].includes(expr.expression.text);
      if (ts.isPropertyAccessExpression(expr.expression)) {
        const { expression, name } = expr.expression;
        if (ts.isIdentifier(expression) && expression.text === 'Date') {
          return (
            (name.text === 'UTC' &&
              expr.arguments.length >= 3 &&
              expr.arguments
                .slice(3)
                .every(
                  (arg, index) =>
                    arg.getText(tree) === '0' || (index === 0 && arg.getText(tree) === '12')
                )) ||
            (name.text === 'parse' && isCalendar(expr.arguments[0], seen))
          );
        }
        if (name.text === 'getTime') return isCalendar(expression, seen);
      }
    }
    if (
      ts.isBinaryExpression(expr) &&
      [ts.SyntaxKind.PlusToken, ts.SyntaxKind.MinusToken].includes(expr.operatorToken.kind)
    ) {
      return isCalendar(expr.left, seen) || isCalendar(expr.right, seen);
    }
    return false;
  };

  const instantName = /(?:At|[tT]imestamp|lastUpdated|isoNow)$/;
  const isInstant = (node, seen = new Set()) => {
    const expr = unwrapExpression(node);
    if (!expr || seen.has(expr)) return false;
    seen.add(expr);
    if (ts.isIdentifier(expr)) {
      if (instantName.test(expr.text)) return true;
      return isInstant(initializerOf(expr), seen);
    }
    if (ts.isPropertyAccessExpression(expr)) return instantName.test(expr.name.text);
    if (ts.isElementAccessExpression(expr) && ts.isStringLiteral(expr.argumentExpression)) {
      return instantName.test(expr.argumentExpression.text);
    }
    if (ts.isCallExpression(expr) && ts.isPropertyAccessExpression(expr.expression)) {
      return (
        ['toISOString', 'toJSON'].includes(expr.expression.name.text) &&
        !isCalendar(expr.expression.expression)
      );
    }
    if (ts.isBinaryExpression(expr))
      return isInstant(expr.left, seen) || isInstant(expr.right, seen);
    if (ts.isConditionalExpression(expr))
      return isInstant(expr.whenTrue, seen) || isInstant(expr.whenFalse, seen);
    return false;
  };

  const lines = new Set();
  const sourceLines = source.split('\n');
  const visit = node => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const { name, expression: receiver } = node.expression;
      const args = node.arguments;
      const isSlice =
        ['slice', 'substring', 'substr'].includes(name.text) &&
        args.length === 2 &&
        args[0].getText(tree) === '0' &&
        args[1].getText(tree) === '10';
      const isSplit =
        name.text === 'split' &&
        args.length === 1 &&
        ts.isStringLiteral(args[0]) &&
        args[0].text === 'T' &&
        ts.isElementAccessExpression(node.parent) &&
        node.parent.argumentExpression.getText(tree) === '0';
      if ((isSlice || isSplit) && isInstant(receiver)) {
        const line = lineOf(source, node.expression.name.getStart(tree));
        if (
          !/^\s*\/\/ clinical-clock-allow instant-calendar-slice:\s*\S.*$/.test(
            sourceLines[line - 2] ?? ''
          )
        ) {
          lines.add(line);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return [...lines];
};

const DEVICE_WALL_CLOCK = /T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/;
const INSTANT_OPERATORS = new Set(
  ['Minus', 'Plus', 'LessThan', 'LessThanEquals', 'GreaterThan', 'GreaterThanEquals'].map(
    name => ts.SyntaxKind[`${name}Token`]
  )
);

// A zone-less wall-clock time read as an instant: an operand of arithmetic or a comparison,
// directly, through `.getTime()`/`.valueOf()` or through a local. Reading it back with local
// getters is calendar.
export const deviceWallClockInstantLines = (source, relativePath, getTree) => {
  if (!source.includes('Date') || !/T\d{2}:\d{2}/.test(source)) return [];
  const tree = getTree ? getTree() : parseSourceFile(relativePath, source, true);
  const initializers = new Map();
  const lines = new Set();
  // The text a string ends with: a literal, the tail of a template or of a concatenation.
  const endText = node =>
    ts.isStringLiteralLike(node)
      ? node.text
      : ts.isTemplateExpression(node)
        ? node.templateSpans.at(-1).literal.text
        : ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken
          ? endText(node.right)
          : '';
  const readsDeviceWallClock = (node, seen = new Set()) => {
    const expr = unwrapExpression(node);
    if (!expr || seen.has(expr)) return false;
    seen.add(expr);
    if (ts.isIdentifier(expr)) return readsDeviceWallClock(initializers.get(expr.text), seen);
    const callee = expr.expression?.getText(tree);
    if (
      (ts.isNewExpression(expr) && callee === 'Date') ||
      (ts.isCallExpression(expr) && callee === 'Date.parse')
    ) {
      return expr.arguments?.length === 1 && DEVICE_WALL_CLOCK.test(endText(expr.arguments[0]));
    }
    return (
      ts.isCallExpression(expr) &&
      ts.isPropertyAccessExpression(expr.expression) &&
      ['getTime', 'valueOf'].includes(expr.expression.name.text) &&
      readsDeviceWallClock(expr.expression.expression, seen)
    );
  };
  const visit = node => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name))
      initializers.set(node.name.text, node.initializer);
    if (
      ts.isBinaryExpression(node) &&
      INSTANT_OPERATORS.has(node.operatorToken.kind) &&
      (readsDeviceWallClock(node.left) || readsDeviceWallClock(node.right))
    )
      lines.add(lineOf(source, node.getStart(tree)));
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return [...lines];
};

const HAS_RAW_OFFSET_CLOCK_CANDIDATE =
  /\.(?:slice|substring|substr)\s*\(\s*11\b|\.split\s*\(\s*['"]T['"]\s*\)|\\d\{(?:1,2|2)\}[^\n]*:[^\n]*\\d\{2\}/;

// Raw ISO clock extraction can preserve a mainland offset's digits instead of converting them.
// This bounded syntax check does not infer external timestamp contracts: local reports need a reason.
export const rawOffsetClockLines = (source, relativePath) => {
  if (!HAS_RAW_OFFSET_CLOCK_CANDIDATE.test(source)) return [];
  // Fresh SourceFile because ts.createProgram below binds symbols onto the tree.
  const tree = parseSourceFile(relativePath, source, true);
  const lines = new Set();
  const sourceLines = source.split('\n');
  // Bind this file only: the compiler handles lexical shadowing, loops and destructuring.
  // No dependencies or lib files are read, and only immutable simple bindings are trusted.
  const host = {
    getSourceFile: file => (file === relativePath ? tree : undefined),
    getDefaultLibFileName: () => '',
    writeFile() {},
    getCurrentDirectory: () => '',
    getDirectories: () => [],
    fileExists: file => file === relativePath,
    readFile: () => source,
    useCaseSensitiveFileNames: () => true,
    getCanonicalFileName: file => file,
    getNewLine: () => '\n',
  };
  const checker = ts
    .createProgram(
      [relativePath],
      {
        noResolve: true,
        noLib: true,
        allowJs: true,
      },
      host
    )
    .getTypeChecker();
  const converted = (node, seen = new Set()) => {
    const expr = unwrapExpression(node);
    if (!expr || seen.has(expr)) return false;
    seen.add(expr);
    if (ts.isIdentifier(expr)) {
      const declaration = checker.getSymbolAtLocation(expr)?.valueDeclaration;
      if (expr.text === 'undefined' && !declaration) return true;
      return Boolean(
        declaration &&
        ts.isVariableDeclaration(declaration) &&
        ts.isIdentifier(declaration.name) &&
        ts.isVariableDeclarationList(declaration.parent) &&
        (declaration.parent.flags & ts.NodeFlags.Const) !== 0 &&
        converted(declaration.initializer, seen)
      );
    }
    if (
      expr.kind === ts.SyntaxKind.NullKeyword ||
      (ts.isStringLiteralLike(expr) && expr.text === '')
    )
      return true;
    if (ts.isConditionalExpression(expr))
      return converted(expr.whenTrue, new Set(seen)) && converted(expr.whenFalse, new Set(seen));
    if (ts.isCallExpression(expr)) {
      if (
        ts.isIdentifier(expr.expression) &&
        [
          'encounterWallClockInRapaNui',
          'absoluteInstantInRapaNui',
          'buildSortableLocalTimestamp',
        ].includes(expr.expression.text)
      )
        return true;
      if (
        ts.isPropertyAccessExpression(expr.expression) &&
        expr.expression.name.text === 'format'
      ) {
        const formatter = expr.expression.expression;
        if (
          !ts.isNewExpression(formatter) ||
          formatter.expression.getText(tree) !== 'Intl.DateTimeFormat'
        )
          return false;
        const options = formatter.arguments?.[1];
        if (!options || !ts.isObjectLiteralExpression(options)) return false;
        // The last explicit timezone must win; a later spread/computed key may override it.
        for (const property of [...options.properties].reverse()) {
          if (
            ts.isSpreadAssignment(property) ||
            (property.name && ts.isComputedPropertyName(property.name))
          )
            return false;
          const name = property.name;
          if (
            name &&
            (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) &&
            name.text === 'timeZone'
          ) {
            if (!ts.isPropertyAssignment(property)) return false;
            const zone = property.initializer;
            return (
              (ts.isStringLiteralLike(zone) && zone.text === 'Pacific/Easter') ||
              (ts.isIdentifier(zone) && zone.text === 'CLINICAL_TIME_ZONE')
            );
          }
        }
        return false;
      }
    }
    return false;
  };
  const report = node => {
    const site = ts.isVariableDeclaration(node.parent) ? node.parent : node;
    const line = lineOf(source, site.getStart(tree));
    if (
      !/^\s*\/\/ clinical-clock-allow raw-offset-clock:\s*\S.*$/.test(sourceLines[line - 2] ?? '')
    )
      lines.add(line);
  };
  const visit = node => {
    if (ts.isRegularExpressionLiteral(node)) {
      const literal = node.text;
      // ISO/ISO-like time captures, not DMY report parsing or unrelated regular expressions.
      const call = ts.isPropertyAccessExpression(node.parent) ? node.parent.parent : node.parent;
      const extracts =
        ts.isCallExpression(call) &&
        ts.isPropertyAccessExpression(call.expression) &&
        ['match', 'exec'].includes(call.expression.name.text);
      if (extracts && literal.includes('T') && /\\d\{(?:1,2|2)\}.*:.*\\d\{2\}/.test(literal)) {
        const slash = literal.lastIndexOf('/');
        const regex = new RegExp(
          literal.slice(1, slash),
          literal.slice(slash + 1).replace(/[gy]/g, '')
        );
        const acceptsOffset = ['T', ' '].some(separator =>
          ['Z', '-03:00', '+03:00', '-0300', '+0300'].some(offset =>
            ['03:04', '03:04:05', '03:04:05.123'].some(clock =>
              regex.test(`2026-11-01${separator}${clock}${offset}`)
            )
          )
        );
        const input =
          call.expression.name.text === 'match' ? call.expression.expression : call.arguments[0];
        if (acceptsOffset && !converted(input)) report(call);
      }
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const { name, expression: receiver } = node.expression;
      const args = node.arguments;
      const cut =
        ['slice', 'substring', 'substr'].includes(name.text) && args[0]?.getText(tree) === '11';
      const split =
        name.text === 'split' &&
        args[0] &&
        ts.isStringLiteral(args[0]) &&
        args[0].text === 'T' &&
        ts.isElementAccessExpression(node.parent) &&
        node.parent.argumentExpression.getText(tree) === '1';
      if ((cut || split) && !converted(receiver)) report(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return [...lines];
};
