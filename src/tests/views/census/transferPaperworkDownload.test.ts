// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import PizZip from 'pizzip';
import { describe, expect, it } from 'vitest';
import { resolveTransferPaperworkPack } from '@/features/census/services/transfer-paperwork/catalog';
import { buildTransferPaperworkDocument } from '@/features/census/services/transfer-paperwork/download';
import { TransferPaperworkDownloadError } from '@/features/census/services/transfer-paperwork/templateValues';

const ambulanceTemplate = 'public/docs/transfer-paperwork/salvador-ambulance.v1.docx';

const ambulanceForm = () => {
  const form = resolveTransferPaperworkPack('Hospital Salvador')?.documents.find(
    document => document.id === 'salvador-ambulance'
  );
  if (!form) throw new Error('Falta la solicitud de ambulancia.');
  return form;
};

describe('Descarga de solicitud de ambulancia', () => {
  it('requires a reviewed summary when the recorded diagnosis exceeds the form capacity', () => {
    const form = ambulanceForm();
    const template = readFileSync(ambulanceTemplate);
    const clinicalDiagnosis = 'Diagnóstico sintético extenso. '.repeat(12);
    const values = { patientName: 'Persona de prueba', diagnosis: clinicalDiagnosis };

    expect(() => buildTransferPaperworkDocument(form, template, values)).toThrow(
      TransferPaperworkDownloadError
    );
    expect(() => buildTransferPaperworkDocument(form, template, values)).toThrow(
      'Diagnóstico para la solicitud (si requiere resumir)'
    );

    const generated = new PizZip(
      buildTransferPaperworkDocument(form, template, {
        ...values,
        ambulanceDiagnosisSummary: 'Primera línea & validada\nSegunda <línea>',
      })
    );
    const xml = generated.file('word/document.xml')?.asText() ?? '';
    const parsed = new DOMParser().parseFromString(xml, 'text/xml');

    expect(parsed.getElementsByTagName('parsererror')).toHaveLength(0);
    expect(xml).toContain('Primera línea &amp; validada</w:t><w:br/>');
    expect(parsed.documentElement.textContent).toContain('Segunda <línea>');
    expect(parsed.documentElement.textContent).not.toContain('Diagnóstico sintético extenso.');
    expect(values.diagnosis).toBe(clinicalDiagnosis);
  });

  it('leaves passport-only identity and unreviewed answers blank', () => {
    const generated = new PizZip(
      buildTransferPaperworkDocument(ambulanceForm(), readFileSync(ambulanceTemplate), {
        patientName: 'Persona de prueba',
        ambulanceLying: 'Por aclarar',
        preparedBy: 'Responsable compartida',
      })
    );
    const xml = generated.file('word/document.xml')?.asText() ?? '';

    expect(xml).toContain('Persona de prueba   Rut: </w:t>');
    expect(xml).not.toContain('>X</w:t>');
    expect(xml).toContain('Responsable compartida');
    expect(generated.file(/^(?:docProps|customXml)\//)).toHaveLength(0);
  });

  it('conserva el responsable legado del formulario como reemplazo del nombre compartido', () => {
    const generated = new PizZip(
      buildTransferPaperworkDocument(ambulanceForm(), readFileSync(ambulanceTemplate), {
        patientName: 'Persona de prueba',
        preparedBy: 'Responsable compartida',
        ambulancePreparedBy: 'Responsable de ambulancia',
      })
    );
    const xml = generated.file('word/document.xml')?.asText() ?? '';
    expect(xml).toContain('Responsable de ambulancia');
    expect(xml).not.toContain('Responsable compartida');
  });
});

it('usa el contacto fijo institucional al exportar y omite respuestas ocultas del borrador', () => {
  const form = resolveTransferPaperworkPack('Hospital Salvador')?.documents.find(
    document => document.id === 'salvador-iaas'
  );
  if (!form) throw new Error('Falta el formulario IAAS');
  const generated = new PizZip(
    buildTransferPaperworkDocument(
      form,
      readFileSync('public/docs/transfer-paperwork/salvador-iaas.v1.xlsx'),
      {
        patientName: 'Persona de prueba',
        iaasUgcEmail: 'borrador@example.invalid',
        iaasMicrobiologySample1: 'Antecedente oculto',
        iaasPrecautions: 'No',
      },
      {
        iaasUgcEmail: { mode: 'fixed', value: 'institucional@example.invalid' },
        iaasMicrobiologySample1: { mode: 'hidden' },
      }
    )
  );
  const xml = generated.file('xl/worksheets/sheet1.xml')?.asText();
  expect(xml).toContain('institucional@example.invalid');
  expect(xml).not.toContain('borrador@example.invalid');
  expect(xml).not.toContain('Antecedente oculto');
});
