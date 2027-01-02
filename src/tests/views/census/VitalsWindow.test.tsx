// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { vitalsControls } from '@/tests/support/vitalsWindow';
import { getDoc, runTransaction, setDoc } from 'firebase/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultFirebaseConfigRuntimeAdapter } from '@/services/firebase-runtime/firebaseConfigRuntimeAdapter';
import { setFirestoreEnabled } from '@/services/repositories/repositoryConfig';
import { VitalsDetailModal } from '@/features/census/components/patient-row/VitalsDetailModal';
import { AuthContext } from '@/context/AuthContext';
import { TableConfigContext } from '@/context/TableConfigContext';
import { getDefaultConfig } from '@/services/storage/tableConfigDefaults';
import { createCensusTestTableConfigValue } from '@/tests/support/censusTestHarness';
import { createTestAuthValue } from '@/tests/support/authTestContext';
import type { PatientVitalSigns } from '@/types/domain/vitalSigns';
import '@/features/rayen-import/stay-vitals';

const reading = (day: string, time: string, over: Partial<PatientVitalSigns> = {}) => ({
  recordedDate: day,
  recordedAt: `${day.split('-').reverse().join('-')} ${time}`,
  systolic: 120,
  diastolic: 80,
  heartRate: 70,
  spo2: 97,
  temperature: 36.6,
  respiratoryRate: null,
  painEva: null,
  hgt: null,
  insulinUnits: null,
  insulinQuadrant: null,
  observations: null,
  author: '',
  authorRole: '',
  ...over,
});
// A past census: every period counts back from the close of 2026-03-10.
const RECORDS: PatientVitalSigns[] = [
  reading('2026-03-10', '20:00', { systolic: 190, diastolic: 100 }),
  reading('2026-03-10', '08:00', {
    observations: 'Observación sintética',
    author: 'Enfermería Sintética',
  }),
  reading('2026-03-08', '08:00', { spo2: 88 }),
  reading('2026-02-20', '08:00', { hgt: 210, insulinUnits: 6, insulinQuadrant: 'CSI' }),
];
const show = (
  records = RECORDS,
  props: Partial<React.ComponentProps<typeof VitalsDetailModal>> = {}
) =>
  render(
    <VitalsDetailModal
      patientName="Paciente Sintético Prueba"
      vitalSignsHistory={records}
      censusDate="2026-03-10"
      birthDate="1970-01-01"
      profile="adult"
      onClose={() => undefined}
      {...props}
    />
  );
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const openTab = (name: string) => fireEvent.click(screen.getByRole('tab', { name }));
const columns = () => screen.getAllByRole('columnheader').map(header => header.textContent);

describe('vital signs window', () => {
  it('opens on the table of seven days, says what it leaves out and drops empty columns', () => {
    show();
    expect(vitalsControls()).toHaveLength(3);
    expect(screen.queryByText(/guardados|Traer toda la estadía/)).toBeNull();
    // Each row copies its own control.
    expect(screen.queryByRole('button', { name: 'Copiar' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Imprimir' }).length).toBeGreaterThan(0);
    expect(screen.getByRole('tab', { name: 'Tabla' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('button', { name: '7 d' })).toHaveAttribute('aria-pressed', 'true');
    expect(columns()).toEqual(['Hora', 'PA', 'FC', 'SatO₂', 'T°']);

    press('Todo');
    expect(vitalsControls()).toHaveLength(4);
    expect(columns()).toEqual(['Hora', 'PA', 'FC', 'SatO₂', 'T°', 'HGT', 'Ins.']);
    expect(screen.getByRole('cell', { name: '6 UI CSI' })).toBeVisible();
    press('12 h');
    expect(vitalsControls()).toHaveLength(1);
  });

  it('dates a card whose value is older than the latest control', () => {
    show();
    const card = screen.getByRole('button', { name: /^HGT 210 mg\/dL.*del 20-02 08:00/ });
    expect(card).toHaveTextContent('mg/dL · 20-02');
    expect(screen.getByRole('button', { name: /^FC 70 lpm/ })).not.toHaveAccessibleName(/del/);
  });

  it('opens from each card the view that explains it', () => {
    show();
    press(/^PA 190\/100/);
    expect(screen.getByRole('tab', { name: 'Presión' })).toHaveAttribute('aria-selected', 'true');
    press(/^FC 70/);
    expect(screen.getByRole('tab', { name: 'Gráficos' })).toHaveAttribute('aria-selected', 'true');
    press(/^HGT 210/);
    expect(screen.getByRole('tab', { name: 'Glicemia' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(screen.getByRole('tablist'), { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'Tabla' })).toHaveFocus();
  });

  it('offers no period longer than the stay', () => {
    const offered = () =>
      within(screen.getByRole('group', { name: 'Período' }))
        .getAllByRole('button')
        .map(button => button.textContent);
    const view = show(RECORDS.slice(0, 3), { admissionDate: '2026-03-08' });
    expect(offered()).toEqual(['12 h', '24 h', '48 h', '72 h', 'Todo', 'Fechas']);
    expect(screen.getByRole('button', { name: 'Todo' })).toHaveAttribute('aria-pressed', 'true');
    expect(vitalsControls()).toHaveLength(3);
    view.unmount();
    show(RECORDS.slice(0, 2), { admissionDate: '2026-03-10' });
    expect(offered()).toEqual(['12 h', '24 h', 'Todo', 'Fechas']);
  });

  it('filters by two dates and says when a period is empty', () => {
    show(RECORDS.slice(2));
    press('Fechas');
    expect(screen.getByLabelText('Desde')).toHaveValue('2026-02-20');
    fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '2026-03-01' } });
    expect(vitalsControls()).toHaveLength(1);
    press('24 h');
    expect(screen.getByRole('tabpanel')).toHaveTextContent(
      'Sin controles en las últimas 24 horas. El último es del 08-03-2026 08:00.'
    );
    expect(screen.queryByRole('button', { name: 'Imprimir' })).toBeNull();
    press('Ver todo');
    expect(vitalsControls()).toHaveLength(2);
  });

  it('keeps only altered controls, marked by side and not by colour alone', () => {
    show();
    press('Solo alterados (2)');
    expect(screen.getByRole('cell', { name: /190\/100.*sobre rango/ })).toHaveTextContent('▲');
    expect(screen.getByRole('cell', { name: /88.*bajo rango/ })).toHaveTextContent('▼');
    expect(screen.queryByRole('button', { name: /con observación/ })).toBeNull();
  });

  it('offers no count of altered controls when some could not be classified by age', () => {
    show(RECORDS, { birthDate: undefined, vitals: undefined });
    expect(screen.queryByRole('button', { name: /Solo alterados/ })).toBeNull();
    expect(screen.getByText(/Sin fecha de nacimiento no se marcan/)).toBeVisible();
  });

  it('hides marks, filter and ranges with the colours, and keeps every value', () => {
    show(RECORDS, { colorsVisible: false });
    expect(screen.queryByRole('button', { name: /Solo alterados/ })).toBeNull();
    expect(screen.queryByText(/[▲▼]/)).toBeNull();
    expect(screen.getByRole('cell', { name: '190/100' })).toBeVisible();
    openTab('Presión');
    expect(screen.queryByText('rango normal de PAS')).toBeNull();
  });

  it('shows the average and range of the period on request', () => {
    show();
    press('Promedio y rango');
    const row = screen.getByRole('row', { name: /Prom/ });
    expect(row).toHaveTextContent('143/87');
    expect(row).toHaveTextContent('120–190 (PAS)');
    expect(row).toHaveTextContent('36,6');
  });

  it('opens who recorded a control and copies it as text', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal(
      'navigator',
      Object.assign(Object.create(navigator), { clipboard: { writeText } })
    );
    show();
    const hour = screen.getByRole('button', { name: /08:00.*con observación/ });
    fireEvent.click(hour);
    expect(hour).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/Enfermería Sintética · Observación sintética/)).toBeVisible();
    press('Copiar control');
    expect(await screen.findByText('Copiado')).toBeVisible();
    expect(writeText).toHaveBeenCalledWith(
      'SV (10-03 08:00): PA 120/80 mmHg · FC 70 lpm · SatO₂ 97 % · T° 36,6 °C. Observación sintética'
    );
  });

  it('keeps the cards neutral even for a value out of range, and the table marks it', () => {
    show();
    const card = screen.getByRole('button', { name: /^PA 190\/100/ });
    expect(card.outerHTML).not.toMatch(/amber|red-|#d97706|#dc2626/);
    expect(card).not.toHaveAccessibleName(/rango/);
    expect(screen.getByRole('cell', { name: /190\/100.*sobre rango/ })).toBeVisible();
  });
});

describe('trends of the vital signs window', () => {
  it('walks a chart with the arrows and reads the control under the cursor', () => {
    show();
    openTab('Gráficos');
    const chart = screen.getByRole('img', { name: /^FC: 3 controles, de 70 a 70 lpm/ });
    const figure = within(chart.closest('figure') as HTMLElement);
    expect(figure.getByRole('status')).toHaveTextContent('70 · 10-03 20:00');
    fireEvent.keyDown(chart, { key: 'ArrowLeft' });
    expect(figure.getByRole('status')).toHaveTextContent('70 · 10-03 08:00');
    fireEvent.keyDown(chart, { key: 'Home' });
    expect(figure.getByRole('status')).toHaveTextContent('70 · 08-03 08:00');
    fireEvent.blur(chart);
    expect(figure.getByRole('status')).toHaveTextContent('70 · 10-03 20:00');
  });

  it('averages blood pressure by the chosen hours', () => {
    show();
    openTab('Presión');
    expect(screen.getByRole('row', { name: /^Día 08:00–19:59/ })).toHaveTextContent('120');
    expect(screen.getByRole('row', { name: /^Noche 20:00–07:59/ })).toHaveTextContent('190–190');
    press('6 horas');
    expect(screen.getByRole('row', { name: /^Madrugada/ })).toHaveTextContent('····');
  });

  it('places the small hours of a night on the day it began, with the insulin given', () => {
    show([
      reading('2026-03-10', '02:00', { hgt: 60 }),
      reading('2026-03-09', '21:00', { hgt: 250, insulinUnits: 4 }),
    ]);
    openTab('Glicemia');
    const day = screen.getByRole('row', { name: /^09-03/ });
    expect(day).toHaveTextContent(/250.*21:00 · 4 UI.*60.*02:00/);
    expect(screen.queryByRole('row', { name: /^10-03/ })).toBeNull();
    press('AM/PM');
    expect(screen.getByRole('row', { name: /^10-03/ })).toHaveTextContent('60');
  });
});

/** Answers the page as the extension would; synthetic data only. */
const answerAsExtension = (
  answer: Record<string, unknown>,
  capabilities: string[] = ['fluid-balance-entries']
) =>
  vi.spyOn(window, 'postMessage').mockImplementation(((message: Record<string, unknown>) => {
    const reply = (data: Record<string, unknown>) =>
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: window,
          data: { reqId: message.reqId, ...data },
        })
      );
    if (message.type === 'HHR_RAYEN_EXTENSION_HEALTH_REQUEST') {
      const ready = { status: 'ready', message: '' };
      reply({
        type: 'HHR_RAYEN_EXTENSION_HEALTH_RESULT',
        report: {
          version: '1.0.0',
          protocolVersion: 5,
          capabilities,
          checkedAt: '2026-03-10T00:00:00Z',
          fichaMedico: ready,
          gestionCamas: ready,
        },
      });
    }
    if (message.type === 'HHR_RAYEN_FLUID_BALANCE_REQUEST') {
      reply({ type: 'HHR_RAYEN_FLUID_BALANCE_RESULT', censusDate: message.fecha, ...answer });
    }
    if (message.type === 'HHR_RAYEN_REQUEST_SYNC_BUNDLE') {
      reply({ type: 'HHR_RAYEN_IMPORT_ERROR', requestId: message.requestId });
    }
  }) as typeof window.postMessage);

describe('fluid balance read from Eloísa', () => {
  const STAY = { encounterId: '142040', admissionDate: '2026-02-01' };
  const fluid = (id: number, at: string, name: string, ml: number) => ({
    id,
    regDatetime: `${at}:33`,
    hydBalName: name,
    hydBalType: ml < 0 ? 'EG' : 'IN',
    inputQuantity: ml < 0 ? null : ml,
    outputQuantity: ml < 0 ? ml : null,
  });
  const ENTRIES = [
    fluid(1, '2026-03-09T09:00', 'Suero', 1000),
    fluid(2, '2026-03-10T09:00', 'Suero', 600),
    fluid(3, '2026-03-10T14:00', 'Diuresis', -250),
    fluid(4, '2026-03-10T21:00', 'Vómito', -100),
  ];
  const requests = (bridge: ReturnType<typeof answerAsExtension>) =>
    bridge.mock.calls
      .map(call => call[0] as unknown as Record<string, unknown>)
      .filter(message => message.type === 'HHR_RAYEN_FLUID_BALANCE_REQUEST');
  const panel = () => screen.getByRole('tabpanel');
  const total = (label: string) =>
    within(panel()).getAllByText(label, { selector: 'dt' })[0]!.parentElement?.textContent;
  afterEach(() => vi.restoreAllMocks());

  it('reads when the tab opens, once, and lets one change the window without asking again', async () => {
    const bridge = answerAsExtension({ entries: ENTRIES, windowStartIsoDay: '2026-03-02' });
    show(RECORDS, STAY);
    expect(requests(bridge)).toHaveLength(0);
    openTab('Balance I/E');
    expect(await screen.findByRole('button', { name: 'Actualizar' })).toBeVisible();
    expect(requests(bridge)).toEqual([
      expect.objectContaining({ encId: '142040', fecha: '2026-03-10', lookbackDays: 8 }),
    ]);
    // Neither the latest vital signs nor their sheet belong here: the only print is the balance's.
    expect(screen.queryByRole('region', { name: /^Última toma/ })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Imprimir' })).toHaveLength(1);

    fireEvent.click(
      within(screen.getByRole('group', { name: 'Período' })).getByRole('button', { name: '24 h' })
    );
    expect(screen.getByRole('row', { name: /^10-03 Día/ })).toHaveTextContent('600250+350+350');
    expect(screen.getByRole('row', { name: /^10-03 Noche/ })).toHaveTextContent('—100−100+250');
    press('10-03 Día');
    expect(screen.getByText('Diuresis', { selector: 'li' })).toHaveTextContent(
      '14:00 Diuresis −250'
    );

    expect(total('Balance')).toBe('Balance+250ml');
    expect(screen.getByText('Última diuresis el 10-03 a las 14:00')).toBeVisible();
    // What is seldom changed waits behind one button.
    expect(screen.queryByRole('group', { name: 'Agrupar' })).toBeNull();
    press('Opciones');
    press('Solo diuresis');
    expect(columns()).toEqual(['Tramo', 'Diuresis', 'ml/h']);
    expect(screen.queryByText('Ingresos')).toBeNull();
    press('Todos');
    press('1 h');
    // Three of the 24 hours hold a record: the empty ones between them share a line.
    expect(screen.getAllByText('sin registros')).toHaveLength(3);
    expect(screen.getByRole('row', { name: /^10-03 10:00 ?a ?10-03 13:00/ })).toBeVisible();
    openTab('Tabla');
    openTab('Balance I/E');
    expect(screen.getByRole('button', { name: 'Actualizar' })).toBeVisible();
    expect(screen.queryByText(/registros en ml|leído en Eloísa/)).toBeNull();
    expect(requests(bridge)).toHaveLength(1);

    // The whole stay does need older days.
    press('Todo');
    await waitFor(() => expect(requests(bridge)).toHaveLength(2));
    expect(requests(bridge)[1]).toMatchObject({ lookbackDays: 31 });
  });

  it('says which entries it could not add and never shows one side as a balance', async () => {
    answerAsExtension({
      entries: [ENTRIES[1], { ...ENTRIES[2], outputQuantity: null }],
      windowStartIsoDay: '2026-03-02',
    });
    show(RECORDS, STAY);
    openTab('Balance I/E');
    expect(await screen.findByRole('note')).toHaveTextContent(
      'Un registro de Eloísa sin hora, tipo o volumen legible no está sumado.'
    );
    expect(columns()).toEqual(['Tramo', 'Ingresos']);
    expect(total('Ingresos')).toBe('Ingresos600ml');
    expect(screen.queryByText('Balance', { selector: 'dt' })).toBeNull();
    expect(panel()).not.toHaveTextContent(/diuresis/i);
  });

  it.each([
    [
      { error: 'No autorizado', errorCode: 'episode_not_authorized' },
      undefined,
      /No se pudo leer el censo de Eloísa/,
    ],
    [{ entries: [] }, [], /Actualiza la extensión de Eloísa/],
    [{}, undefined, /no entregó un balance verificable/],
  ])(
    'explains a failed read and keeps the saved totals: %j',
    async (answer, capabilities, text) => {
      answerAsExtension(answer, capabilities);
      show(RECORDS, {
        ...STAY,
        fluidBalance: {
          censusDate: '2026-03-10',
          day: { intakeMl: 900, urineOutputMl: 300, records: 2 },
          night: { intakeMl: 0, urineOutputMl: 0, records: 0 },
        },
      });
      press(/^Ingresos − diuresis \+600 ml/);
      expect(await screen.findByRole('alert')).toHaveTextContent(text);
      expect(screen.getByRole('button', { name: 'Reintentar' })).toBeVisible();
      expect(screen.getByText('900 ml')).toBeVisible();
    }
  );

  it('asks which period to copy and reads the whole stay before offering it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal(
      'navigator',
      Object.assign(Object.create(navigator), { clipboard: { writeText } })
    );
    const bridge = answerAsExtension({ entries: ENTRIES, windowStartIsoDay: '2026-02-20' });
    const answer = bridge.getMockImplementation()!;
    show(RECORDS, { ...STAY, encounterId: '142070' });
    openTab('Balance I/E');
    await screen.findByRole('button', { name: 'Actualizar' });
    const waiting: unknown[][] = [];
    bridge.mockImplementation(((...call: unknown[]) => void waiting.push(call)) as never);
    press('Copiar resumen');
    const item = (name: string | RegExp) => screen.getByRole('menuitem', { name });
    expect(screen.getAllByRole('menuitem').map(option => option.textContent)).toEqual([
      'Últimas 24 horas',
      'Últimas 48 horas',
      'Últimas 72 horas',
      'Últimos 7 días',
      'Todo el períodoLeyendo…',
    ]);
    expect(item('Últimas 24 horas')).toHaveFocus();
    fireEvent.click(item(/^Todo el período/));
    expect(writeText).not.toHaveBeenCalled();
    await waitFor(() => expect(waiting.length).toBeGreaterThan(0));
    bridge.mockImplementation(answer);
    await act(async () => waiting.forEach(call => answer(...(call as Parameters<typeof answer>))));
    await waitFor(() => expect(item('Todo el período')).toHaveAttribute('aria-disabled', 'false'));
    fireEvent.click(item('Todo el período'));
    await waitFor(() => expect(screen.getByText('Copiado')).toBeInTheDocument());
    expect(writeText).toHaveBeenLastCalledWith(
      expect.stringMatching(/^Balance hídrico, Toda la estadía: Ingresos /)
    );
    expect(screen.queryByRole('menu')).toBeNull();

    press('Copiar resumen');
    fireEvent.keyDown(item('Últimas 24 horas'), { key: 'ArrowDown' });
    expect(item('Últimas 48 horas')).toHaveFocus();
    fireEvent.keyDown(item('Últimas 48 horas'), { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getByRole('tab', { name: 'Balance I/E' })).toBeVisible();
    press('Copiar resumen');
    fireEvent.click(item('Últimas 48 horas'));
    await waitFor(() =>
      expect(writeText).toHaveBeenLastCalledWith(
        expect.stringMatching(/^Balance hídrico, Últimas 48 horas: /)
      )
    );

    press('12 h');
    press('Copiar resumen');
    fireEvent.click(item('Últimas 12 horas'));
    await waitFor(() =>
      expect(writeText).toHaveBeenLastCalledWith(expect.stringMatching(/, Últimas 12 horas: /))
    );
  });

  it('cancels and reads again only when asked', async () => {
    const bridge = answerAsExtension({ entries: ENTRIES, windowStartIsoDay: '2026-03-02' });
    const answer = bridge.getMockImplementation()!;
    bridge.mockImplementation(() => undefined);
    show(RECORDS, STAY);
    openTab('Balance I/E');
    await act(async () => press('Cancelar'));
    expect(screen.getByText('Lectura cancelada.')).toBeVisible();
    bridge.mockImplementation(answer);
    press('Leer');
    expect(await screen.findByRole('button', { name: 'Actualizar' })).toBeVisible();
  });

  describe('with diuresis alone', () => {
    const URINE = [
      fluid(5, '2026-03-09T22:00', 'Diuresis ', -600),
      fluid(6, '2026-03-10T10:00', 'Diuresis ', -1200),
      fluid(7, '2026-03-10T23:00', 'Diuresis ', -600),
    ];
    const openBalance = async (props = {}) => {
      answerAsExtension({ entries: URINE, windowStartIsoDay: '2026-03-02' });
      const view = show(RECORDS, { ...STAY, ...props });
      openTab('Balance I/E');
      await screen.findByRole('button', { name: 'Actualizar' });
      return view;
    };

    it('shows no intakes and no balance, and reads the diuresis by hour and by weight', async () => {
      await openBalance({ encounterId: '142041' });
      expect(columns()).toEqual(['Tramo', 'Diuresis', 'ml/h']);
      expect(panel()).not.toHaveTextContent(/Ingresos|Egresos|[Bb]alance|Acumulado|diferencia|−/);
      expect(total('Diuresis')).toBe('Diuresis2.400ml');
      expect(total('Por hora')).toBe('Por hora67ml/hen 36 h con registro');
      expect(screen.queryByRole('button', { name: 'Solo diuresis' })).toBeNull();
      // Newest first, a day shows its date beside the moon and leaves it out beside the sun.
      const dateShown = (part: string) =>
        within(screen.getByRole('button', { name: `10-03 ${part}` })).getByText('10-03');
      expect(dateShown('Noche')).not.toHaveClass('invisible');
      expect(dateShown('Día')).toHaveClass('invisible');

      press('Opciones');
      press('Agregar peso');
      fireEvent.change(screen.getByLabelText(/^Peso/), { target: { value: '7000' } });
      press('Usar');
      expect(screen.getByRole('alert')).toHaveTextContent('Entre 0,3 y 400 kg');
      fireEvent.change(screen.getByLabelText(/^Peso/), { target: { value: '80,5' } });
      press('Usar');
      expect(screen.getByRole('button', { name: 'Peso 80,5 kg' })).toBeVisible();
      expect(columns()).toEqual(['Tramo', 'Diuresis', 'ml/h', 'ml/kg/h']);
      expect(screen.getByRole('row', { name: /^10-03 Día/ })).toHaveTextContent('1.2001001,2');
      expect(total('Por peso')).toBe('Por peso0,8ml/kg/h');
      // The reference for an adult; by the hour a single void says nothing.
      expect(screen.getByText('0,5 ml/kg/h')).toBeVisible();
    });

    it('keeps the weight of each patient while the session lasts', async () => {
      const first = await openBalance({ encounterId: '142042' });
      press('Opciones');
      press('Agregar peso');
      fireEvent.change(screen.getByLabelText(/^Peso/), { target: { value: '60' } });
      press('Usar');
      first.unmount();
      const second = await openBalance({ encounterId: '142042' });
      press('Opciones');
      expect(screen.getByRole('button', { name: 'Peso 60 kg' })).toBeVisible();
      // The same window, now with another patient, must not keep the weight of the first.
      second.rerender(
        <VitalsDetailModal
          patientName="Otro Paciente Sintético"
          vitalSignsHistory={RECORDS}
          censusDate="2026-03-10"
          birthDate="1970-01-01"
          profile="adult"
          onClose={() => undefined}
          {...STAY}
          encounterId="142043"
        />
      );
      await screen.findByRole('button', { name: 'Actualizar' });
      expect(screen.getByRole('button', { name: 'Agregar peso' })).toBeVisible();
    });
  });

  describe('hours of day and night', () => {
    const openWith = async (role: 'admin' | 'viewer', setCensusSetting = vi.fn()) => {
      answerAsExtension({ entries: ENTRIES, windowStartIsoDay: '2026-03-02' });
      const config = { ...getDefaultConfig(), vitalsDayHours: { day: 7, night: 21 } };
      render(
        <AuthContext.Provider value={createTestAuthValue({ role })}>
          <TableConfigContext.Provider
            value={createCensusTestTableConfigValue({ config, setCensusSetting })}
          >
            <VitalsDetailModal
              patientName="Paciente Sintético Prueba"
              vitalSignsHistory={RECORDS}
              censusDate="2026-03-10"
              birthDate="1970-01-01"
              profile="adult"
              onClose={() => undefined}
              {...STAY}
            />
          </TableConfigContext.Provider>
        </AuthContext.Provider>
      );
      openTab('Presión');
      expect(screen.getByRole('row', { name: /^Día 07:00–20:59/ })).toBeVisible();
      openTab('Balance I/E');
      await screen.findByRole('button', { name: 'Actualizar' });
      return setCensusSetting;
    };

    it('divides every view at the shared hours and lets only an admin change them', async () => {
      await openWith('viewer');
      // 21:00 opens the night, so the vomit of that hour is not in the day.
      expect(screen.getByRole('row', { name: /^10-03 Noche/ })).toHaveTextContent('100');
      press('Opciones');
      expect(screen.getByText('Día 07:00 · Noche 21:00')).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Día 07:00 · Noche 21:00' })).toBeNull();
    });

    it('saves them for everyone and says when it could not', async () => {
      const save = await openWith(
        'admin',
        vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined)
      );
      press('Opciones');
      press('Día 07:00 · Noche 21:00');
      const form = within(screen.getByRole('form', { name: 'Horario de día y noche' }));
      fireEvent.change(form.getByLabelText('Día'), { target: { value: '9' } });
      press('Guardar para todos');
      expect(await screen.findByText('No se pudo guardar')).toBeVisible();
      press('Guardar para todos');
      await waitFor(() => expect(screen.queryByRole('form')).toBeNull());
      expect(save).toHaveBeenLastCalledWith('vitalsDayHours', { day: 9, night: 21 });
    });
  });

  describe('balance kept in HHR', () => {
    const SAVED = {
      days: {
        '2026-03-09': { records: [], until: Date.parse('2026-03-10T00:00:00Z') },
        '2026-03-10': {
          records: [
            {
              key: '9',
              at: Date.parse('2026-03-10T09:00:00Z'),
              kind: 'out',
              name: 'Diuresis',
              isUrine: true,
              ml: 480,
            },
          ],
          until: Date.parse('2026-03-10T12:00:00Z'),
        },
      },
      unread: 0,
      weightKg: 60,
    };
    const openAs = (role: 'nurse_hospital' | 'viewer', encounterId: string) => {
      render(
        <AuthContext.Provider value={createTestAuthValue({ role })}>
          <VitalsDetailModal
            patientName="Paciente Sintético Prueba"
            vitalSignsHistory={RECORDS}
            censusDate="2026-03-10"
            birthDate="1970-01-01"
            profile="adult"
            onClose={() => undefined}
            {...STAY}
            encounterId={encounterId}
          />
        </AuthContext.Provider>
      );
      openTab('Balance I/E');
    };
    const keep = (data: unknown) =>
      vi
        .mocked(getDoc)
        .mockResolvedValue({ exists: () => data !== null, data: () => data } as never);
    const writes = () => vi.mocked(setDoc).mock.calls.map(call => call[1]);
    beforeEach(() => {
      setFirestoreEnabled(true);
      vi.mocked(setDoc).mockReset().mockResolvedValue(undefined);
      vi.spyOn(defaultFirebaseConfigRuntimeAdapter, 'getAuth').mockReturnValue({
        currentUser: { uid: 'user_nurse' },
      } as never);
    });

    it('shows it without the extension, until when it is known and with its weight', async () => {
      keep(SAVED);
      answerAsExtension({ entries: [] }, []);
      openAs('viewer', '142050');
      expect(
        await screen.findByText(
          'Actualiza la extensión de Eloísa para ver el balance por horas. Se muestra lo guardado hasta el 10-03 12:00.'
        )
      ).toBeVisible();
      // Seven days were asked for and only two are known.
      expect(screen.getByText('Hay balance leído desde el 09-03.')).toBeVisible();
      expect(total('Diuresis')).toBe('Diuresis480ml');
      // Four hours from 08:00 to what was known at 12:00.
      expect(screen.getByRole('row', { name: /^10-03 Día/ })).toHaveTextContent('4801202,0');
      press('Opciones');
      expect(screen.getByRole('button', { name: 'Peso 60 kg' })).toBeVisible();
      expect(writes()).toEqual([]);
    });

    it('shows it while Eloísa answers and then keeps what Eloísa says', async () => {
      keep(SAVED);
      const bridge = answerAsExtension({ entries: ENTRIES, windowStartIsoDay: '2026-03-02' });
      const answer = bridge.getMockImplementation()!;
      const waiting: unknown[][] = [];
      bridge.mockImplementation(((...call: unknown[]) => void waiting.push(call)) as never);
      openAs('nurse_hospital', '142051');
      expect(await screen.findByText('Actualizando…')).toBeVisible();
      expect(total('Diuresis')).toBe('Diuresis480ml');
      bridge.mockImplementation(answer);
      await act(async () =>
        waiting.forEach(call => answer(...(call as Parameters<typeof answer>)))
      );
      await screen.findByRole('button', { name: 'Actualizar' });
      expect(total('Diuresis')).toMatch(/^Diuresis250ml/);
      await waitFor(() => expect(writes()).toHaveLength(1));
      expect(writes()[0]).toMatchObject({
        encounterId: '142051',
        days: { '2026-03-10': { records: [{ ml: 600 }, { ml: 250 }, { ml: 100 }] } },
      });
      expect(JSON.stringify(writes())).not.toMatch(/Paciente/);
    });

    it.each(['first', 'last'] as const)(
      'joins the saved days Eloísa no longer gives when Firebase answers %s',
      async order => {
        const old = { ...SAVED.days['2026-03-10'].records[0]!, key: '1' };
        const at = Date.parse('2026-03-01T09:00:00Z');
        const stored = {
          exists: () => true,
          data: () => ({
            ...SAVED,
            days: {
              '2026-03-01': {
                records: [{ ...old, at }],
                until: Date.parse('2026-03-02T00:00:00Z'),
              },
            },
          }),
        };
        let answerStored: (value: unknown) => void = () => undefined;
        vi.mocked(getDoc).mockReturnValue(
          new Promise(resolve => {
            answerStored = resolve;
          }) as never
        );
        const bridge = answerAsExtension({
          entries: [ENTRIES[2]],
          windowStartIsoDay: '2026-03-02',
        });
        const answer = bridge.getMockImplementation()!;
        const waiting: unknown[][] = [];
        if (order === 'first')
          bridge.mockImplementation(((...call: unknown[]) => void waiting.push(call)) as never);
        openAs('viewer', order === 'first' ? '142054' : '142055');
        press('Todo');
        if (order === 'last') await screen.findByRole('button', { name: 'Actualizar' });
        await act(async () => answerStored(stored));
        if (order === 'first') {
          expect(await screen.findByText('Actualizando…')).toBeVisible();
          bridge.mockImplementation(answer);
          await act(async () =>
            waiting.forEach(call => answer(...(call as Parameters<typeof answer>)))
          );
          await screen.findByRole('button', { name: 'Actualizar' });
        }
        // 480 ml of the saved 1st and 250 ml of the 10th, which Eloísa still gives.
        await waitFor(() => expect(total('Diuresis')).toBe('Diuresis730ml'));
      }
    );

    it('says when the weight could not be saved and tries again', async () => {
      keep(null);
      answerAsExtension({ entries: [ENTRIES[2]], windowStartIsoDay: '2026-03-02' });
      vi.mocked(setDoc).mockRejectedValue(new Error('permission-denied'));
      openAs('nurse_hospital', '142056');
      fireEvent.click(await screen.findByRole('button', { name: 'Opciones' }));
      press('Agregar peso');
      fireEvent.change(screen.getByLabelText(/^Peso/), { target: { value: '71' } });
      press('Usar');
      expect(await screen.findByRole('alert')).toHaveTextContent('Peso sin guardar');
      expect(screen.getByRole('button', { name: 'Peso 71 kg' })).toHaveAttribute(
        'title',
        expect.stringContaining('Solo lo ves tú')
      );
      vi.mocked(setDoc).mockResolvedValue(undefined);
      await act(async () => press('Reintentar'));
      expect(screen.queryByRole('alert')).toBeNull();
      expect(writes().at(-1)).toMatchObject({ encounterId: '142056', weightKg: 71 });
    });

    describe('diuresis added by hand', () => {
      const manual: Record<string, Record<string, unknown>> = {};
      beforeEach(() => {
        for (const id of Object.keys(manual)) delete manual[id];
        keep(null);
        vi.mocked(runTransaction)
          .mockReset()
          .mockImplementation((async (
            _db: unknown,
            run: (transaction: unknown) => Promise<unknown>
          ) =>
            run({
              get: async () => ({ data: () => ({ manual: { ...manual } }) }),
              set: (_ref: unknown, data: { manual: typeof manual }) =>
                Object.entries(data.manual).forEach(([id, fields]) => {
                  manual[id] = { ...manual[id], ...fields, voidedAt: fields.voidedBy };
                }),
            })) as never);
      });
      const fill = (day: string, time: string, volume: string) => {
        press('Agregar diuresis');
        const form = within(screen.getByRole('form', { name: 'Agregar diuresis' }));
        fireEvent.change(form.getByLabelText('Fecha'), { target: { value: day } });
        fireEvent.change(form.getByLabelText('Hora'), { target: { value: time } });
        fireEvent.change(form.getByLabelText(/^Diuresis/), { target: { value: volume } });
        press('Guardar');
      };

      it('adds it to the total, marks where it comes from and takes it off on request', async () => {
        answerAsExtension({ entries: [ENTRIES[2]], windowStartIsoDay: '2026-03-02' });
        openAs('nurse_hospital', '142060');
        await screen.findByRole('button', { name: 'Actualizar' });
        vi.mocked(runTransaction).mockRejectedValueOnce(new Error('unavailable'));
        fill('2026-03-10', '16:00', '320');
        expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo confirmar');
        expect(total('Diuresis')).toBe('Diuresis250ml');
        press('Guardar');
        await waitFor(() => expect(total('Diuresis')).toBe('Diuresis570ml'));
        expect(screen.queryByRole('form', { name: 'Agregar diuresis' })).toBeNull();
        expect(panel()).toHaveTextContent('incluye 320 ml agregados en HHR');
        press(/^10-03 Día/);
        press('Quitar 320 ml de las 16:00');
        expect(total('Diuresis')).toBe('Diuresis570ml');
        press('Sí');
        await waitFor(() => expect(total('Diuresis')).toBe('Diuresis250ml'));
        expect(panel()).not.toHaveTextContent('agregados en HHR');
      });

      it('shows it when Eloísa cannot be read and says so', async () => {
        answerAsExtension({ entries: [] }, []);
        openAs('nurse_hospital', '142061');
        expect(await screen.findByRole('alert')).toHaveTextContent('Actualiza la extensión');
        fill('2026-03-10', '16:00', '320');
        await waitFor(() => expect(total('Diuresis')).toBe('Diuresis320ml'));
        expect(screen.getByText(/Solo se muestra lo agregado en HHR\.$/)).toBeVisible();
      });

      it('warns of one that looks like another of Eloísa, and drops the warning with it', async () => {
        answerAsExtension({ entries: [ENTRIES[2]], windowStartIsoDay: '2026-03-02' });
        openAs('nurse_hospital', '142064');
        await screen.findByRole('button', { name: 'Actualizar' });
        press(/^10-03/);
        const [hour, minute] = panel()
          .textContent!.match(/(\d\d):(\d\d) Diuresis/)!
          .slice(1);
        const near = `${hour}:${minute === '00' ? '20' : '00'}`;
        fill('2026-03-10', near, '250');
        expect(await screen.findByText(/^Posible duplicado: 250 ml/)).toHaveTextContent(
          `a las ${near} (HHR) y a las ${hour}:${minute} (Eloísa)`
        );
        press(/^Quitar 250 ml/);
        press('Sí');
        await waitFor(() => expect(screen.queryByText(/^Posible duplicado/)).toBeNull());
      });

      it('says when it was saved outside the period on screen', async () => {
        answerAsExtension({ entries: [ENTRIES[2]], windowStartIsoDay: '2026-03-02' });
        openAs('nurse_hospital', '142062');
        await screen.findByRole('button', { name: 'Actualizar' });
        press('24 h');
        fill('2026-03-08', '16:00', '1.200');
        expect(
          await screen.findByText(
            'Guardada: 1.200 ml el 08-03 a las 16:00. Está fuera del período en pantalla.'
          )
        ).toBeVisible();
      });

      it('finds out that a failed answer did save it, and never changes it in silence', async () => {
        answerAsExtension({ entries: [ENTRIES[2]], windowStartIsoDay: '2026-03-02' });
        openAs('nurse_hospital', '142066');
        await screen.findByRole('button', { name: 'Actualizar' });
        const run = vi.mocked(runTransaction).getMockImplementation()!;
        const arrivesButFails = async (...call: Parameters<typeof run>) => {
          await run(...call);
          throw new Error('unavailable');
        };
        // It arrived, the answer was lost and nothing could be read either.
        vi.mocked(runTransaction).mockImplementationOnce(arrivesButFails as never);
        vi.mocked(getDoc).mockRejectedValueOnce(new Error('offline'));
        fill('2026-03-10', '16:00', '320');
        expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo confirmar');
        fireEvent.change(screen.getByRole('textbox', { name: /^Diuresis/ }), {
          target: { value: '900' },
        });
        press('Guardar');
        expect(
          await screen.findByText(/^Ya se había guardado 320 ml el 10-03 a las 16:00\./)
        ).toBeVisible();
        expect(total('Diuresis')).toBe('Diuresis570ml');
        press('Cancelar');
        // The answer was lost again, but this time it can be read.
        vi.mocked(runTransaction).mockImplementationOnce(arrivesButFails as never);
        vi.mocked(getDoc).mockImplementation((async () => ({
          exists: () => true,
          data: () => ({ manual: { ...manual } }),
        })) as never);
        fill('2026-03-10', '17:00', '100');
        await waitFor(() => expect(total('Diuresis')).toBe('Diuresis670ml'));
        expect(screen.queryByRole('form', { name: 'Agregar diuresis' })).toBeNull();
      });

      it('says that Firebase is slow and still adds it when it answers', async () => {
        answerAsExtension({ entries: [ENTRIES[2]], windowStartIsoDay: '2026-03-02' });
        openAs('nurse_hospital', '142067');
        await screen.findByRole('button', { name: 'Actualizar' });
        const run = vi.mocked(runTransaction).getMockImplementation()!;
        let arrive: () => void = () => undefined;
        vi.mocked(runTransaction).mockImplementationOnce((async (
          ...call: Parameters<typeof run>
        ) => {
          await new Promise<void>(resolve => {
            arrive = resolve;
          });
          return run(...call);
        }) as never);
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
          fill('2026-03-10', '16:00', '320');
          expect(screen.getByRole('button', { name: 'Cancelar' })).toBeDisabled();
          // The transaction starts before the clock moves.
          await act(async () => undefined);
          act(() => void vi.advanceTimersByTime(10_000));
        } finally {
          vi.useRealTimers();
        }
        expect(screen.getByText(/^Firebase aún no responde/)).toBeVisible();
        press('Cerrar');
        expect(runTransaction).toHaveBeenCalledTimes(1);
        expect(total('Diuresis')).toBe('Diuresis250ml');
        await act(async () => arrive());
        await waitFor(() => expect(total('Diuresis')).toBe('Diuresis570ml'));
      });

      it('never saves the hour shown before one typed wrong', async () => {
        answerAsExtension({ entries: [ENTRIES[2]], windowStartIsoDay: '2026-03-02' });
        openAs('nurse_hospital', '142065');
        await screen.findByRole('button', { name: 'Actualizar' });
        vi.mocked(runTransaction).mockRejectedValueOnce(new Error('unavailable'));
        fill('2026-03-10', '16:00', '320');
        expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo confirmar');
        vi.mocked(runTransaction).mockClear();
        fireEvent.change(screen.getByLabelText('Hora'), { target: { value: '29:70' } });
        fireEvent.blur(screen.getByLabelText('Hora'));
        press('Guardar');
        await act(async () => undefined);
        expect(runTransaction).not.toHaveBeenCalled();
        expect(screen.getByRole('form', { name: 'Agregar diuresis' })).toBeVisible();
      });

      it('lets others read it and not change it', async () => {
        keep({ manual: { x: { at: Date.parse('2026-03-10T16:00:00Z'), ml: 320 } } });
        answerAsExtension({ entries: [ENTRIES[2]], windowStartIsoDay: '2026-03-02' });
        openAs('viewer', '142063');
        await waitFor(() => expect(total('Diuresis')).toBe('Diuresis570ml'));
        expect(screen.queryByRole('button', { name: 'Agregar diuresis' })).toBeNull();
        press(/^10-03 Día/);
        expect(screen.getByText('HHR')).toBeVisible();
        expect(screen.queryByRole('button', { name: /^Quitar/ })).toBeNull();
      });
    });

    it.each(['nurse_hospital', 'viewer'] as const)(
      'keeps the weight for everyone only when the role may write: %s',
      async role => {
        keep(null);
        answerAsExtension({ entries: [ENTRIES[2]], windowStartIsoDay: '2026-03-02' });
        openAs(role, role === 'viewer' ? '142052' : '142053');
        fireEvent.click(await screen.findByRole('button', { name: 'Opciones' }));
        press('Agregar peso');
        fireEvent.change(screen.getByLabelText(/^Peso/), { target: { value: '71' } });
        press('Usar');
        expect(screen.getByRole('button', { name: 'Peso 71 kg' })).toBeVisible();
        await act(async () => undefined);
        expect(
          writes().filter(data => (data as { weightKg?: number }).weightKg === 71)
        ).toHaveLength(role === 'viewer' ? 0 : 1);
      }
    );
  });

  it('has no tab without an Eloísa encounter', () => {
    show();
    expect(screen.queryByRole('tab', { name: 'Balance I/E' })).toBeNull();
  });
});
