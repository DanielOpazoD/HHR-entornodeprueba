#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';

function runFoffice(command, args, directories, allowedStatuses = [0]) {
  const result = spawnSync(
    process.env.FOFFICE_BIN || 'foffice',
    [
      command,
      ...args,
      '--format',
      'json',
      '--no-system-fonts',
      ...directories.flatMap(dir => ['--allow', dir]),
    ],
    { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 30_000 }
  );
  if (result.error?.code === 'ENOENT') {
    throw new Error('Instala F-Office o indica la ruta del ejecutable en FOFFICE_BIN.');
  }
  if (result.error || !allowedStatuses.includes(result.status)) {
    throw new Error(`F-Office no pudo completar la operación ${command}.`);
  }
  try {
    return JSON.parse(result.stdout);
  } catch {
    throw new Error(`F-Office devolvió una respuesta inválida para ${command}.`);
  }
}

function structuralErrors(report) {
  const errors = new Map();
  for (const finding of report.findings) {
    if (finding.severity !== 'error') continue;
    const key = JSON.stringify([finding.part, finding.kind]);
    errors.set(key, (errors.get(key) ?? 0) + 1);
  }
  return errors;
}

function previewTransferDocx([input, output, template, ...extra]) {
  if (
    extname(input ?? '').toLowerCase() !== '.docx' ||
    extname(output ?? '').toLowerCase() !== '.pdf' ||
    (template && extname(template).toLowerCase() !== '.docx') ||
    extra.length
  ) {
    throw new Error(
      'Uso: node scripts/preview-transfer-docx.mjs generado.docx vista-previa.pdf [plantilla.docx]'
    );
  }

  const generatedFile = realpathSync(input);
  const templateFile = template ? realpathSync(template) : undefined;
  const previewFile = join(realpathSync(dirname(output)), basename(output));
  const folders = [
    ...new Set([generatedFile, previewFile, templateFile].filter(Boolean).map(dirname)),
  ];
  const check = file => runFoffice('check', [file], folders, [0, 1]);
  const pageCount = file => runFoffice('read', [file], folders).page_count;
  const templateErrors = templateFile ? structuralErrors(check(templateFile)) : new Map();
  const generatedReport = check(generatedFile);
  for (const [key, count] of structuralErrors(generatedReport)) {
    if (count > (templateErrors.get(key) ?? 0)) {
      throw new Error('El DOCX generado contiene errores estructurales adicionales.');
    }
  }

  const templatePages = templateFile ? pageCount(templateFile) : undefined;
  const generatedPages = pageCount(generatedFile);
  if (templatePages !== undefined && generatedPages !== templatePages) {
    throw new Error(`La paginación cambió de ${templatePages} a ${generatedPages} páginas.`);
  }
  runFoffice('convert', [generatedFile, '--to', 'pdf', '--out', previewFile], folders);
  console.log(
    JSON.stringify({ paginas: generatedPages, erroresEstructurales: generatedReport.error_count })
  );
}

try {
  previewTransferDocx(process.argv.slice(2));
} catch (error) {
  console.error(
    error.code === 'ENOENT' ? 'El DOCX o el directorio de salida no existe.' : error.message
  );
  process.exitCode = 1;
}
