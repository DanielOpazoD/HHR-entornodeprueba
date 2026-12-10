import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';

const GUARD = path.resolve('scripts/lib/declaredDependenciesCheck.mjs');
const roots = [];

const runGuard = (declared, files) => {
  const root = mkdtempSync(path.join(tmpdir(), 'hhr-declared-deps-'));
  roots.push(root);
  const write = (relativePath, content) => {
    mkdirSync(path.dirname(path.join(root, relativePath)), { recursive: true });
    writeFileSync(path.join(root, relativePath), content);
  };
  write(
    'package.json',
    JSON.stringify({ name: 'fixture-app', dependencies: declared, devDependencies: {} })
  );
  for (const [relativePath, content] of Object.entries(files)) write(relativePath, content);
  const result = spawnSync(process.execPath, [GUARD], { cwd: root, encoding: 'utf8' });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
};

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('check-declared-dependencies', () => {
  it('reports each package imported without being declared, wherever the import lives', () => {
    const { status, output } = runGuard(
      { react: '^19.0.0' },
      {
        'src/view.tsx':
          "import React from 'react';\nimport vtkPlane from '@kitware/vtk.js/Plane';\n",
        'scripts/build.mjs': "\nconst { build } = await import('esbuild');\n",
        'e2e/fixture.ts': "const util = require('@firebase/util');\n",
        'src/tests/view.test.ts': "vi.mock('@tanstack/react-virtual', () => ({}));\n",
      }
    );

    assert.equal(status, 1);
    assert.ok(output.includes('src/view.tsx:2 imports undeclared "@kitware/vtk.js"'));
    assert.ok(output.includes('scripts/build.mjs:2 imports undeclared "esbuild"'));
    assert.ok(output.includes('e2e/fixture.ts:1 imports undeclared "@firebase/util"'));
    assert.ok(
      output.includes('src/tests/view.test.ts:1 imports undeclared "@tanstack/react-virtual"')
    );
    assert.ok(!output.includes('"react"'));
  });

  it('accepts declared packages, Node built-ins, aliases, relative paths and fixture text', () => {
    const { status, output } = runGuard(
      { firebase: '^12.0.0' },
      {
        'src/app.ts': [
          "import { initializeApp } from 'firebase/app';",
          "import fs from 'node:fs';",
          "import { test } from 'node:test';",
          "import path from 'path';",
          "import { helper } from '@/utils/helper';",
          "import local from './local';",
          "import { registerSW } from 'virtual:pwa-register';",
          'const fixture = \'require("fixture-native")\';',
        ].join('\n'),
      }
    );

    assert.ok(output.includes('Declared dependency check passed'));
    assert.equal(status, 0);
  });
});
