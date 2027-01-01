/**
 * Ceiling on `vi.mock` / `vi.doMock` of the app's own modules (`@/…` or a relative path).
 * Each one ties a test to an internal module path, so moving code means rewriting tests. The
 * count per area (`src/tests/<folder>`) may go down but not up; anything outside `src/tests/`
 * has no entry, so its ceiling is 0. Going below a ceiling always passes.
 */

import fs from 'node:fs';
import path from 'node:path';
import { walkFiles } from './sourceModules.mjs';

export const CEILING_PATH = 'scripts/config/own-module-mock-ceiling.json';
export const LOWER_FLAG = '--lower-mock-ceiling';

const OWN_MODULE_MOCK = /\bvi\.(?:mock|doMock)\(\s*(?:import\(\s*)?['"`](?:@\/|\.{1,2}\/)/g;
const TEST_AREA = /^src\/tests\/[^/]+(?=\/)/;
const byName = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

const areaOf = file => TEST_AREA.exec(file)?.[0] ?? file.split('/').slice(0, 2).join('/');

/** Own-module mocks per area, with keys in code-unit order on every platform. */
export const countOwnModuleMocks = root => {
  const counts = {};
  const files = walkFiles(root, 'src', {
    skipNodeModules: true,
    accept: file => /\.[cm]?[jt]sx?$/.test(file),
  });
  for (const file of files) {
    const found = fs.readFileSync(path.join(root, file), 'utf8').match(OWN_MODULE_MOCK);
    if (found) counts[areaOf(file)] = (counts[areaOf(file)] ?? 0) + found.length;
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

export const checkOwnModuleMockCeiling = root => {
  const { ceilings } = readCeilings(root);
  const counts = countOwnModuleMocks(root);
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
        '- guardado y sincronización: src/tests/support/clinicalSyncSimulator.',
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
