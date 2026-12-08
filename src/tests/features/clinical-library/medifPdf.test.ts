import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  PDFDocument,
  PDFDict,
  PDFName,
  PDFRawStream,
  StandardFonts,
  decodePDFRawStream,
} from 'pdf-lib';
import { createMedifPdf } from '@/features/clinical-library/services/medifPdf';
import { MEDIF_FIELDS, MEDIF_GROUPS } from '@/features/clinical-library/domain/medifSchema';
import {
  emptyMedifValues,
  setMedifFieldValue,
  type MedifValues,
} from '@/features/clinical-library/domain/medifDraft';
import {
  emptyMedifPreferences,
  defaultMedifPreferences,
  setMedifFieldHidden,
} from '@/features/clinical-library/domain/medifPreferences';

const template = readFileSync('public/docs/biblioteca/medif-latam-rellenable.pdf');
const sample = () => {
  let values = emptyMedifValues();
  for (const field of MEDIF_FIELDS.filter(item => item.kind === 'text')) {
    const width = field.rect[2] - field.rect[0];
    values = setMedifFieldValue(values, field.id, width < 40 ? '2' : 'José Muñoz');
  }
  for (const group of MEDIF_GROUPS) {
    if (group.type === 'choice') values = setMedifFieldValue(values, group.options[0].fieldId, 'X');
  }
  values = setMedifFieldValue(
    values,
    'p2_diagnostico_actual',
    'Texto áéíóú, ñ y ü.\nSegunda línea.'
  );
  return values;
};

describe('MEDIF PDF export', () => {
  it.each(['editable', 'print'] as const)(
    'copies the single physician name to all three original cells in the %s PDF',
    async mode => {
      const name = 'Dra. PRUEBA MEDIF';
      const values: MedifValues = { ...emptyMedifValues(), p2_nombre_medico: name };
      const pdf = await PDFDocument.load(
        await createMedifPdf(template, values, emptyMedifPreferences(), mode)
      );
      expect(pdf.getPageCount()).toBe(3);
      if (mode === 'editable') {
        for (const id of ['p2_nombre_medico', 'p1_medico_autorizado', 'p3_medico_declaracion']) {
          expect(pdf.getForm().getTextField(id).getText()).toBe(name);
        }
      } else {
        expect(pdf.getForm().getFields()).toHaveLength(0);
        const encodedName = Buffer.from(name).toString('hex').toUpperCase();
        for (const page of pdf.getPages()) {
          const objects = page.node.Resources()?.lookup(PDFName.of('XObject'), PDFDict);
          const appearances = [...(objects?.entries() ?? [])].filter(([key]) =>
            key.toString().startsWith('/FlatWidget')
          );
          const nameAppearances = appearances.filter(([, ref]) => {
            const appearance = pdf.context.lookup(ref);
            if (!(appearance instanceof PDFRawStream)) return false;
            const operators = Buffer.from(decodePDFRawStream(appearance).decode()).toString(
              'latin1'
            );
            return operators.toUpperCase().includes(`<${encodedName}> TJ`);
          });
          expect(nameAppearances).toHaveLength(1);
        }
      }
      expect(values.p1_medico_autorizado).toBe('');
      expect(values.p3_medico_declaracion).toBe('');
    }
  );
  it('matches every field and page of the reviewed interactive template', async () => {
    const pdf = await PDFDocument.load(template);
    expect(pdf.getPageCount()).toBe(3);
    expect(
      pdf
        .getForm()
        .getFields()
        .map(field => field.getName())
        .sort()
    ).toEqual(MEDIF_FIELDS.map(field => field.id).sort());
  });

  it('increases inserted text from 8 to 12 points without changing the centered X size', async () => {
    const pdf = await PDFDocument.load(
      await createMedifPdf(
        template,
        { ...emptyMedifValues(), p2_diagnostico_actual: 'PRUEBA' },
        emptyMedifPreferences(),
        'editable'
      )
    );
    expect(
      pdf.getForm().getTextField('p2_diagnostico_actual').acroField.getDefaultAppearance()
    ).toContain('12 Tf');
  });

  it('round-trips Spanish text, multiline entries and exclusive X responses across every section', async () => {
    const values = sample();
    const bytes = await createMedifPdf(template, values, emptyMedifPreferences(), 'editable');
    const pdf = await PDFDocument.load(bytes);
    for (const field of MEDIF_FIELDS)
      expect(pdf.getForm().getTextField(field.id).getText() || '').toBe(values[field.id]);
    expect(pdf.getPageCount()).toBe(3);
    if (process.env.MEDIF_QA_PDF) writeFileSync(process.env.MEDIF_QA_PDF, bytes);
  });

  it('exports X in all 68 mark geometries by rotating through every choice alternative', async () => {
    const choices = MEDIF_GROUPS.filter(group => group.type === 'choice');
    const markIds = MEDIF_FIELDS.filter(field => field.kind === 'mark').map(field => field.id);
    const visited = new Set<string>();
    const rounds = Math.max(...choices.map(group => group.options.length));
    expect(markIds).toHaveLength(68);
    expect(rounds).toBe(4);
    for (let index = 0; index < rounds; index += 1) {
      let values = emptyMedifValues();
      for (const group of choices) {
        const option = group.options[index];
        if (option) {
          values = setMedifFieldValue(values, option.fieldId, 'X');
          visited.add(option.fieldId);
        }
      }
      const pdf = await PDFDocument.load(
        await createMedifPdf(template, values, emptyMedifPreferences(), 'editable')
      );
      for (const id of markIds) {
        const field = pdf.getForm().getTextField(id);
        expect(field.getText() || '', `${id}: alternative ${index + 1}`).toBe(values[id]);
        if (values[id] !== 'X') continue;
        const appearance = field.acroField.getWidgets()[0].getAppearances()?.normal;
        expect(appearance, `${id}: visible X appearance`).toBeInstanceOf(PDFRawStream);
        if (!(appearance instanceof PDFRawStream)) throw new Error(`${id}: missing appearance`);
        const operators = Buffer.from(decodePDFRawStream(appearance).decode()).toString('latin1');
        expect(operators, `${id}: rendered X`).toMatch(/<58>\s*Tj/);
        const fontSize = Number(/\/[^\s]+ ([\d.]+) Tf/.exec(operators)?.[1]);
        expect(fontSize, `${id}: enlarged X`).toBe(7.5);
        const geometry = MEDIF_FIELDS.find(item => item.id === id)!;
        const baseline = Number(/1 0 0 1 [\d.-]+ ([\d.-]+) Tm/.exec(operators)?.[1]);
        expect(baseline).toBeGreaterThanOrEqual(0.1);
        expect(baseline + (7.5 * 0.718) / 2, `${id}: vertical centering`).toBeCloseTo(
          (geometry.rect[3] - geometry.rect[1]) / 2,
          3
        );
        const startX = Number(/1 0 0 1 ([\d.-]+) [\d.-]+ Tm/.exec(operators)?.[1]);
        const font = await pdf.embedFont(StandardFonts.Helvetica);
        expect(
          startX + font.widthOfTextAtSize('X', 7.5) / 2,
          `${id}: horizontal centering`
        ).toBeCloseTo((geometry.rect[2] - geometry.rect[0]) / 2, 3);
        expect(baseline + 7.5 * 0.718).toBeLessThanOrEqual(
          geometry.rect[3] - geometry.rect[1] - 0.1 + 0.001
        );
      }
    }
    expect([...visited].sort()).toEqual(markIds.sort());
  });

  it('keeps accented capitals and descenders inside short fields using the full Helvetica glyph box', async () => {
    const ids = [
      'p1_acompanante_1',
      'p1_contacto_sin_acompanante_1',
      'p1_contacto_sin_acompanante_2',
      'p1_medico_autorizado',
    ];
    let values = emptyMedifValues();
    for (const id of ids) values = setMedifFieldValue(values, id, 'ÁÉÍÓÚÑÜ gypq');
    const bytes = await createMedifPdf(template, values, emptyMedifPreferences(), 'editable');
    if (process.env.MEDIF_QA_PDF)
      writeFileSync(`${process.env.MEDIF_QA_PDF}.descenders.pdf`, bytes);
    const pdf = await PDFDocument.load(bytes);
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    for (const id of ids) {
      const field = pdf.getForm().getTextField(id);
      expect(field.getText()).toBe('ÁÉÍÓÚÑÜ gypq');
      const widget = field.acroField.getWidgets()[0];
      const appearance = widget.getAppearances()?.normal;
      expect(appearance, `${id}: normal appearance stream`).toBeInstanceOf(PDFRawStream);
      if (!(appearance instanceof PDFRawStream)) throw new Error(`${id}: missing appearance`);
      const operators = Buffer.from(decodePDFRawStream(appearance).decode()).toString('latin1');
      const clipIndex = operators.indexOf('\nW\n');
      expect(clipIndex, `${id}: clipping operator`).toBeGreaterThan(0);
      // drawTextField emits the clipping polygon immediately before h/W/n.
      const clipPoints = operators
        .slice(0, clipIndex)
        .trimEnd()
        .split('\n')
        .slice(-5)
        .flatMap(line => {
          const point = /^([\d.-]+) ([\d.-]+) [ml]$/.exec(line);
          return point ? [[Number(point[1]), Number(point[2])]] : [];
        });
      expect(clipPoints, `${id}: clipping polygon`).toHaveLength(4);
      const bottom = Math.min(...clipPoints.map(point => point[1]));
      const top = Math.max(...clipPoints.map(point => point[1]));
      const left = Math.min(...clipPoints.map(point => point[0]));
      const right = Math.max(...clipPoints.map(point => point[0]));
      const fontSize = Number(/\/[^\s]+ ([\d.]+) Tf/.exec(operators)?.[1]);
      expect(fontSize, `${id}: appearance font size`).toBeGreaterThan(0);
      // Helvetica FontBBox is [-166, -225, 1000, 931]; Ascender 718 excludes capitals' accents.
      const ascent = (931 / 1000) * fontSize;
      const descent = (225 / 1000) * fontSize;
      const positions = [...operators.matchAll(/^1 0 0 1 ([\d.-]+) ([\d.-]+) Tm$/gm)];
      expect(positions, `${id}: actual text positions`).toHaveLength(1);
      for (const position of positions) {
        const x = Number(position[1]);
        const baseline = Number(position[2]);
        expect(baseline - descent, `${id}: descender below clipping path`).toBeGreaterThanOrEqual(
          bottom - 0.001
        );
        expect(baseline + ascent, `${id}: ascender above clipping path`).toBeLessThanOrEqual(
          top + 0.001
        );
        expect(x, `${id}: start outside clipping path`).toBeGreaterThanOrEqual(left - 0.001);
        expect(
          x + font.widthOfTextAtSize('ÁÉÍÓÚÑÜ gypq', fontSize),
          `${id}: end outside clipping path`
        ).toBeLessThanOrEqual(right + 0.001);
      }
    }
  });

  it('leaves hidden responses and linked identities blank without mutating the draft', async () => {
    const values = sample();
    let prefs = setMedifFieldHidden(emptyMedifPreferences(), 'p1_nombre_pasajero', true);
    prefs = setMedifFieldHidden(prefs, 'p1_silla_no', true);
    const pdf = await PDFDocument.load(await createMedifPdf(template, values, prefs, 'editable'));
    for (const id of ['p1_nombre_pasajero', 'p2_nombre_paciente', 'p1_silla_si', 'p1_silla_no'])
      expect(pdf.getForm().getTextField(id).getText() || '').toBe('');
    expect(values.p1_nombre_pasajero).toBe('José Muñoz');
  });

  it('leaves every preset-hidden cell blank in editable and printable exports even with existing values', async () => {
    const preferences = defaultMedifPreferences();
    let values = setMedifFieldValue(emptyMedifValues(), 'p2_diagnostico_actual', 'VISIBLE');
    for (const id of preferences.hiddenFieldIds) {
      const field = MEDIF_FIELDS.find(candidate => candidate.id === id)!;
      values = setMedifFieldValue(values, id, field.kind === 'mark' ? 'X' : 'OCULTO');
    }
    const originalValues = { ...values };
    const editableBytes = await createMedifPdf(template, values, preferences, 'editable');
    const editable = await PDFDocument.load(editableBytes);
    for (const id of preferences.hiddenFieldIds) {
      const field = editable.getForm().getTextField(id);
      expect(field.getText() || '', id).toBe('');
      const appearance = field.acroField.getWidgets()[0].getAppearances()?.normal;
      expect(appearance, `${id}: blank appearance`).toBeInstanceOf(PDFRawStream);
      if (!(appearance instanceof PDFRawStream)) throw new Error(`${id}: missing appearance`);
      expect(
        Buffer.from(decodePDFRawStream(appearance).decode()).toString('latin1'),
        id
      ).not.toMatch(/<[0-9a-f]+>\s*Tj/i);
    }
    expect(editable.getForm().getTextField('p2_diagnostico_actual').getText()).toBe('VISIBLE');
    const printedBytes = await createMedifPdf(template, values, preferences, 'print');
    const printed = await PDFDocument.load(printedBytes);
    expect(printed.getForm().getFields()).toHaveLength(0);
    let widgetCount = 0;
    const renderedText: string[] = [];
    for (const page of printed.getPages()) {
      const objects = page.node.Resources()?.lookup(PDFName.of('XObject'), PDFDict);
      for (const [name, reference] of objects?.entries() ?? []) {
        if (!name.toString().startsWith('/FlatWidget')) continue;
        widgetCount += 1;
        const appearance = printed.context.lookup(reference);
        expect(appearance).toBeInstanceOf(PDFRawStream);
        if (!(appearance instanceof PDFRawStream)) throw new Error('Missing flattened appearance');
        const operators = Buffer.from(decodePDFRawStream(appearance).decode()).toString('latin1');
        renderedText.push(
          ...[...operators.matchAll(/<([0-9a-f]+)>\s*Tj/gi)].map(match => match[1].toUpperCase())
        );
      }
    }
    expect(widgetCount).toBe(137);
    expect(renderedText).toEqual(
      ['Isla de Pascua', 'Santiago', 'VISIBLE'].map(text =>
        Buffer.from(text).toString('hex').toUpperCase()
      )
    );
    expect(values).toEqual(originalValues);
    if (process.env.MEDIF_QA_PDF) {
      writeFileSync(`${process.env.MEDIF_QA_PDF}.preset-editable.pdf`, editableBytes);
      writeFileSync(`${process.env.MEDIF_QA_PDF}.preset-print.pdf`, printedBytes);
    }
  });

  it('flattens only the printable copy and leaves the source interactive', async () => {
    const printed = await PDFDocument.load(
      await createMedifPdf(template, sample(), emptyMedifPreferences(), 'print')
    );
    expect(printed.getPageCount()).toBe(3);
    expect(printed.getForm().getFields()).toHaveLength(0);
    expect((await PDFDocument.load(template)).getForm().getFields()).toHaveLength(137);
  });

  it('rejects overflowing text instead of clipping clinical content', async () => {
    const values = setMedifFieldValue(
      emptyMedifValues(),
      'p2_diagnostico_actual',
      'texto '.repeat(500)
    );
    await expect(
      createMedifPdf(template, values, emptyMedifPreferences(), 'print')
    ).rejects.toThrow('no cabe');
  });

  it('reports unsupported characters before offering a PDF', async () => {
    const values = setMedifFieldValue(emptyMedifValues(), 'p1_nombre_pasajero', 'Paciente 🛫');
    await expect(
      createMedifPdf(template, values, emptyMedifPreferences(), 'print')
    ).rejects.toThrow('caracteres no compatibles');
  });

  it('rejects a different template', async () => {
    const other = await PDFDocument.create();
    other.addPage();
    await expect(
      createMedifPdf(await other.save(), emptyMedifValues(), emptyMedifPreferences(), 'print')
    ).rejects.toThrow('plantilla MEDIF');
  });

  it.each(['editable', 'print'] as const)(
    'embeds physician signature and stamp on page 3 in %s mode without breaking fields',
    async mode => {
      const png = new Uint8Array(
        Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9foAAAAASUVORK5CYII=',
          'base64'
        )
      );
      const unsignedBytes = await createMedifPdf(
        template,
        emptyMedifValues(),
        emptyMedifPreferences(),
        mode
      );
      const signedBytes = await createMedifPdf(
        template,
        emptyMedifValues(),
        emptyMedifPreferences(),
        mode,
        { signaturePng: png, stampPng: png }
      );
      const pdf = await PDFDocument.load(signedBytes);
      expect(pdf.getPageCount()).toBe(3);
      expect(signedBytes.byteLength).toBeGreaterThan(unsignedBytes.byteLength);
      if (mode === 'editable') {
        expect(pdf.getForm().getFields()).toHaveLength(137);
      } else {
        expect(pdf.getForm().getFields()).toHaveLength(0);
      }
    }
  );
});
