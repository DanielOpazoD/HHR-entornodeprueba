// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import PizZip from 'pizzip';
import { describe, expect, it } from 'vitest';
import { resolveTransferPaperworkPack } from '@/features/census/services/transfer-paperwork/catalog';
import { buildTransferPaperworkDocument } from '@/features/census/services/transfer-paperwork/download';

const patientName = '=HYPERLINK("https://example.test","Paciente <Sintético> & ficticio")';
const iaasTemplate = 'public/docs/transfer-paperwork/salvador-iaas.v1.xlsx';
const worksheetPart = 'xl/worksheets/sheet1.xml';

const documentXml = (packageFile: PizZip): Document =>
  new DOMParser().parseFromString(packageFile.file(worksheetPart)?.asText() ?? '', 'text/xml');

const getCell = (document: Document, reference: string): Element => {
  const cell = [...document.getElementsByTagName('c')].find(
    element => element.getAttribute('r') === reference
  );
  if (!cell) throw new Error('La planilla no contiene la celda ' + reference);
  return cell;
};

describe('Formulario de traslado IAAS', () => {
  it('writes only reviewed values, keeps the original workbook parts and saves input as plain text', () => {
    const form = resolveTransferPaperworkPack('Hospital Salvador')?.documents.find(
      document => document.id === 'salvador-iaas'
    );
    if (!form) throw new Error('Falta el formulario IAAS');
    const template = readFileSync(iaasTemplate);
    const source = new PizZip(template);

    const generated = new PizZip(
      buildTransferPaperworkDocument(form, template, {
        patientName,
        rut: '11.111.111-1',
        admissionDate: '02-12-2026',
        iaasMicrobiology: 'Sí',
        iaasPrecautions: 'No',
      })
    );
    const worksheet = documentXml(generated);

    expect(worksheet.getElementsByTagName('parsererror')).toHaveLength(0);
    const relationshipPart = generated.file('xl/worksheets/_rels/sheet1.xml.rels')?.asText() ?? '';
    const relationships = new DOMParser().parseFromString(relationshipPart, 'text/xml');
    const relationshipIds = new Set(
      [...relationships.getElementsByTagName('Relationship')].map(link => link.getAttribute('Id'))
    );
    for (const element of worksheet.getElementsByTagName('*')) {
      const relationshipId = element.getAttributeNS(
        'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
        'id'
      );
      if (relationshipId) expect(relationshipIds.has(relationshipId)).toBe(true);
    }
    expect(worksheet.getElementsByTagName('hyperlink')).toHaveLength(0);
    const patientCell = getCell(worksheet, 'C4');
    expect(patientCell.getAttribute('t')).toBe('inlineStr');
    expect(patientCell.textContent).toBe(patientName);
    expect(patientCell.getElementsByTagName('f')).toHaveLength(0);
    expect(getCell(worksheet, 'I4').textContent).toBe('11.111.111-1');
    expect(getCell(worksheet, 'F5').textContent).toBe('02-12-2026');
    expect(getCell(worksheet, 'I9').textContent).toBe('X');
    expect(getCell(worksheet, 'K9').textContent).toBe('');
    expect(getCell(worksheet, 'I21').textContent).toBe('');
    expect(getCell(worksheet, 'K21').textContent).toBe('X');
    for (const blank of ['G6', 'K17', 'K18', 'D31', 'F33', 'E36', 'F37']) {
      expect(getCell(worksheet, blank).textContent).toBe('');
    }
    expect(generated.file(worksheetPart)?.asText()).not.toContain('{{');
    expect(generated.file(/^docProps\//)).toHaveLength(0);
    expect(Object.keys(generated.files).sort()).toEqual(Object.keys(source.files).sort());
    for (const [name, entry] of Object.entries(source.files)) {
      if (!entry.dir && name !== worksheetPart) {
        expect(generated.file(name)?.asUint8Array()).toEqual(entry.asUint8Array());
      }
    }
  });

  it('only offers a pack for a destination that has mapped forms', () => {
    expect(resolveTransferPaperworkPack('  HOSPITAL   DEL SALVADOR  ')?.documents).toHaveLength(3);
    expect(resolveTransferPaperworkPack('Otro hospital')).toBeUndefined();
  });
});
