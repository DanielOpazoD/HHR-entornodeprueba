import { describe, expect, it } from 'vitest';
import {
  buildFluidBalancePrintHtml,
  buildVitalsPrintHtml,
} from '@/features/census/components/vital-signs/vitalsPrint';
import { buildVitalsHistory } from '@/features/census/controllers/vitalSignsView';
import { describeVitalsAge } from '@/features/census/controllers/vitalsHistoryPeriod';

const rows = buildVitalsHistory([
  {
    recordedDate: '2026-03-10',
    recordedAt: '10-03-2026 20:00',
    systolic: 190,
    diastolic: 100,
    heartRate: null,
    spo2: null,
    temperature: 36.5,
    respiratoryRate: null,
    painEva: null,
    hgt: null,
    insulinUnits: null,
    insulinQuadrant: null,
    observations: '<b>Nota</b> sintética',
    author: '',
    authorRole: '',
  },
]);
const html = (colorsVisible: boolean) =>
  buildVitalsPrintHtml({
    patientName: 'Paciente Sintético <Prueba>',
    rut: '12.345.678-5',
    period: 'Las últimas 24 horas',
    rows,
    colorsVisible,
    printedAt: new Date('2026-03-11T15:00:00Z'),
  });

describe('vital signs sheet', () => {
  it('names the patient and period, drops unused columns and escapes free text', () => {
    const sheet = html(true);
    expect(sheet).toContain('Paciente Sintético &lt;Prueba&gt; · RUN 12.345.678-5');
    expect(sheet).toContain('Las últimas 24 horas · 1 control<');
    expect(sheet).toContain('<b>▲190/100</b>');
    expect(sheet).toContain('36,5');
    expect(sheet).toContain('<th class="hour">20:00</th>');
    expect(sheet).toContain('.hour { font-weight: 400; }');
    expect(sheet).toContain('&lt;b&gt;Nota&lt;/b&gt; sintética');
    expect(sheet).not.toContain('<th>FC</th>');
  });

  it('leaves the orientation to the print window and carries no disclaimer', () => {
    const balance = buildFluidBalancePrintHtml({
      patientName: 'Paciente Sintético',
      period: 'Últimos 7 días',
      title: 'Diuresis',
      totals: ['Diuresis 300 ml'],
      columns: ['Diuresis'],
      rows: [],
      groups: [],
      notes: [],
    });
    expect(balance).toContain('<h1>Diuresis</h1>');
    expect(balance).not.toMatch(/Ingresos|Acumulado/);
    for (const sheet of [html(true), balance]) {
      expect(sheet).toContain('@page { margin: 12mm; }');
      expect(sheet).not.toMatch(/landscape;|portrait;|size:\s*letter|no reemplaza/);
      expect(sheet).toContain('Hospital Hanga Roa · Impreso ');
    }
  });

  it('prints without marks when the alert colours are off', () => {
    expect(html(false)).not.toMatch(/[▲▼]/);
  });
});

describe('age of the latest control', () => {
  // 15:00 UTC is 10:00 in Rapa Nui (UTC-5 in March).
  const now = new Date('2026-03-10T15:00:00Z');
  const at = (stamp: string) => Date.parse(`${stamp}:00Z`);

  it('is told on the day in course only', () => {
    expect(describeVitalsAge(at('2026-03-10T07:40'), '2026-03-10', now)).toBe('hace 2 h 20 min');
    expect(describeVitalsAge(at('2026-03-10T10:00'), '2026-03-10', now)).toBe('hace 0 min');
    expect(describeVitalsAge(at('2026-03-08T12:00'), '2026-03-08', now)).toBe('');
    expect(describeVitalsAge(at('2026-03-10T11:00'), '2026-03-10', now)).toBe('');
  });
});
