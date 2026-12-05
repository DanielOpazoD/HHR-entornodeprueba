import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

const script = fileURLToPath(new URL('../preview-transfer-docx.mjs', import.meta.url));
const foffice = process.env.FOFFICE_BIN || 'foffice';
const hasFoffice = spawnSync(foffice, ['--version']).status === 0;
const preview = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });

test('rechaza formatos distintos de DOCX', () => {
  const result = preview('iaas.xlsx', 'vista.pdf');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Uso:/);
});

test('verifica paginación y genera una vista previa local', { skip: !hasFoffice }, context => {
  const folder = mkdtempSync(join(tmpdir(), 'hhr-traslado-'));
  context.after(() => rmSync(folder, { recursive: true, force: true }));
  const template = join(folder, 'plantilla.docx');
  const expanded = join(folder, 'dos-paginas.docx');
  const malformed = join(folder, 'xml-invalido.docx');
  const pdf = join(folder, 'vista.pdf');
  execFileSync(foffice, ['new', template, '--format', 'json'], { stdio: 'pipe' });
  execFileSync(
    foffice,
    ['edit', template, '-', '--out', expanded, '--format', 'json', '--no-system-fonts'],
    {
      input: JSON.stringify([
        {
          op: 'add',
          at: 'p1',
          pos: 'after',
          value: '<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>Prueba</w:t></w:r></w:p>',
        },
      ]),
      stdio: 'pipe',
    }
  );

  const changedLayout = preview(expanded, pdf, template);
  assert.equal(changedLayout.status, 1);
  assert.match(changedLayout.stderr, /cambió de 1 a 2 páginas/);
  assert.equal(existsSync(pdf), false);

  const parts = unzipSync(readFileSync(template));
  const document = strFromU8(parts['word/document.xml']);
  parts['word/document.xml'] = strToU8(document.replace('</w:body>', '<w:INVALID/></w:body>'));
  writeFileSync(malformed, zipSync(parts));
  const structuralError = preview(malformed, pdf, template);
  assert.equal(structuralError.status, 1);
  assert.match(structuralError.stderr, /errores estructurales adicionales/);
  assert.equal(existsSync(pdf), false);

  const result = preview(template, pdf, template);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { paginas: 1, erroresEstructurales: 0 });
  assert.equal(readFileSync(pdf).subarray(0, 5).toString(), '%PDF-');
});
