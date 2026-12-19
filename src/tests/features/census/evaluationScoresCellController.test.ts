import { describe, expect, it } from 'vitest';
import {
  buildScoresCellModel,
  dedupeScoreHistory,
  resolveAgeYears,
} from '@/features/census/controllers/evaluationScoresCellController';
import type { PatientData } from '@/types/domain/patient';
import type { EvaluationScoreEntry } from '@/types/domain/evaluationScores';

const entry = (over: Partial<EvaluationScoreEntry>): EvaluationScoreEntry => ({
  code: 'BRADEN',
  name: 'Escala de riesgo UPP (Braden)',
  encounterEventId: 1,
  total: 17,
  severity: 'Riesgo bajo',
  recordedDate: '2026-07-10',
  recordedAt: '10-07-2026 08:00:00 -06:00',
  ...over,
});

const patient = (over: Partial<PatientData> = {}): PatientData =>
  ({ patientName: 'Ana Perez', rut: '1-9', age: '59', ...over }) as unknown as PatientData;

describe('resolveAgeYears', () => {
  it('prefers birthDate (age at the census day) over the stored age string', () => {
    const p = patient({ birthDate: '2011-08-01', age: '99' });
    expect(resolveAgeYears(p, '2026-07-10')).toBe(14); // birthday not reached yet → pediatric
    expect(resolveAgeYears(p, '2026-08-01')).toBe(15); // birthday → adult
  });

  it('falls back to the age string and returns null when unparseable', () => {
    expect(resolveAgeYears(patient({ age: '77' }), '2026-07-10')).toBe(77);
    expect(resolveAgeYears(patient({ age: '' }), '2026-07-10')).toBeNull();
  });

  it.each([
    ['29d', 0],
    ['11m', 0],
    ['3m 8d', 0],
    ['20m', 1],
    ['2a 4m', 2],
    ['16a', 16],
    ['60 año(s), 3 mes(es)', 60],
    ['3 meses', 0],
    ['45 a.', 45],
    ['45 años.', 45],
    ['RN', null],
  ])('reads the unit of the stored age text %j as completed years', (age, years) => {
    expect(resolveAgeYears(patient({ age }), '2026-07-10')).toBe(years);
  });
});

describe('buildScoresCellModel — Braden countdown', () => {
  it.each([
    ['2026-07-12', '5d', 'Faltan 5 días para repetir la escala', 'ok'],
    ['2026-07-16', '1d', 'Falta 1 día para repetir la escala', 'ok'],
    ['2026-07-17', 'hoy', 'Reaplicar hoy', 'due'],
    ['2026-07-18', '-1d', 'Vencida hace 1 día — reaplicar', 'overdue'],
    ['2026-07-19', '-2d', 'Vencida hace 2 días — reaplicar', 'overdue'],
  ])('Braden del 10 de julio al consultar el %s', (day, chipCountdown, countdownLabel, urgency) => {
    const model = buildScoresCellModel(patient({ evaluationScores: { braden: entry({}) } }), day);
    expect(model.braden).toMatchObject({
      assessment: { riskLevel: 'bajo', reapplication: { urgency } },
      displayLevel: 'bajo',
      severityLabel: 'Riesgo bajo',
      chipCountdown,
      countdownLabel,
    });
  });

  it('shows the Eloísa classification without changing HHR reapplication policy', () => {
    // Adult Braden 14 is locally "medio" (every 3 days), while Eloísa reports "Riesgo alto".
    const model = buildScoresCellModel(
      patient({
        evaluationScores: {
          braden: entry({ total: 14, severity: 'Riesgo alto', recordedDate: '2026-07-10' }),
        },
      }),
      '2026-07-11'
    );

    expect(model.braden?.displayLevel).toBe('alto');
    expect(model.braden?.severityLabel).toBe('Riesgo alto');
    expect(model.braden?.assessment.riskLevel).toBe('medio');
    expect(model.braden?.assessment.conducta.aplicacion).toBe('Cada 3 días');
    expect(model.braden?.chipCountdown).toBe('2d');
  });

  it('falls back to the local presentation only when Eloísa has no classification', () => {
    const model = buildScoresCellModel(
      patient({ evaluationScores: { braden: entry({ total: 17, severity: null }) } }),
      '2026-07-10'
    );

    expect(model.braden?.displayLevel).toBe('bajo');
    expect(model.braden?.severityLabel).toBe('Riesgo Bajo');
  });

  it('keeps an unknown Eloísa label neutral instead of inventing a classification', () => {
    const model = buildScoresCellModel(
      patient({ evaluationScores: { braden: entry({ total: 17, severity: 'No interpretable' }) } }),
      '2026-07-10'
    );

    expect(model.braden?.displayLevel).toBeNull();
    expect(model.braden?.severityLabel).toBe('No interpretable');
    expect(model.braden?.assessment.riskLevel).toBe('bajo');
  });

  it('uses the latest application date independently from the selected same-day result', () => {
    const model = buildScoresCellModel(
      patient({
        evaluationScores: {
          braden: entry({
            total: 17,
            severity: 'Riesgo bajo',
            recordedDate: '2026-07-22',
            latestApplication: {
              recordedDate: '2026-07-23',
              recordedAt: '2026-07-23T13:00:00',
              archived: true,
            },
          }),
        },
      }),
      '2026-07-26'
    );

    expect(model.braden?.assessment.riskLevel).toBe('bajo');
    expect(model.braden?.application).toMatchObject({ recordedDate: '2026-07-23', archived: true });
    expect(model.braden?.chipCountdown).toBe('4d');
    expect(model.braden?.assessment.reapplication.urgency).toBe('ok');
  });

  it('repairs a stale application clock from a newer same-score history entry', () => {
    const current = entry({
      total: 11,
      severity: 'Riesgo alto',
      recordedDate: '2026-07-23',
      latestApplication: {
        recordedDate: '2026-07-23',
        recordedAt: '2026-07-23T13:00:00',
      },
    });
    const reappliedToday = entry({
      encounterEventId: 20260726130119,
      total: 11,
      severity: 'Riesgo alto',
      recordedDate: '2026-07-26',
      recordedAt: '2026-07-26T13:01:19',
      author: 'Nicole Palma',
    });

    const model = buildScoresCellModel(
      patient({ evaluationScores: { braden: current, history: [reappliedToday] } }),
      '2026-07-26'
    );

    expect(model.braden?.application).toMatchObject({
      recordedDate: '2026-07-26',
      author: 'Nicole Palma',
    });
    expect(model.braden?.chipCountdown).toBe('1d');
  });

  it('advances the cadence when a newer completed application has a different score', () => {
    const visibleResult = entry({
      total: 17,
      severity: 'Riesgo bajo',
      recordedDate: '2026-07-23',
      recordedAt: '2026-07-23T11:00:00',
      latestApplication: {
        recordedDate: '2026-07-23',
        recordedAt: '2026-07-23T11:00:00',
      },
    });
    const laterHiddenApplication = entry({
      encounterEventId: 20260724130000,
      total: 11,
      severity: 'Riesgo alto',
      recordedDate: '2026-07-24',
      recordedAt: '2026-07-24T13:00:00',
      author: 'Nicole Palma',
      archived: true,
    });

    const model = buildScoresCellModel(
      patient({
        evaluationScores: { braden: visibleResult, history: [laterHiddenApplication] },
      }),
      '2026-07-26'
    );

    expect(model.braden?.total).toBe(17);
    expect(model.braden?.application).toMatchObject({
      recordedDate: '2026-07-24',
      author: 'Nicole Palma',
      archived: true,
    });
    expect(model.braden?.chipCountdown).toBe('5d');
  });

  it('without a birth date, a 20-month-old uses the pediatric band and a 16-year-old the adult one', () => {
    const at = (age: string) =>
      buildScoresCellModel(
        patient({ age, evaluationScores: { braden: entry({ total: 15, severity: '' }) } }),
        '2026-07-10'
      ).braden?.assessment.riskLevel;
    expect(at('20m')).toBe('medio');
    expect(at('16a')).toBe('bajo');
    expect(at('45 a.')).toBe('bajo');
  });

  it('uses the pediatric band: Braden 15 at age 8 is riesgo medio (cada 3 días)', () => {
    const model = buildScoresCellModel(
      patient({ age: '8', evaluationScores: { braden: entry({ total: 15 }) } }),
      '2026-07-10'
    );
    expect(model.braden?.assessment.riskLevel).toBe('medio');
    expect(model.braden?.assessment.conducta.aplicacion).toBe('Cada 3 días');
  });
});

describe('buildScoresCellModel — Downton and history', () => {
  it('combina copias exactas de la misma aplicación y conserva la primera atribución', () => {
    const first = entry({
      code: 'DOWNTON',
      sourceOrder: 1,
      recordedAt: '2026-07-10T08:00:00',
      author: 'Profesional A',
    });
    const second = {
      ...first,
      sourceOrder: 2,
      recordedAt: '10-07-2026 08:00:00 -06:00',
      author: 'Profesional B',
    };
    expect(dedupeScoreHistory([first, second])).toMatchObject([
      { author: first.author, sourceOrder: 1 },
    ]);
  });

  it('conserva dos aplicaciones con respuestas contradictorias aunque coincidan la hora y el total', () => {
    const first = entry({
      code: 'DOWNTON',
      total: 3,
      recordedAt: '2026-07-10T08:00:00',
      items: [{ id: 'DOWNTON_A', label: 'A', value: '1', valueName: 'Sí' }],
    });
    const second = {
      ...first,
      recordedAt: '10-07-2026 08:00:00 -06:00',
      items: [{ id: 'DOWNTON_A', label: 'A', value: '0', valueName: 'No' }],
    };
    expect(dedupeScoreHistory([first, second])).toEqual([first, second]);
  });

  it.each(['08:00', '25:00:00'])('no fusiona horas ambiguas o inválidas (%s)', time => {
    const first = entry({ code: 'DOWNTON', sourceOrder: 1, recordedAt: `2026-07-10T${time}` });
    const second = { ...first, sourceOrder: 2, recordedAt: `10-07-2026 ${time} -06:00` };
    expect(dedupeScoreHistory([first, second])).toEqual([first, second]);
  });

  it('collapses minute/second copies for display but preserves precise genuine repeats', () => {
    const minuteCopy = entry({
      code: 'DOWNTON',
      total: 3,
      recordedDate: '2026-07-26',
      recordedAt: '26-07-2026 13:01',
      author: 'Nicole Palma',
      authorRole: '',
    });
    const preciseCopy = entry({
      code: 'DOWNTON',
      encounterEventId: 20260726130119,
      total: 3,
      recordedDate: '2026-07-26',
      recordedAt: '2026-07-26T13:01:19',
      author: 'Nicole Palma',
      authorRole: 'Enfermera(o)',
    });
    const genuineRepeat = entry({
      code: 'DOWNTON',
      encounterEventId: 20260726130148,
      total: 3,
      recordedDate: '2026-07-26',
      recordedAt: '2026-07-26T13:01:48',
      author: 'Nicole Palma',
      authorRole: 'Enfermera(o)',
    });

    const deduped = dedupeScoreHistory([minuteCopy, preciseCopy, genuineRepeat]);

    expect(deduped).toHaveLength(2);
    expect(deduped[0]).toMatchObject({
      encounterEventId: 20260726130119,
      authorRole: 'Enfermera(o)',
    });
    expect(deduped[1].encounterEventId).toBe(20260726130148);
  });

  it('maps Downton severity text to a level for coloring', () => {
    const downton = entry({ code: 'DOWNTON', total: 5, severity: 'Riesgo alto' });
    const model = buildScoresCellModel(patient({ evaluationScores: { downton } }), '2026-07-10');
    expect(model.downton?.displayLevel).toBe('alto');
    expect(model.hasAny).toBe(true);
    expect(model.braden).toBeNull();
  });

  it('shows Eloísa Downton wording and keeps an unknown cadence unchanged', () => {
    const downton = entry({ code: 'DOWNTON', total: 0, severity: 'Sin riesgo' });
    const model = buildScoresCellModel(patient({ evaluationScores: { downton } }), '2026-07-10');

    expect(model.downton?.displayLevel).toBe('bajo');
    expect(model.downton?.severityLabel).toBe('Sin riesgo');
    expect(model.downton?.reapplication).toBeNull();
  });

  it('Downton follows the same reapplication cadence as Braden (alto → diario) and drives the alert', () => {
    // Downton alto recorded on the 10th, viewed on the 11th → due today (cadencia diaria).
    const downton = entry({
      code: 'DOWNTON',
      total: 5,
      severity: 'Riesgo alto',
      recordedDate: '2026-07-10',
    });
    const model = buildScoresCellModel(patient({ evaluationScores: { downton } }), '2026-07-11');
    expect(model.downton?.reapplication?.urgency).toBe('due');
    expect(model.downton?.chipCountdown).toBe('hoy');
    expect(model.downton?.countdownLabel).toBe('Reaplicar hoy');

    // Riesgo bajo → cada 7 días: recorded 10th, viewed 11th → 6 days left, no alert.
    const bajo = entry({
      code: 'DOWNTON',
      total: 1,
      severity: 'Riesgo bajo',
      recordedDate: '2026-07-10',
    });
    const calm = buildScoresCellModel(
      patient({ evaluationScores: { downton: bajo } }),
      '2026-07-11'
    );
    expect(calm.downton?.chipCountdown).toBe('6d');
    expect(calm.downton?.reapplication?.urgency).toBe('ok');
  });

  it('maps an imported CUDYR to a band and marks the cell as having content', () => {
    const model = buildScoresCellModel(
      patient({
        evaluationScores: {
          cudyr: { category: 'D3', recordedDate: '2026-07-10', source: 'Eloísa (Rayen)' },
        },
      }),
      '2026-07-10'
    );
    expect(model.cudyr?.category).toBe('D3');
    expect(model.cudyr?.band).toBe('D');
    expect(model.hasAny).toBe(true);
    expect(model.braden).toBeNull();
  });

  it('hides a stale or zero CUDYR that does not belong to the selected census', () => {
    const stale = buildScoresCellModel(
      patient({
        evaluationScores: {
          cudyr: { category: 'C1', recordedDate: '2026-07-15', source: 'Eloísa' },
        },
      }),
      '2026-07-16'
    );
    const zero = buildScoresCellModel(
      patient({
        evaluationScores: {
          cudyr: { category: '0', recordedDate: '2026-07-16', source: 'Eloísa' },
        },
      }),
      '2026-07-16'
    );

    expect(stale.cudyr).toBeNull();
    expect(zero.cudyr).toBeNull();
  });

  it('hides a legacy CUDYR misdated as 16-jul when its 08:37 timestamp belongs to census 15-jul', () => {
    const model = buildScoresCellModel(
      patient({
        evaluationScores: {
          cudyr: {
            category: 'C1',
            recordedDate: '2026-07-16',
            recordedAt: '2026-07-16T14:37:00+00:00',
            source: 'Eloísa',
          },
        },
      }),
      '2026-07-16'
    );

    expect(model.cudyr).toBeNull();
  });

  it('exposes the unified history and handles a patient without scores', () => {
    const history = [
      entry({ encounterEventId: 2, recordedAt: '2026-07-10T08:00:00' }),
      entry({ encounterEventId: 1, recordedAt: '2026-07-10T08:05:00' }),
    ];
    const withHistory = buildScoresCellModel(
      patient({ evaluationScores: { braden: entry({}), history } }),
      '2026-07-10'
    );
    expect(withHistory.history).toHaveLength(2);

    const archivedOnly = buildScoresCellModel(
      patient({ evaluationScores: { history: [entry({ archived: true })] } }),
      '2026-07-10'
    );
    expect(archivedOnly.hasAny).toBe(true);
    expect(archivedOnly.braden).toBeNull();

    const empty = buildScoresCellModel(patient(), '2026-07-10');
    expect(empty.hasAny).toBe(false);
  });

  it('does not expose future history in a backdated census row', () => {
    const model = buildScoresCellModel(
      patient({
        evaluationScores: {
          history: [
            entry({
              recordedDate: '2026-07-11',
              recordedAt: '11-07-2026 08:00:00 -06:00',
              archived: true,
            }),
          ],
        },
      }),
      '2026-07-10'
    );

    expect(model.history).toEqual([]);
    expect(model.hasAny).toBe(false);
  });

  it('memoizes derived models across unrelated patient edits while invalidating when age or day changes', () => {
    const scores = { braden: entry({ total: 14, severity: 'Riesgo moderado' }) };
    const first = buildScoresCellModel(
      patient({ pathology: 'Neumonía', age: '65', evaluationScores: scores }),
      '2026-07-10'
    );
    const afterUnrelatedEdit = buildScoresCellModel(
      patient({ pathology: 'Neumonía comunitaria', age: '65', evaluationScores: scores }),
      '2026-07-10'
    );
    const afterAgeChange = buildScoresCellModel(
      patient({ pathology: 'Neumonía comunitaria', age: '4', evaluationScores: scores }),
      '2026-07-10'
    );

    expect(afterUnrelatedEdit).toBe(first);
    expect(afterAgeChange).not.toBe(first);
  });
});
