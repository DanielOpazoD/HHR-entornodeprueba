import { describe, expect, it } from 'vitest';
import type { ClinicalPanelEntry } from '@/features/rayen-import/clinical-panel';
import {
  buildMedicalEvolutionPrintHtml,
  isPrintableMedicalEvolution,
} from '@/features/census/components/patient-row/clinicalEvolutionPrint';

const baseEntry: ClinicalPanelEntry = {
  id: 'evo-1',
  kind: 'evolution',
  title: 'Evolución',
  text: 'Paciente estable.\n\nPlan: mantener manejo actual.',
  author: 'Dra. Ana Prueba',
  role: 'Médico',
  profession: 'medical',
  publishedAt: '2026-09-04T10:30:00',
  archived: false,
  suspended: false,
  isNew: false,
  crossedOut: false,
};

describe('isPrintableMedicalEvolution', () => {
  it('allows only active medical evolutions', () => {
    expect(isPrintableMedicalEvolution(baseEntry)).toBe(true);
    expect(isPrintableMedicalEvolution({ ...baseEntry, archived: true })).toBe(true);
    expect(isPrintableMedicalEvolution({ ...baseEntry, crossedOut: true })).toBe(false);
    expect(isPrintableMedicalEvolution({ ...baseEntry, profession: 'nursing' })).toBe(false);
    expect(isPrintableMedicalEvolution({ ...baseEntry, profession: 'other' })).toBe(false);
    expect(isPrintableMedicalEvolution({ ...baseEntry, kind: 'shift-change' })).toBe(false);
  });
});

describe('buildMedicalEvolutionPrintHtml', () => {
  it('renders patient identification, evolution metadata, paragraphs and footer', () => {
    const html = buildMedicalEvolutionPrintHtml({
      patient: {
        bedId: 'R1',
        patientName: 'Paciente Sintético',
        patientRun: '123456785',
        patientAge: '44',
        admissionDate: '2026-09-01',
        diagnosis: 'Neumonía adquirida en la comunidad',
      },
      entry: baseEntry,
      printedAt: new Date('2026-09-04T17:00:00Z'),
    });

    expect(html).toContain('Hospital Hanga Roa · Servicio de Hospitalizados');
    expect(html).toContain('<title>Evolución médica 04-09-2026</title>');
    expect(html).toContain('<h1>Evolución médica</h1>');
    expect(html).toContain('<dt>Paciente</dt><dd>Paciente Sintético</dd>');
    expect(html).toContain('<dt>RUT</dt><dd>12.345.678-5</dd>');
    expect(html).toContain('<dt>Edad</dt><dd>44a</dd>');
    expect(html).toContain('<dt>Cama</dt><dd>R1</dd>');
    expect(html).toContain('<dt>Ingreso</dt><dd>01-09-2026</dd>');
    expect(html).toContain('dt.full { grid-column: 1; }');
    expect(html).toContain(
      '<dt class="full">Diagnóstico</dt><dd class="full">Neumonía adquirida en la comunidad</dd>'
    );
    expect(html).toContain('Dra. Ana Prueba');
    expect(html).toContain('· Médico');
    expect(html).toContain('04-09-2026 10:30');
    expect(html).toContain('<p>Paciente estable.</p><p>Plan: mantener manejo actual.</p>');
    expect(html).toContain('impresa desde HHR el 04-09-2026 a las 11:00 (hora de Rapa Nui)');
  });

  it('keeps passport numbers raw, omits empty diagnosis and escapes HTML characters', () => {
    const html = buildMedicalEvolutionPrintHtml({
      patient: {
        bedId: 'R2',
        patientName: 'Paciente <Prueba>',
        patientRun: '00012345',
        patientDocumentType: 'Pasaporte',
      },
      entry: {
        ...baseEntry,
        author: 'Dr. <X>',
        role: '',
        text: 'Control & <script>alert(1)</script>',
      },
      printedAt: new Date('2026-09-04T17:00:00Z'),
    });

    expect(html).toContain('<dt>Pasaporte</dt><dd>00012345</dd>');
    expect(html).not.toContain('<dt>Diagnóstico</dt>');
    expect(html).toContain('Paciente &lt;Prueba&gt;');
    expect(html).toContain('Dr. &lt;X&gt;');
    expect(html).toContain('Control &amp; &lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>');
  });
});
