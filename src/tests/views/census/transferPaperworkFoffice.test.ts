// @vitest-environment node
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';

import { resolveTransferPaperworkPack } from '@/features/census/services/transfer-paperwork/catalog';
import { buildTransferPaperworkDocument } from '@/features/census/services/transfer-paperwork/download';

const foffice = process.env.FOFFICE_BIN || 'foffice';
const hasFoffice = spawnSync(foffice, ['--version']).status === 0;
const patientName = 'Ángela & Prueba';

it.skipIf(!hasFoffice).each(['salvador-ambulance', 'salvador-covid'])(
  'conserva la paginación de %s y genera un PDF legible con F-Office',
  id => {
    const pack = resolveTransferPaperworkPack('Hospital Salvador');
    const document = pack?.documents.find(item => item.id === id);
    if (!document) throw new Error(`Falta la plantilla ${id} en el catálogo.`);

    const template = resolve('public/docs/transfer-paperwork', `${id}.v1.docx`);
    const output = mkdtempSync(join(tmpdir(), 'hhr-prueba-formulario-'));
    const docx = join(output, `${id}.docx`);
    const pdf = join(output, `${id}.pdf`);
    try {
      const bytes = buildTransferPaperworkDocument(document, readFileSync(template), {
        patientName,
        rut: '99.999.999-9',
        diagnosis: 'Diagnóstico de prueba',
        ambulancePreparedBy: 'Enfermera de Prueba',
        covidContact: 'Sí',
        covidFever: 'No',
        covidPreparedBy: 'Enfermera de Prueba',
      });
      writeFileSync(docx, bytes);
      const rendered = JSON.parse(
        execFileSync(process.execPath, ['scripts/preview-transfer-docx.mjs', docx, pdf, template], {
          encoding: 'utf8',
          stdio: 'pipe',
          timeout: 20_000,
        })
      ) as { paginas: number };
      const { blocks } = JSON.parse(
        execFileSync(foffice, ['read', docx, '--format', 'json', '--no-system-fonts'], {
          encoding: 'utf8',
          stdio: 'pipe',
          timeout: 10_000,
        })
      ) as { blocks: { text?: string }[] };
      const text = blocks.map(block => block.text ?? '').join('\n');
      expect(text).toContain(patientName);
      expect(text).toContain('Enfermera de Prueba');
      if (id === 'salvador-ambulance') {
        expect(text).toContain('Diagnóstico de prueba');
      }
      expect(text).not.toMatch(/\{\{[A-Za-z]+\}\}/);
      expect(rendered.paginas).toBeGreaterThan(0);
      expect(readFileSync(pdf).subarray(0, 5).toString()).toBe('%PDF-');
    } finally {
      rmSync(output, { recursive: true, force: true });
    }
  }
);
