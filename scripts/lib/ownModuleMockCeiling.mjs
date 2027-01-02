/**
 * Ceiling on `vi.mock` / `vi.doMock` of the app's own modules (`@/…` or a relative path).
 * Each one ties a test to an internal module path, so moving code means rewriting tests. The
 * count per area (`src/tests/<folder>`) may go down but not up; anything outside `src/tests/`
 * has no entry, so its ceiling is 0. Going below a ceiling always passes.
 */

import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { createSourceCache, parseSourceFile, walkFiles } from './sourceModules.mjs';

export const CEILING_PATH = 'scripts/config/own-module-mock-ceiling.json';
export const LOWER_FLAG = '--lower-mock-ceiling';

// Cheap text filter; the count itself reads call expressions, so a `vi.mock('@/…')` written in
// a comment or inside a string is not a mock.
const MAY_MOCK = /\bvi\.(?:mock|doMock)\(/;
const OWN_MODULE = /^(?:@\/|\.{1,2}\/)/;

const countInSource = (file, text) => {
  if (!MAY_MOCK.test(text)) return 0;
  let count = 0;
  const visit = node => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === 'vi' &&
      (node.expression.name.text === 'mock' || node.expression.name.text === 'doMock')
    ) {
      let target = node.arguments[0];
      // vi.mock(import('@/…')) names the module through a dynamic import.
      if (
        target &&
        ts.isCallExpression(target) &&
        target.expression.kind === ts.SyntaxKind.ImportKeyword
      ) {
        target = target.arguments[0];
      }
      if (target && ts.isStringLiteralLike(target) && OWN_MODULE.test(target.text)) count += 1;
    }
    ts.forEachChild(node, visit);
  };
  visit(parseSourceFile(file, text, false));
  return count;
};
const TEST_AREA = /^src\/tests\/[^/]+(?=\/)/;
const byName = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

const areaOf = file => TEST_AREA.exec(file)?.[0] ?? file.split('/').slice(0, 2).join('/');

/** Own-module mocks per area, with keys in code-unit order on every platform. */
export const countOwnModuleMocks = (root, { cache = createSourceCache(root), files } = {}) => {
  const counts = {};
  const candidateFiles =
    files ??
    walkFiles(root, 'src', {
      skipNodeModules: true,
      accept: file => /\.[cm]?[jt]sx?$/.test(file),
    });
  for (const file of candidateFiles) {
    const found = countInSource(file, cache.readText(file));
    if (found > 0) counts[areaOf(file)] = (counts[areaOf(file)] ?? 0) + found;
  }
  return Object.fromEntries(Object.entries(counts).sort(([left], [right]) => byName(left, right)));
};

const readCeilings = root => {
  const file = path.join(root, CEILING_PATH);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { ceilings: {} };
};

const sum = counts => Object.values(counts).reduce((total, count) => total + count, 0);

/** Rewrites the ceilings as min(ceiling, count): this command can lower them, never raise them. */
export const lowerOwnModuleMockCeiling = root => {
  const config = readCeilings(root);
  const counts = countOwnModuleMocks(root);
  const ceilings = Object.fromEntries(
    Object.entries(config.ceilings)
      .map(([area, ceiling]) => [area, Math.min(ceiling, counts[area] ?? 0)])
      .filter(([, ceiling]) => ceiling > 0)
      .sort(([left], [right]) => byName(left, right))
  );
  fs.writeFileSync(
    path.join(root, CEILING_PATH),
    `${JSON.stringify({ ...config, ceilings }, null, 2)}\n`
  );
  return { before: sum(config.ceilings), after: sum(ceilings) };
};

export const checkOwnModuleMockCeiling = (root, options = {}) => {
  const { ceilings } = readCeilings(root);
  const counts = countOwnModuleMocks(root, options);
  const areas = [...new Set([...Object.keys(ceilings), ...Object.keys(counts)])].sort(byName);
  const grown = [];
  const lowered = [];
  for (const area of areas) {
    const ceiling = ceilings[area] ?? 0;
    const count = counts[area] ?? 0;
    if (count > ceiling) grown.push(`- ${area}: techo ${ceiling}, ahora ${count}`);
    else if (count < ceiling) lowered.push(`${area} ${ceiling} → ${count}`);
  }

  if (grown.length > 0) {
    return {
      status: 1,
      stdout: '',
      stderr: [
        '',
        "[own-module-mocks] Hay más vi.mock/vi.doMock sobre módulos propios ('@/…' o rutas relativas) que el techo de su área:",
        ...grown,
        'Cada uno ata la prueba a una ruta interna y encarece reorganizar el código. En vez de simular el módulo, inyecta un doble en la frontera:',
        '- registro diario: createMockDailyRecordRepositoryPort (src/tests/factories/dailyRecordPortMocks.ts) dentro de <RepositoryProvider value={createRepositoryContainer({ dailyRecord })}>;',
        '- vistas y hooks del censo: src/tests/support/censusTestHarness.tsx;',
        '- guardado y sincronización: src/tests/emulator-ui o src/tests/rayen-import/rayenSyncAcceptance.test.ts.',
        `Si no hay frontera para ese caso, retira otro vi.mock de la misma área en la misma PR. El techo (${CEILING_PATH}) no se sube.`,
        '',
      ].join('\n'),
    };
  }

  const total = sum(counts);
  const notice =
    lowered.length > 0
      ? `[own-module-mocks] Bajó: ${lowered.join('; ')}. Fija el nuevo techo con \`npm run check:source-patterns -- ${LOWER_FLAG}\` y agrega ${CEILING_PATH} al commit.\n`
      : '';
  return {
    status: 0,
    stdout: `Own-module mock ceiling passed (${total} own-module mocks, ceiling ${sum(ceilings)}).\n${notice}`,
    stderr: '',
  };
};
