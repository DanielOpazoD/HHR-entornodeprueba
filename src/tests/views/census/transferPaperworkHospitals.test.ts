// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import PizZip from 'pizzip';
import { describe, expect, it } from 'vitest';
import {
  resolveTransferPaperworkPack,
  transferPaperworkPacks,
} from '@/features/census/services/transfer-paperwork/catalog';
import { resolveTransferPaperworkPackSummary } from '@/features/census/services/transfer-paperwork/catalogSummary';
import { buildTransferPaperworkDocument } from '@/features/census/services/transfer-paperwork/download';
import { resolveTransferPaperworkTemplateValues } from '@/features/census/services/transfer-paperwork/templateValues';
import { getInstitutionalSuggestions } from '@/features/census/services/transfer-paperwork/institutionalSuggestions';
import {
  applyTransferPaperworkAction,
  buildTransferPaperworkDraft,
  getTransferPaperworkDocumentStatus,
} from '@/features/census/controllers/transferPaperworkController';

describe('Formularios de hospitales identificados en correspondencia', () => {
  it.each([
    ['INCA', 'instituto-neurocirugia'],
    [' INSTITUTO NACIONAL DEL TORAX ', 'instituto-nacional-torax'],
    ['Hospital Dr. Luis Calvo Mackenna', 'hospital-calvo-mackenna'],
    ['Posta Central', 'hospital-asistencia-publica'],
  ])('resuelve el destino %s sin reutilizar el formato de Salvador', (name, id) => {
    expect(resolveTransferPaperworkPack(name)?.id).toBe(id);
    expect(resolveTransferPaperworkPackSummary(name)?.id).toBe(id);
  });

  it('mantiene catalogSummary sincronizado con el catálogo completo de formularios', () => {
    expect(
      transferPaperworkPacks.map(pack => resolveTransferPaperworkPackSummary(pack.label))
    ).toEqual(
      transferPaperworkPacks.map(pack => ({
        id: pack.id,
        label: pack.label,
        documentCount: pack.documents.length,
      }))
    );
  });

  it('reutiliza una respuesta solo cuando los hospitales admiten el mismo tipo de dato', () => {
    const shapes = new Map<string, Set<string>>();
    for (const pack of transferPaperworkPacks) {
      for (const document of pack.documents) {
        for (const field of document.fields) {
          const variants = shapes.get(field.key) ?? new Set<string>();
          variants.add(JSON.stringify(field.options ?? null));
          shapes.set(field.key, variants);
        }
      }
    }
    expect([...shapes].filter(([, variants]) => variants.size > 1).map(([key]) => key)).toEqual([]);
  });

  it('conserva la fecha IAAS al cambiar a las casillas de INT y volver a Calvo', () => {
    const calvo = resolveTransferPaperworkPack('Hospital Dr. Luis Calvo Mackenna')!;
    const torax = resolveTransferPaperworkPack('INT')!;
    const source = { patientName: 'Paciente de prueba', rut: '11.111.111-1' };
    const dateValues = { organismSamrColonization: '05-12-2026' };
    const before = buildTransferPaperworkDraft(
      calvo,
      dateValues,
      source,
      undefined,
      '2026-12-05T10:00:00Z'
    );
    const intDocument = torax.documents.find(document => document.id === 'torax-iaas')!;
    expect(
      resolveTransferPaperworkTemplateValues(intDocument, { ...before.values, ...source }).get(
        'organismSamrColonizationStatusYes'
      )
    ).toBe('');
    const atTorax = buildTransferPaperworkDraft(
      torax,
      { ...before.values, organismSamrColonizationStatus: 'Sí' },
      source,
      before,
      '2026-12-05T10:01:00Z'
    );
    const returned = buildTransferPaperworkDraft(
      calvo,
      atTorax.values,
      source,
      atTorax,
      '2026-12-05T10:02:00Z'
    );
    expect(returned.values).toMatchObject({
      organismSamrColonization: '05-12-2026',
      organismSamrColonizationStatus: 'Sí',
    });
    expect(
      resolveTransferPaperworkTemplateValues(intDocument, { ...returned.values, ...source }).get(
        'organismSamrColonizationStatusYes'
      )
    ).toBe('X');
    const calvoDocument = calvo.documents.find(document => document.id === 'calvo-iaas')!;
    expect(
      resolveTransferPaperworkTemplateValues(calvoDocument, { ...returned.values, ...source }).get(
        'organismSamrColonization'
      )
    ).toBe('05-12-2026');
  });

  it('mantiene Tisné fuera de esta ampliación', () => {
    expect(resolveTransferPaperworkPack('Hospital Tisné')).toBeUndefined();
  });

  it.each(
    transferPaperworkPacks.flatMap(pack => pack.documents).filter(doc => doc.format !== 'pdf')
  )('genera $id con sus campos y sin contenido personal heredado', document => {
    const template = readFileSync(
      `public/docs/transfer-paperwork/${document.id}.v${document.version}.${document.format}`
    );
    const values = Object.fromEntries(
      document.fields.map(field => [
        field.key,
        field.options?.[0] ??
          (field.key === 'patientName'
            ? 'Paciente Sintético & Prueba'
            : 'Dato de prueba'.slice(0, field.maxLength ?? 25)),
      ])
    );
    const result = new PizZip(buildTransferPaperworkDocument(document, template, values));
    const part = document.format === 'xlsx' ? 'xl/worksheets/sheet1.xml' : 'word/document.xml';
    const xml = result.file(part)?.asText() ?? '';
    expect(
      new DOMParser().parseFromString(xml, 'text/xml').getElementsByTagName('parsererror')
    ).toHaveLength(0);
    expect(xml).toContain('Paciente Sintético &amp; Prueba');
    expect(xml).not.toContain('{{');
    expect(result.file(/^(?:docProps|customXml)\//)).toHaveLength(0);
    for (const entry of result.file(/\.rels$/))
      expect(entry.asText()).not.toContain('TargetMode="External"');
    const sourceXml = new PizZip(template).file(part)?.asText() ?? '';
    for (const field of document.fields) {
      if (field.key === 'ambulanceDiagnosisSummary' || field.summaryFor) continue;
      expect(sourceXml, `${document.id}: el campo ${field.key} debe llegar al archivo`).toMatch(
        new RegExp('\\{\\{' + field.key + '(?:Yes|No|Option\\d+)?\\}\\}')
      );
    }
  });

  it('conserva el borrador de un detalle inactivo pero no lo exporta ni invalida la revisión', () => {
    const pack = resolveTransferPaperworkPack('INT')!;
    const document = pack.documents.find(item => item.id === 'torax-ambulance')!;
    const template = readFileSync('public/docs/transfer-paperwork/torax-ambulance.v1.docx');
    const sources = { patientName: 'Paciente de prueba', receivingCenter: 'INT' };
    const values = { ambulanceOxygen: 'No', intOxygenFlow: '5' };
    const draft = applyTransferPaperworkAction(
      pack,
      { type: 'review', documentId: document.id },
      values,
      sources,
      undefined,
      '2026-12-05T10:00:00Z'
    )!;
    expect(draft.values.intOxygenFlow).toBe('5');
    const xml = new PizZip(
      buildTransferPaperworkDocument(document, template, { ...values, ...sources })
    )
      .file('word/document.xml')!
      .asText();
    expect(xml).not.toContain('Cantidad: 5');
    expect(
      getTransferPaperworkDocumentStatus(
        document,
        { ...values, intOxygenFlow: '8' },
        sources,
        draft
      ).state
    ).toBe('reviewed');
    expect(
      getTransferPaperworkDocumentStatus(
        document,
        { ...values, ambulanceOxygen: 'Sí' },
        sources,
        draft
      ).state
    ).toBe('pending-review');
  });

  it('sugiere solo datos institucionales y conserva la decisión previa del administrador', () => {
    const document = resolveTransferPaperworkPack('HLCM')!.documents[0];
    const suggestions = getInstitutionalSuggestions(document, {
      originPhone: { mode: 'fixed', value: 'Contacto confirmado' },
    });
    expect(suggestions.originEmail).toEqual({
      mode: 'fixed',
      value: 'hospitalizados@hospitalhangaroa.cl',
    });
    expect(suggestions.originPhone).toBeUndefined();
    for (const key of [
      'patientName',
      'patientDocument',
      'requestDate',
      'preparedBy',
      'diagnosis',
      'bedRequestPriority',
    ])
      expect(suggestions[key]).toBeUndefined();
  });
});
