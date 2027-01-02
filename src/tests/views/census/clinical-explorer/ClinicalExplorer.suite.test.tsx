// @vitest-environment jsdom
import { buildTestCensusRows } from '../censusBedRows.testSupport';
import { findVitalsControls } from '@/tests/support/vitalsWindow';
import { panelResult } from '../clinicalPanelDrawer.fixture';
import { ClinicalExplorerHeader } from '@/features/census/components/clinical-explorer/ClinicalExplorerHeader';
import { ClinicalExplorerLabCharts } from '@/features/census/components/clinical-explorer/ClinicalExplorerLabCharts';
import { ClinicalExplorerVitals } from '@/features/census/components/clinical-explorer/ClinicalExplorerVitals';
import type { LabVariable } from '@/features/census/components/clinical-explorer/clinicalExplorerLabModel';
import { EvolutionCard } from '@/features/census/components/patient-row/ClinicalPanelSections';
import { listClinicalExplorerPatients } from '@/features/census/controllers/clinicalExplorerController';
import { parseClinicalPanel } from '@/features/rayen-import/clinical-panel';
import { TableConfigContext } from '@/context/TableConfigContext';
import { createCensusTestTableConfigValue } from '@/tests/support/censusTestHarness';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { PatientVitalSigns } from '@/types/domain/vitalSigns';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

describe('ClinicalExplorerEvolutions', () => {
  const entries = parseClinicalPanel(panelResult.events, panelResult.carePlan).evolutions;
  const [latest, older] = entries;
  if (!latest || !older) throw new Error('Synthetic evolution fixtures are required');

  describe('compact explorer evolutions', () => {
    it('opens the latest note and expands an earlier note without dropping its author or date', () => {
      render(
        <>
          <EvolutionCard entry={latest} isLatest collapsible />
          <EvolutionCard entry={older} collapsible />
        </>
      );
      expect(screen.getByText(latest.text)).toBeVisible();
      expect(screen.queryByText(older.text)).toBeNull();
      const toggle = screen.getByRole('button', { name: /Mostrar evolución de/ });
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      fireEvent.click(toggle);
      expect(screen.getByText(older.text)).toBeVisible();
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      fireEvent.click(toggle);
      expect(screen.queryByText(older.text)).toBeNull();
      expect(screen.getByRole('button', { name: /Mostrar evolución de/ })).toBeVisible();
      expect(screen.getAllByText(older.author || older.role || 'Sin autor').length).toBeGreaterThan(
        0
      );
    });
    it('preserves full note text by default for the existing drawer and full-history view', () => {
      render(<EvolutionCard entry={older} />);
      expect(screen.getByText(older.text)).toBeVisible();
      expect(screen.queryByRole('button', { name: /Mostrar evolución de/ })).toBeNull();
    });
    it('keeps annulled text behind its explicit annulment control', () => {
      render(<EvolutionCard entry={{ ...older, crossedOut: true }} collapsible isLatest />);
      expect(screen.queryByText(older.text)).toBeNull();
      expect(screen.getByText('Anulada')).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: 'Mostrar evolución anulada' }));
      expect(screen.getByText(older.text)).toBeVisible();
    });
  });
});

describe('ClinicalExplorerHeader', () => {
  it('keeps one set of print actions when changing patient and returning', () => {
    const [first, second] = listClinicalExplorerPatients(
      buildTestCensusRows({
        R1: DataFactory.createMockPatient('R1', {
          patientName: 'PRIMERA SINTÉTICA',
          rut: '12345678-5',
          clinicalEpisodeId: 'ep-one',
        }),
        H1C1: DataFactory.createMockPatient('H1C1', {
          patientName: 'SEGUNDA SINTÉTICA',
          rut: '1000105-6',
          clinicalEpisodeId: 'ep-two',
        }),
      })
    );
    if (!first || !second) throw new Error('Synthetic patients are required');
    const props = { censusDate: '2026-11-04', indicationDate: null, onRequestExams: vi.fn() };
    const view = render(<ClinicalExplorerHeader {...props} patient={first} />);
    for (const next of [second, first]) {
      fireEvent.click(screen.getByRole('button', { name: 'Más acciones del paciente' }));
      view.rerender(<ClinicalExplorerHeader {...props} patient={next} />);
      const header = screen.getByTestId('clinical-explorer-patient');
      expect(header).toHaveTextContent(next.data.patientName);
      expect(within(header).getAllByRole('button', { name: 'Receta' })).toHaveLength(1);
      expect(within(header).getAllByRole('button', { name: 'Imprimir indicaciones' })).toHaveLength(
        1
      );
      expect(
        within(header).getByRole('button', { name: 'Más acciones del paciente' }).closest('details')
      ).not.toHaveAttribute('open');
    }
  });
});

describe('ClinicalExplorerLabCharts', () => {
  const variable: LabVariable = {
    id: 'hemoglobin',
    name: 'Hemoglobina',
    analysis: 'Hemoglobina',
    unit: 'g/dL',
    points: [
      { columnKey: 'first', dayIso: '2016-01-01', time: '09:00', value: 10, display: '10' },
      { columnKey: 'last', dayIso: '2026-01-01', time: '09:00', value: 12, display: '12' },
    ],
  };
  const props = {
    variables: [variable],
    startIso: '2016-01-01',
    endIso: '2026-01-01',
    admissionIso: '2016-01-01',
    selectedDay: null,
    onSelectDay: vi.fn(),
    expanded: true,
  };

  describe('ClinicalExplorerLabCharts', () => {
    it('keeps a decade-long axis readable while retaining every result and the census endpoint', () => {
      const html = renderToStaticMarkup(<ClinicalExplorerLabCharts {...props} />);
      const container = document.createElement('div');
      container.innerHTML = html;
      const labels = container.querySelectorAll('svg[aria-hidden="true"] text');
      expect(labels.length).toBeLessThanOrEqual(10);
      expect(labels[labels.length - 1]).toHaveTextContent('01-01-2026 censo');
      expect(container.querySelectorAll('[role="button"]')).toHaveLength(2);
    });

    it.each([
      ['2026-01-01', '2026-01-01', 1],
      ['2026-01-01', '2026-01-07', 7],
    ] as const)('retains useful daily labels for %s to %s', (startIso, endIso, count) => {
      const container = document.createElement('div');
      container.innerHTML = renderToStaticMarkup(
        <ClinicalExplorerLabCharts {...props} startIso={startIso} endIso={endIso} />
      );
      const labels = container.querySelectorAll('svg[aria-hidden="true"] text');
      expect(labels).toHaveLength(count);
      expect(labels[labels.length - 1]).toHaveTextContent('censo');
    });

    it('keeps every clinical point selectable by pointer and keyboard', () => {
      const onSelectDay = vi.fn();
      render(<ClinicalExplorerLabCharts {...props} onSelectDay={onSelectDay} />);
      fireEvent.click(screen.getByRole('button', { name: /Hemoglobina 10 g\/dL el 01-01-2016/ }));
      expect(onSelectDay).toHaveBeenLastCalledWith('2016-01-01');
      fireEvent.keyDown(
        screen.getByRole('button', { name: /Hemoglobina 12 g\/dL el 01-01-2026/ }),
        {
          key: 'Enter',
        }
      );
      expect(onSelectDay).toHaveBeenLastCalledWith('2026-01-01');
    });
  });
});

describe('ClinicalExplorerVitals', () => {
  const reading: PatientVitalSigns = {
    recordedDate: '2026-07-11',
    recordedAt: '2026-07-11T23:00:00Z',
    systolic: 130,
    diastolic: 82,
    meanArterialPressure: 98,
    heartRate: 84,
    spo2: 88,
    temperature: 36.5,
    respiratoryRate: null,
    painEva: 0,
    hgt: null,
    insulinUnits: null,
    insulinQuadrant: null,
    observations: 'Observación sintética',
    author: '',
    authorRole: '',
  };
  const patient = (vitalSigns?: PatientVitalSigns) => ({
    bedId: 'R1',
    episodeId: 'synthetic-episode',
    data: DataFactory.createMockPatient('R1', { age: '44', vitalSigns }),
  });

  describe('ClinicalExplorerVitals', () => {
    it('shows the measurement date without time, units and census severity tones', () => {
      render(<ClinicalExplorerVitals patient={patient(reading)} censusDate="2026-07-11" />);
      expect(screen.getByText('11-07-2026')).toBeVisible();
      expect(screen.queryByText(/17:00|23:00/)).toBeNull();
      expect(screen.queryByText(/Última toma disponible|Censo · Eloísa/)).toBeNull();
      expect(screen.getByText('130/82')).toHaveTextContent('mmHg');
      expect(screen.getByText('PAM').nextElementSibling).toHaveTextContent('98');
      expect(screen.getByText('88')).toHaveClass('text-red-600');
      expect(screen.getByText('EVA').nextElementSibling).toHaveTextContent('0');
      expect(screen.queryByText('FR')).toBeNull();
      expect(screen.queryByText('HGT')).toBeNull();
      expect(screen.getByText('Observación sintética')).toBeVisible();
    });

    it('clears the previous patient measurement when another episode occupies the bed', () => {
      const view = render(
        <ClinicalExplorerVitals patient={patient(reading)} censusDate="2026-07-11" />
      );
      view.rerender(
        <ClinicalExplorerVitals
          patient={{ ...patient(), episodeId: 'new-episode' }}
          censusDate="2026-07-11"
        />
      );
      expect(screen.queryByText('130/82')).toBeNull();
      expect(screen.queryByText('Observación sintética')).toBeNull();
      expect(screen.getByText('Sin signos vitales disponibles en este censo.')).toBeVisible();
    });

    it('shows the same values without alert colours once an admin turns them off', () => {
      const base = createCensusTestTableConfigValue();
      render(
        <TableConfigContext.Provider
          value={{ ...base, config: { ...base.config, vitalColorsVisible: false } }}
        >
          <ClinicalExplorerVitals patient={patient(reading)} censusDate="2026-07-11" />
        </TableConfigContext.Provider>
      );
      expect(screen.getByText('88')).toHaveClass('text-slate-600');
      expect(screen.getByText('88').closest('button')).not.toHaveClass('bg-red-50');
    });

    it('uses the pediatric profile instead of adult thresholds for a young infant', () => {
      const infant = patient({ ...reading, heartRate: 140 });
      infant.data.age = '2 meses';
      render(<ClinicalExplorerVitals patient={infant} censusDate="2026-07-11" />);
      expect(screen.getByText('140')).toHaveClass('text-slate-600');
    });
    it('opens the census history and closes it permanently when the episode changes', async () => {
      const current = patient(reading);
      current.data.vitalSignsHistory = [
        {
          ...reading,
          recordedAt: '2026-07-10T23:00:00Z',
          recordedDate: '2026-07-10',
          systolic: 110,
        },
        reading,
      ];
      const view = render(<ClinicalExplorerVitals patient={current} censusDate="2026-07-11" />);
      fireEvent.click(screen.getByRole('button', { name: 'Signos vitales' }));
      await findVitalsControls(2);
      expect(within(screen.getByRole('dialog')).getByText('110/82')).toBeVisible();
      view.rerender(
        <ClinicalExplorerVitals
          patient={{ ...patient(), episodeId: 'another' }}
          censusDate="2026-07-11"
        />
      );
      expect(screen.queryByRole('dialog')).toBeNull();
      view.rerender(<ClinicalExplorerVitals patient={current} censusDate="2026-07-11" />);
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('shows daily balances, switches period and places the patient alerts below vitals', () => {
      const current = patient(reading);
      current.data.fluidBalance = {
        censusDate: '2026-07-11',
        day: { intakeMl: 1200, urineOutputMl: 700, records: 2 },
        night: { intakeMl: 500, urineOutputMl: 400, records: 1 },
      };
      current.data.clinicalAlerts = [
        {
          id: 'a',
          text: 'Alerta sintética',
          recordedAt: '2026-07-11T17:30',
          author: 'Profesional sintético',
        },
      ];
      const view = render(<ClinicalExplorerVitals patient={current} censusDate="2026-07-11" />);
      const vitals = screen.getByRole('region', { name: 'Signos vitales' });
      expect(vitals).toHaveTextContent('1.700 ml');
      expect(vitals).toHaveTextContent('1.100 ml');
      fireEvent.click(within(vitals).getByRole('button', { name: 'Día' }));
      expect(vitals).toHaveTextContent('1.200 ml');
      expect(vitals).toHaveTextContent('700 ml');
      expect(screen.getByRole('region', { name: 'Alertas' })).toHaveTextContent('Alerta sintética');
      view.rerender(<ClinicalExplorerVitals patient={patient()} censusDate="2026-07-11" />);
      expect(screen.queryByText('Alerta sintética')).toBeNull();
      expect(screen.queryByText('1.200 ml')).toBeNull();
    });

    it('does not present another census day balance as current', () => {
      const current = patient();
      current.data.fluidBalance = {
        censusDate: '2026-07-10',
        day: { intakeMl: 999, urineOutputMl: 888, records: 2 },
        night: { intakeMl: 0, urineOutputMl: 0, records: 0 },
      };
      render(<ClinicalExplorerVitals patient={current} censusDate="2026-07-11" />);
      expect(screen.queryByText('999 ml')).toBeNull();
      expect(
        screen.queryByText('Ingresos y diuresis sin datos sincronizados para este día.')
      ).toBeNull();
    });
  });
});
