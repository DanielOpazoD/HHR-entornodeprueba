// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VitalsDetailModal } from '@/features/census/components/patient-row/VitalsDetailModal';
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
    expect(screen.getByText('3 controles · 4 guardados')).toBeVisible();
    expect(screen.getByRole('tab', { name: 'Tabla' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('button', { name: '7 d' })).toHaveAttribute('aria-pressed', 'true');
    expect(columns()).toEqual(['Hora', 'PA', 'FC', 'SatO₂', 'T°']);

    press('Todo');
    expect(screen.getByText('4 controles · 4 guardados')).toBeVisible();
    expect(columns()).toEqual(['Hora', 'PA', 'FC', 'SatO₂', 'T°', 'HGT', 'Ins.']);
    expect(screen.getByRole('cell', { name: '6 UI CSI' })).toBeVisible();
    press('12 h');
    expect(screen.getByText('1 control · 4 guardados')).toBeVisible();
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

  it('filters by two dates and says when a period is empty', () => {
    show(RECORDS.slice(2));
    press('Fechas');
    expect(screen.getByLabelText('Desde')).toHaveValue('2026-02-20');
    fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '2026-03-01' } });
    expect(screen.getByText('1 control · 2 guardados')).toBeVisible();
    press('24 h');
    expect(screen.getByRole('tabpanel')).toHaveTextContent(
      'Sin controles en las últimas 24 horas. El último es del 08-03-2026 08:00.'
    );
    expect(screen.queryByRole('button', { name: 'Imprimir' })).toBeNull();
    press('Ver todo');
    expect(screen.getByText('2 controles · 2 guardados')).toBeVisible();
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

  it('says that only the latest 48 controls are kept once that limit is reached', () => {
    show(
      Array.from({ length: 48 }, (_, index) =>
        reading(
          '2026-03-10',
          `${String(23 - Math.floor(index / 2)).padStart(2, '0')}:${index % 2 ? '00' : '30'}`
        )
      )
    );
    expect(screen.getByText('48 controles · 48 guardados (máximo 48)')).toBeVisible();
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
  history: Record<string, unknown>,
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
    if (message.type === 'HHR_RAYEN_HISTORY_SCALES_REQUEST') {
      reply({ type: 'HHR_RAYEN_HISTORY_SCALES_RESULT', events: [], ...history });
    }
    if (message.type === 'HHR_RAYEN_FLUID_BALANCE_REQUEST') {
      reply({ type: 'HHR_RAYEN_FLUID_BALANCE_RESULT', censusDate: message.fecha, ...history });
    }
    if (message.type === 'HHR_RAYEN_REQUEST_SYNC_BUNDLE') {
      reply({ type: 'HHR_RAYEN_IMPORT_ERROR', requestId: message.requestId });
    }
  }) as typeof window.postMessage);
describe('whole stay read from Eloísa', () => {
  const STAY = { encounterId: '142040', admissionDate: '2026-02-01' };
  const event = (id: string, at: string, value: string) => ({
    encounterEventId: id,
    publishDatetime: at,
    vitalSignObsResume: [{ LABEL: 'Fre. Cardíaca', VALUE: value, PUBLISH_DATE: at }],
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('adds the older controls of this stay up to the census day and shows them all', async () => {
    const bridge = answerAsExtension({
      vitalEvents: [
        event('1', '2026-02-03T08:00:00', '61 lpm'),
        event('2', '2026-01-20T08:00:00', '62 lpm'),
        event('3', '2026-03-12T08:00:00', '63 lpm'),
      ],
      coverageWindowStartIsoDay: '2026-02-01',
    });
    show(RECORDS, STAY);
    press('Traer toda la estadía');
    expect(
      await screen.findByText(/^5 controles · 5 en la estadía, leída en Eloísa \d\d:\d\d$/)
    ).toBeVisible();
    expect(screen.getByRole('cell', { name: '61' })).toBeVisible();
    expect(screen.queryByRole('cell', { name: /6[23]$/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Traer toda la estadía' })).toBeNull();
    const request = bridge.mock.calls
      .map(call => call[0] as Record<string, unknown>)
      .find(message => message.type === 'HHR_RAYEN_HISTORY_SCALES_REQUEST');
    expect(request).toMatchObject({ encId: '142040', censusDate: '2026-03-10' });
  });

  it('warns when Eloísa does not confirm the whole stay', async () => {
    answerAsExtension({ vitalEvents: [], partialVitals: true });
    show(RECORDS, STAY);
    press('Traer toda la estadía');
    expect(await screen.findByText(/puede faltar algún control/)).toBeVisible();
  });

  it('keeps the stored controls when the read fails and lets one retry or cancel', async () => {
    const bridge = answerAsExtension({
      error: 'Lectura sintética fallida',
      errorCode: 'unexpected',
    });
    show(RECORDS, STAY);
    press('Traer toda la estadía');
    expect(await screen.findByRole('alert')).toHaveTextContent('Lectura sintética fallida');
    expect(screen.getByText('3 controles · 4 guardados')).toBeVisible();

    bridge.mockImplementation(() => undefined);
    press('Reintentar');
    expect(screen.getByText('Leyendo en Eloísa…')).toBeVisible();
    await act(async () => press('Cancelar'));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Traer toda la estadía' })).toBeVisible()
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('offers nothing to fetch without an encounter and an admission day', () => {
    show(RECORDS, { encounterId: '142040', admissionDate: '' });
    expect(screen.queryByRole('button', { name: 'Traer toda la estadía' })).toBeNull();
  });
});

describe('fluid balance read from Eloísa', () => {
  const STAY = { encounterId: '142040', admissionDate: '2026-02-01' };
  const fluid = (id: number, at: string, name: string, ml: number) => ({
    id,
    regDatetime: `${at}:00-05:00`,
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
  const total = (label: string) =>
    within(screen.getByRole('tabpanel')).getAllByText(label)[0]!.parentElement?.textContent;
  afterEach(() => vi.restoreAllMocks());

  it('reads when the tab opens, once, and lets one change the window without asking again', async () => {
    const bridge = answerAsExtension({ entries: ENTRIES, windowStartIsoDay: '2026-03-02' });
    show(RECORDS, STAY);
    expect(requests(bridge)).toHaveLength(0);
    openTab('Balance');
    expect(await screen.findByText(/^4 registros en ml/)).toBeVisible();
    expect(requests(bridge)).toEqual([
      expect.objectContaining({ encId: '142040', fecha: '2026-03-10', lookbackDays: 8 }),
    ]);
    // The vital signs actions would copy and print something else.
    expect(screen.queryByRole('button', { name: 'Imprimir' })).toBeNull();

    fireEvent.click(
      within(screen.getByRole('group', { name: 'Período' })).getByRole('button', { name: '24 h' })
    );
    expect(screen.getByRole('row', { name: /^10-03 Día/ })).toHaveTextContent('600250+350+350');
    expect(screen.getByRole('row', { name: /^10-03 Noche/ })).toHaveTextContent('—100−100+250');
    press('10-03 Día');
    expect(screen.getByText('Diuresis', { selector: 'li' })).toHaveTextContent(
      '14:00 Diuresis −250'
    );

    press('Solo diuresis');
    expect(total('Ingresos − diuresis')).toBe('Ingresos − diuresis+350ml');
    press('1 h');
    expect(screen.getAllByText('sin registros')).toHaveLength(22);
    openTab('Tabla');
    openTab('Balance');
    expect(screen.getByText(/registros en ml/)).toBeVisible();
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
    openTab('Balance');
    expect(await screen.findByRole('note')).toHaveTextContent(
      'Un registro de Eloísa sin hora, tipo o volumen legible no está sumado.'
    );
    expect(total('Egresos')).not.toMatch(/\d/);
    expect(screen.getAllByText('Balance', { selector: 'dt' })[0]!.parentElement).toHaveTextContent(
      'Balance—ml'
    );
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

  it('cancels and reads again only when asked', async () => {
    const bridge = answerAsExtension({ entries: ENTRIES, windowStartIsoDay: '2026-03-02' });
    const answer = bridge.getMockImplementation()!;
    bridge.mockImplementation(() => undefined);
    show(RECORDS, STAY);
    openTab('Balance');
    await act(async () => press('Cancelar'));
    expect(screen.getByText('Lectura cancelada.')).toBeVisible();
    bridge.mockImplementation(answer);
    press('Leer');
    expect(await screen.findByText(/^4 registros en ml/)).toBeVisible();
  });

  it('has no tab without an Eloísa encounter', () => {
    show();
    expect(screen.queryByRole('tab', { name: 'Balance' })).toBeNull();
  });
});
