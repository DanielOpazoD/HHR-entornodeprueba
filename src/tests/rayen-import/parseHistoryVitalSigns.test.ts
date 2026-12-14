import { describe, expect, it, vi } from 'vitest';
import {
  mergeVitalSources,
  parseHistoryVitalSigns,
} from '@/features/rayen-import/mapping/parseHistoryVitalSigns';
import { mapHistoryScalesPayload } from '@/features/rayen-import/bridge/patientClinicalBundleChannel';
import { runClinicalFill } from '@/features/rayen-import/clinicalFillRunner';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { PatientStatus, Specialty } from '@/types/domain/patientClassification';
import type { PatientVitalSigns } from '@/types/domain/vitalSigns';
import { DataFactory } from '@/tests/factories/DataFactory';

const makePatient = (overrides: Partial<PatientData> = {}): PatientData => ({
  bedId: 'R1',
  isBlocked: false,
  bedMode: 'Cama',
  hasCompanionCrib: false,
  patientName: 'PACIENTE SINTETICO',
  rut: '11.111.111-1',
  age: '45a',
  pathology: 'Neumonia',
  specialty: Specialty.MEDICINA,
  status: PatientStatus.ESTABLE,
  admissionDate: '2026-12-08',
  hasWristband: true,
  devices: [],
  surgicalComplication: false,
  isUPC: false,
  clinicalEpisodeId: '141180',
  ...overrides,
});

const makeRecord = (patient: PatientData): DailyRecord =>
  DataFactory.createMockDailyRecord('2026-12-09', {
    beds: { R1: patient },
    lastUpdated: '2026-12-09T12:00:00.000Z',
  });

describe('parseHistoryVitalSigns', () => {
  it('agrupa parámetros del mismo control, separa horas distintas del mismo evento, calcula PAM y omite archivados/tachados', () => {
    const vitals = parseHistoryVitalSigns([
      {
        encounterEventId: '8812',
        publishDatetime: '2026-12-09T11:30:00',
        vitalSignObsResume: [
          {
            LABEL: 'Presión',
            VALUE: '124/76.',
            PUBLISH_DATE: '2026-12-09T10:00:00',
            HCP_NAME: 'Enf. Demo',
            PRACTITIONER_ROLE: 'Enfermera(o)',
            OBSERVATIONS: 'Paciente tranquilo',
          },
          {
            LABEL: 'Fre. Cardíaca',
            VALUE: '78 lpm:',
            PUBLISH_DATE: '2026-12-09T10:00:00',
            HCP_NAME: 'Enf. Demo',
          },
          {
            LABEL: 'Fre. Cardíaca',
            VALUE: '82 lpm',
            PUBLISH_DATE: '2026-12-09T11:30:00',
            HCP_NAME: 'Enf. Demo',
          },
          {
            LABEL: 'Saturación (%)',
            VALUE: '98',
            PUBLISH_DATE: '2026-12-09T11:30:00',
            HCP_NAME: 'Enf. Demo',
          },
          {
            LABEL: 'T° Axilar (°C)',
            VALUE: '37.9',
            PUBLISH_DATE: '2026-12-09T11:30:00',
            ARCHIVED: true,
          },
          {
            LABEL: 'Fre. Respiratoria',
            VALUE: '24',
            PUBLISH_DATE: '2026-12-09T11:30:00',
            IS_CROSSED_OUT: 1,
          },
        ],
        evaluationInstrumentsResume: [
          {
            FORM_NAME: 'Control de signos vitales',
            LABEL: 'T° Axilar (°C)',
            VALUE: '36,5',
            MCAM_ID: 'global_TempAxilar',
            PUBLISH_DATE_HCP_NAME: '09-12-2026 - 11:30 - Enf. Demo - Enfermera(o)',
            PRACTITIONER_ROLE: 'Enfermera(o)',
          },
          {
            FORM_NAME: 'Escala de Braden',
            LABEL: 'Puntaje Total',
            VALUE: '18',
            PUBLISH_DATE_HCP_NAME: '09-12-2026 - 11:30 - Enf. Demo - Enfermera(o)',
          },
        ],
      },
    ]);

    expect(vitals).toHaveLength(2);
    expect(vitals[0]).toMatchObject({
      recordedDate: '2026-12-09',
      recordedAt: '09-12-2026 11:30',
      heartRate: 82,
      spo2: 98,
      temperature: 36.5,
      respiratoryRate: null,
      author: 'Enf. Demo',
      authorRole: 'Enfermera(o)',
    });
    // Dos horas distintas dentro del mismo evento reciben ids deterministas distintos para no
    // pisarse entre sí y reemplazar limpiamente ante actualizaciones posteriores.
    expect(vitals[0]?.sourceEventId).toBe('8812@09-12-2026 11:30');
    expect(vitals[1]?.sourceEventId).toBe('8812@09-12-2026 10:00');

    expect(vitals[1]).toMatchObject({
      recordedDate: '2026-12-09',
      recordedAt: '09-12-2026 10:00',
      systolic: 124,
      diastolic: 76,
      meanArterialPressure: 92,
      heartRate: 78,
      observations: 'Paciente tranquilo',
      author: 'Enf. Demo',
      authorRole: 'Enfermera(o)',
    });
  });

  it('conserva sourceEventId cuando el evento produce un único control horario', () => {
    const vitals = parseHistoryVitalSigns([
      {
        encounterEventId: '9910',
        publishDatetime: '2026-12-09T08:15:00',
        vitalSignObsResume: [
          {
            LABEL: 'Presión Arterial Sistólica',
            VALUE: '120',
            PUBLISH_DATE: '2026-12-09T08:15:00',
          },
          {
            LABEL: 'Presión Arterial Diastólica',
            VALUE: '80',
            PUBLISH_DATE: '2026-12-09T08:15:00',
          },
          { LABEL: 'HGT', VALUE: '112 mg/dL', PUBLISH_DATE: '2026-12-09T08:15:00' },
        ],
      },
    ]);

    expect(vitals).toHaveLength(1);
    expect(vitals[0]).toMatchObject({
      sourceEventId: '9910',
      recordedDate: '2026-12-09',
      recordedAt: '09-12-2026 08:15',
      systolic: 120,
      diastolic: 80,
      meanArterialPressure: 93,
      hgt: 112,
    });
  });
});

describe('mergeVitalSources', () => {
  const baseVital = (overrides: Partial<PatientVitalSigns>): PatientVitalSigns => ({
    recordedDate: '2026-12-09',
    recordedAt: '09-12-2026 10:00',
    systolic: null,
    diastolic: null,
    meanArterialPressure: null,
    heartRate: null,
    spo2: null,
    temperature: null,
    respiratoryRate: null,
    painEva: null,
    hgt: null,
    insulinUnits: null,
    insulinQuadrant: null,
    observations: null,
    author: '',
    authorRole: '',
    ...overrides,
  });

  it('separa dos eventos del mismo minuto y une cada formulario por evento aunque se publique más tarde', () => {
    const history = parseHistoryVitalSigns(
      ['41', '42'].map((encounterEventId, i) => ({
        encounterEventId,
        publishDatetime: '2026-12-09T10:00:00',
        vitalSignObsResume: [{ LABEL: 'HGT', VALUE: String(120 + i) }],
      }))
    );
    expect(history).toHaveLength(2);
    const forms = [
      baseVital({ sourceEventId: '42', recordedAt: '09-12-2026 09:45', painEva: 0 }),
      baseVital({ sourceEventId: '41', recordedAt: '09-12-2026 09:25', hgt: 111 }),
    ];
    expect(mergeVitalSources(forms, history)).toEqual([{ ...forms[0], hgt: 121 }, forms[1]]);
  });

  it('no añade insulina a otro evento por compartir minuto ni adivina ante una hora ambigua', () => {
    const a = baseVital({ sourceEventId: '41', hgt: 123 });
    const b = baseVital({ sourceEventId: '42', insulinUnits: 4 });
    const legacy = baseVital({ heartRate: 77 });
    expect(mergeVitalSources([a], [b])).toEqual([a, b]);
    expect(mergeVitalSources([a, b], [legacy])).toEqual([a, b, legacy]);
    expect(mergeVitalSources([legacy], [a, b])).toEqual([legacy, a, b]);
  });

  it('reserva el formulario para la coincidencia exacta aunque primero llegue un control sin id', () => {
    const form = baseVital({ sourceEventId: '41', hgt: 123 });
    const exact = baseVital({ sourceEventId: '41', recordedAt: '09-12-2026 10:32', painEva: 0 });
    const legacy = baseVital({ insulinUnits: 4 });
    for (const rows of [
      [legacy, exact],
      [exact, legacy],
    ]) {
      expect(mergeVitalSources([form], rows)).toEqual([{ ...form, painEva: 0 }, legacy]);
    }
  });

  it('une controles distintos y enriquece campos faltantes cuando coinciden en sello u origen', () => {
    const formVitals = [
      baseVital({
        sourceEventId: '500',
        recordedAt: '09-12-2026 08:00',
        systolic: 118,
        diastolic: 74,
        meanArterialPressure: 89,
      }),
    ];
    const historyVitals = [
      baseVital({
        recordedAt: '09-12-2026 08:00',
        systolic: 120,
        diastolic: 76,
        temperature: 36.4,
        author: 'Enf. Demo',
      }),
      baseVital({
        recordedAt: '09-12-2026 11:30',
        heartRate: 84,
        spo2: 98,
        author: 'Enf. Demo',
      }),
    ];

    const merged = mergeVitalSources(formVitals, historyVitals);
    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({
      recordedAt: '09-12-2026 11:30',
      heartRate: 84,
      spo2: 98,
    });
    expect(merged[1]).toMatchObject({
      sourceEventId: '500',
      recordedAt: '09-12-2026 08:00',
      systolic: 118,
      diastolic: 74,
      temperature: 36.4,
      author: 'Enf. Demo',
    });
  });
});

describe('mapHistoryScalesPayload & runClinicalFill (vitalEvents)', () => {
  it('preserva vitalEvents y mantiene compatibilidad con extensiones antiguas sin vitalEvents', () => {
    const legacy = mapHistoryScalesPayload({ events: [], nursingActivity: [] });
    expect(legacy.error).toBeUndefined();
    expect(legacy.vitalEvents).toBeUndefined();

    const modern = mapHistoryScalesPayload({
      events: [],
      nursingActivity: [],
      vitalEvents: [{ publishDatetime: '2026-12-09T10:00:00', vitalSignObsResume: [] }],
    });
    expect(modern.error).toBeUndefined();
    expect(modern.vitalEvents).toHaveLength(1);

    const malformed = mapHistoryScalesPayload({
      events: [],
      nursingActivity: [],
      vitalEvents: 'invalid',
    });
    expect(malformed.error).toBeTruthy();
  });

  it('sincroniza signos vitales desde history.vitalEvents cuando encounterFormEntry viene vacío', async () => {
    const persistBatch = vi.fn().mockResolvedValue({
      applied: 1,
      skipped: [],
      conflicts: [],
    });

    const summary = await runClinicalFill(makeRecord(makePatient()), '2026-12-09', {
      now: () => new Date('2026-12-09T18:00:00.000Z'),
      createId: () => 'id-1',
      fetchDeviceReport: vi.fn().mockResolvedValue({ entries: [], base64: '', source: 'json' }),
      fetchHistoryScales: vi.fn().mockResolvedValue({
        events: [],
        nursingActivity: [],
        vitalEvents: [
          {
            encounterEventId: '7701',
            publishDatetime: '2026-12-09T11:15:00',
            vitalSignObsResume: [
              {
                LABEL: 'Presión',
                VALUE: '130/80',
                PUBLISH_DATE: '2026-12-09T11:15:00',
                HCP_NAME: 'Enf. Demo',
                PRACTITIONER_ROLE: 'Enfermera(o)',
              },
              {
                LABEL: 'Saturación (%)',
                VALUE: '99',
                PUBLISH_DATE: '2026-12-09T11:15:00',
              },
            ],
          },
        ],
      }),
      fetchScalesForms: vi.fn().mockResolvedValue({ forms: [] }),
      fetchCudyrCategories: vi.fn().mockResolvedValue({
        items: [],
        source: 'gestion_camas',
        historyAvailable: true,
        observedEpisodeIds: ['141180'],
      }),
      extractDeviceItems: vi.fn().mockResolvedValue([]),
      persistBatch,
    });

    expect(summary.errors).toEqual([]);
    expect(summary.patched).toBe(1);
    const operations = persistBatch.mock.calls[0]?.[0] as Array<{
      patch: Record<string, unknown>;
    }>;
    expect(operations?.[0]?.patch['beds.R1.vitalSigns']).toMatchObject({
      sourceEventId: '7701',
      recordedDate: '2026-12-09',
      recordedAt: '09-12-2026 11:15',
      systolic: 130,
      diastolic: 80,
      meanArterialPressure: 97,
      spo2: 99,
      author: 'Enf. Demo',
    });
  });

  it('rescata signos vitales desde history.vitalEvents aun cuando falla forms, conservando el error honesto de forms', async () => {
    const persistBatch = vi.fn().mockResolvedValue({
      applied: 1,
      skipped: [],
      conflicts: [],
    });

    const summary = await runClinicalFill(makeRecord(makePatient()), '2026-12-09', {
      now: () => new Date('2026-12-09T18:00:00.000Z'),
      createId: () => 'id-2',
      fetchDeviceReport: vi.fn().mockResolvedValue({ entries: [], base64: '', source: 'json' }),
      fetchHistoryScales: vi.fn().mockResolvedValue({
        events: [],
        nursingActivity: [],
        vitalEvents: [
          {
            publishDatetime: '2026-12-09T11:20:00',
            vitalSignObsResume: [
              { LABEL: 'Fre. Cardíaca', VALUE: '76 lpm', PUBLISH_DATE: '2026-12-09T11:20:00' },
            ],
          },
        ],
      }),
      fetchScalesForms: vi.fn().mockResolvedValue({ forms: [], error: 'HTTP 500' }),
      fetchCudyrCategories: vi.fn().mockResolvedValue({
        items: [],
        source: 'gestion_camas',
        historyAvailable: true,
        observedEpisodeIds: ['141180'],
      }),
      extractDeviceItems: vi.fn().mockResolvedValue([]),
      persistBatch,
    });

    expect(summary.errors.some(error => error.source === 'vitals')).toBe(true);
    expect(summary.patched).toBe(1);
    const operations = persistBatch.mock.calls[0]?.[0] as Array<{
      patch: Record<string, unknown>;
    }>;
    expect(operations?.[0]?.patch['beds.R1.vitalSigns']).toMatchObject({
      recordedDate: '2026-12-09',
      recordedAt: '09-12-2026 11:20',
      heartRate: 76,
    });
  });
});
