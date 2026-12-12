import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkRayenExtensionRelease } from '../../../scripts/check-rayen-extension-release.mjs';
import { extensionDirectory } from './extensionSourcePath';

const repositoryRoot = process.cwd();
const checkerPath = path.join(repositoryRoot, 'scripts/check-rayen-extension-release.mjs');
const temporaryRoots: string[] = [];

const IMMUTABLE_VENDOR_BINARY_RE = /\.(?:min\.m?js|wasm)$/i;

const stageExtensionDirectory = (sourceDir: string, targetDir: string) => {
  fs.mkdirSync(targetDir, { recursive: true });
  for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
    const sourcePath = path.join(sourceDir, entry.name);
    const targetPath = path.join(targetDir, entry.name);
    if (entry.isDirectory()) {
      stageExtensionDirectory(sourcePath, targetPath);
    } else if (IMMUTABLE_VENDOR_BINARY_RE.test(entry.name)) {
      fs.symlinkSync(sourcePath, targetPath);
    } else {
      fs.copyFileSync(sourcePath, targetPath);
    }
  }
};

const createPackageFixture = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rayen-extension-release-'));
  temporaryRoots.push(root);
  stageExtensionDirectory(extensionDirectory, path.join(root, 'extension'));

  const bridgeDirectory = path.join(root, 'src/features/rayen-import/bridge');
  fs.mkdirSync(bridgeDirectory, { recursive: true });
  fs.writeFileSync(
    path.join(bridgeDirectory, 'extensionHealthBridge.ts'),
    'export const RAYEN_EXTENSION_PROTOCOL_VERSION = 5;\n',
    'utf8'
  );
  return root;
};

const runChecker = (root: string) => checkRayenExtensionRelease(root);

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe('Rayen extension release dependency graph', () => {
  it('rejects a parallel package that drops the published Exalab integration', () => {
    const root = createPackageFixture();
    const background = path.join(root, 'extension/background.js');
    fs.writeFileSync(
      background,
      fs.readFileSync(background, 'utf8').replace("'exalab/exalab-background.js',", '')
    );
    const manifestPath = path.join(root, 'extension/manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    for (const script of manifest.content_scripts) {
      script.js = script.js.filter((name: string) => name !== 'contenido/content-hhr-exalab.js');
    }
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    const result = runChecker(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('exalab-background.js debe registrarse');
    expect(result.stderr).toContain('conservar la conexión personal Exalab');
  });
  it('accepts the real repository packaged extension and protocol bridge', () => {
    const result = runChecker(repositoryRoot);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('dependencias verificadas');
  });

  it('accepts the complete packaged extension', () => {
    const result = runChecker(createPackageFixture());

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('dependencias verificadas');
  });

  it('reports structural failures before inspecting script syntax', () => {
    const root = createPackageFixture();
    const manifestPath = path.join(root, 'extension/manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.minimum_chrome_version = '111';
    fs.writeFileSync(manifestPath, JSON.stringify(manifest), 'utf8');
    fs.appendFileSync(
      path.join(root, 'extension/documentos/print-pdf.js'),
      '\nconst invalidFixture = ;\n'
    );

    const result = runChecker(root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('minimum_chrome_version 118');
    expect(result.stderr).not.toContain('Sintaxis inválida');
  });

  it('rejects all script syntax errors in an otherwise valid package', () => {
    const root = createPackageFixture();
    for (const file of ['documentos/print-pdf.js', 'background.js']) {
      fs.appendFileSync(path.join(root, 'extension', file), '\nconst invalidFixture = ;\n');
    }

    const result = runChecker(root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Sintaxis inválida en extension/documentos/print-pdf.js');
    expect(result.stderr).toContain('Sintaxis inválida en extension/background.js');
  });

  it('accepts inline scripts and commented references without executing packaged scripts', () => {
    const root = createPackageFixture();
    fs.appendFileSync(
      path.join(root, 'extension/documentos/print-pdf.js'),
      "\nthrow new Error('Packaged scripts must not execute during validation');\n"
    );
    const htmlPath = path.join(root, 'extension/print-pdf.html');
    const html = fs.readFileSync(htmlPath, 'utf8');
    fs.writeFileSync(
      htmlPath,
      html
        .replace('<body>', '<body>\n<!-- <script src="missing-comment.js"></script> -->')
        .replace('</body>', '<script>globalThis.inlineFixture = true;</script>\n</body>'),
      'utf8'
    );

    const result = runChecker(root);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('paquete válido');
  });

  it('rejects a Chrome minimum below the supported PDF.js legacy baseline', () => {
    const root = createPackageFixture();
    const manifestPath = path.join(root, 'extension/manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.minimum_chrome_version = '111';
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    const result = runChecker(root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('minimum_chrome_version 118 para el contrato legacy de PDF.js');
  });

  it('rejects PDF.js vendors without the reviewed legacy provenance', () => {
    const root = createPackageFixture();
    const lockPath = path.join(root, 'extension/vendor-lock.json');
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    const pdfVendor = lock.vendors.find(
      (vendor: { file?: string }) => vendor.file === 'vendor/pdf.min.mjs'
    );
    pdfVendor.variant = 'modern';
    pdfVendor.source = 'pdfjs-dist/build/pdf.min.mjs';
    fs.writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`, 'utf8');

    const result = runChecker(root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'extension/vendor/pdf.min.mjs debe provenir del build legacy de pdfjs-dist 5.5.207.'
    );
  });

  it('rejects a startup runtime that was renamed without updating importScripts', () => {
    const root = createPackageFixture();
    fs.renameSync(
      path.join(root, 'extension/clinico/clinical-handoff-runtime.js'),
      path.join(root, 'extension/clinical-handoff-runtime-renamed.js')
    );

    const result = runChecker(root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'Falta la dependencia de background.js importScripts(): extension/clinico/clinical-handoff-runtime.js'
    );
  });

  it('rejects a missing script referenced by packaged HTML', () => {
    const root = createPackageFixture();
    fs.renameSync(
      path.join(root, 'extension/documentos/print-pdf.js'),
      path.join(root, 'extension/print-pdf-renamed.js')
    );

    const result = runChecker(root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'Falta la dependencia de print-pdf.html <script src>: extension/documentos/print-pdf.js'
    );
  });

  it('rejects a duplicate path in the startup runtime list', () => {
    const root = createPackageFixture();
    const backgroundPath = path.join(root, 'extension/background.js');
    const background = fs.readFileSync(backgroundPath, 'utf8');
    fs.writeFileSync(
      backgroundPath,
      background.replace(
        "  'contratos/message-contract.js',",
        "  'contratos/message-contract.js',\n  'contratos/message-contract.js',"
      ),
      'utf8'
    );

    const result = runChecker(root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'Referencia duplicada en background.js importScripts(): extension/contratos/message-contract.js'
    );
  });

  it('rejects an external script reference in packaged HTML', () => {
    const root = createPackageFixture();
    const htmlPath = path.join(root, 'extension/print-pdf.html');
    const html = fs.readFileSync(htmlPath, 'utf8');
    fs.writeFileSync(
      htmlPath,
      html.replace('src="documentos/print-pdf.js"', 'src="https://example.test/print-pdf.js"'),
      'utf8'
    );

    const result = runChecker(root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Referencia insegura o externa en print-pdf.html <script src>');
  });

  it('rejects path traversal even when the target exists outside the extension', () => {
    const root = createPackageFixture();
    fs.writeFileSync(path.join(root, 'outside.js'), 'globalThis.outside = true;\n', 'utf8');
    const manifestPath = path.join(root, 'extension/manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.content_scripts[0].js[0] = '../outside.js';
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    const result = runChecker(root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'Referencia insegura o externa en manifest.content_scripts[0].js: ../outside.js'
    );
  });

  it('parses script sources after a quoted greater-than sign', () => {
    const root = createPackageFixture();
    const htmlPath = path.join(root, 'extension/print-pdf.html');
    const html = fs.readFileSync(htmlPath, 'utf8');
    fs.writeFileSync(
      htmlPath,
      html.replace(
        '<script src="documentos/print-pdf.js"></script>',
        '<script data-note=">" src="missing-after-quote.js"></script>'
      ),
      'utf8'
    );

    const result = runChecker(root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'Falta la dependencia de print-pdf.html <script src>: extension/missing-after-quote.js'
    );
  });

  it('does not accept a src-like decoy inside another quoted attribute', () => {
    const root = createPackageFixture();
    const htmlPath = path.join(root, 'extension/print-pdf.html');
    const html = fs.readFileSync(htmlPath, 'utf8');
    fs.writeFileSync(
      htmlPath,
      html.replace(
        '<script src="documentos/print-pdf.js"></script>',
        '<script data-note=" src=print-pdf.js" src="missing-real-src.js"></script>'
      ),
      'utf8'
    );

    const result = runChecker(root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'Falta la dependencia de print-pdf.html <script src>: extension/missing-real-src.js'
    );
  });

  it('retains mandatory roots when an import edge and its target are removed together', () => {
    const root = createPackageFixture();
    const backgroundPath = path.join(root, 'extension/background.js');
    const background = fs.readFileSync(backgroundPath, 'utf8');
    fs.writeFileSync(
      backgroundPath,
      background.replace("  'salud/runtime-loader.js',\n", ''),
      'utf8'
    );
    fs.rmSync(path.join(root, 'extension/salud/runtime-loader.js'));

    const result = runChecker(root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'runtime-loader.js debe registrarse durante la evaluación inicial del service worker MV3.'
    );
  });

  it('fails closed when the service worker declares a second importScripts call', () => {
    const root = createPackageFixture();
    const backgroundPath = path.join(root, 'extension/background.js');
    const background = fs.readFileSync(backgroundPath, 'utf8');
    fs.writeFileSync(
      backgroundPath,
      background.replace(
        "  'salud/runtime-loader.js',\n);",
        "  'salud/runtime-loader.js',\n);\nimportScripts('missing-second-call.js');"
      ),
      'utf8'
    );

    const result = runChecker(root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'background.js debe registrar sus runtimes en una única llamada importScripts() inicial.'
    );
  });

  it('rejects base elements that can redirect local script resolution', () => {
    const root = createPackageFixture();
    const htmlPath = path.join(root, 'extension/print-pdf.html');
    const html = fs.readFileSync(htmlPath, 'utf8');
    fs.writeFileSync(
      htmlPath,
      html.replace('<head>', '<head>\n    <base href="https://example.test/assets/">'),
      'utf8'
    );

    const result = runChecker(root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('No se permite <base> en extension/print-pdf.html');
  });

  it('ignores string and comment mentions of importScripts while rejecting bracketed calls in runtime-loader', () => {
    const root = createPackageFixture();
    const backgroundPath = path.join(root, 'extension/background.js');
    fs.appendFileSync(
      backgroundPath,
      "\nconst diagnosticNote = \"importScripts('decoy.js');\";\n// importScripts('comment-decoy.js');\n",
      'utf8'
    );
    const runtimeLoaderPath = path.join(root, 'extension/salud/runtime-loader.js');
    fs.appendFileSync(
      runtimeLoaderPath,
      '\nconst loaderDoc = "importScripts(\'string-decoy.js\')";\n',
      'utf8'
    );

    const cleanResult = runChecker(root);
    expect(cleanResult.status, cleanResult.stderr).toBe(0);

    fs.appendFileSync(runtimeLoaderPath, "\nglobalThis['importScripts']('late.js');\n", 'utf8');
    const rejectedResult = runChecker(root);
    expect(rejectedResult.status).toBe(1);
    expect(rejectedResult.stderr).toContain(
      'runtime-loader.js no puede ejecutar importScripts() después de instalar el service worker MV3.'
    );
  });

  it('rejects non-literal importScripts arguments and importScripts calls declared after statements', () => {
    const root = createPackageFixture();
    const backgroundPath = path.join(root, 'extension/background.js');
    const background = fs.readFileSync(backgroundPath, 'utf8');
    fs.writeFileSync(
      backgroundPath,
      background.replace("'salud/runtime-loader.js',", "'runtime-' + 'loader.js',"),
      'utf8'
    );

    const dynamicArgResult = runChecker(root);
    expect(dynamicArgResult.status).toBe(1);
    expect(dynamicArgResult.stderr).toContain(
      'background service worker debe declarar importScripts() sólo con rutas literales locales.'
    );

    fs.writeFileSync(
      backgroundPath,
      background.replace('importScripts(', 'const beforeStartup = 1;\nimportScripts('),
      'utf8'
    );
    const afterDeclResult = runChecker(root);
    expect(afterDeclResult.status).toBe(1);
    expect(afterDeclResult.stderr).toContain(
      'importScripts() debe ejecutarse antes de las declaraciones del service worker MV3.'
    );
  });

  it('rejects commented INJECT_VERSION and non-literal protocol version expressions', () => {
    const root = createPackageFixture();
    const injectPath = path.join(root, 'extension/fichamedico/inject-fichamedico.js');
    fs.writeFileSync(
      injectPath,
      fs
        .readFileSync(injectPath, 'utf8')
        .replace(
          /const INJECT_VERSION = '([^']+)';/,
          "// const INJECT_VERSION = '$1';\nconst INJECT_VERSION = '$1' + '';"
        ),
      'utf8'
    );
    const backgroundPath = path.join(root, 'extension/background.js');
    fs.writeFileSync(
      backgroundPath,
      fs
        .readFileSync(backgroundPath, 'utf8')
        .replace(
          /const EXTENSION_PROTOCOL_VERSION = \d+;/,
          'const EXTENSION_PROTOCOL_VERSION = 4 + 1;'
        ),
      'utf8'
    );

    const result = runChecker(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("inject-fichamedico.js declara INJECT_VERSION='ausente'");
    expect(result.stderr).toContain(
      'background.js no declara EXTENSION_PROTOCOL_VERSION como entero literal.'
    );
  });

  it('exposes the same result through the CLI entrypoint', () => {
    const result = spawnSync(process.execPath, [checkerPath], {
      cwd: createPackageFixture(),
      encoding: 'utf8',
    });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('dependencias verificadas');
  });
});
