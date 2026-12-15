import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { mergeReportVitals } from '@/features/rayen-import/domain/mergeReportVitals';
import '~/eloisa-extension/censo/patient-clinical-bundle-runtime.js';
import {
  encounter,
  newborn,
  recordWith,
  REFERENCE,
  seed,
  snapshotOf,
} from './clinicalCribDischargePromotion.fixtures';
import {
  applyNeonatalReview,
  INDEPENDENT_CARE_AT,
  prepareNeonatalReview,
  REVIEWED_AT,
} from './neonatalPlacementReview.fixtures';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { associateClinicalCribsWithMothers } from '@/features/rayen-import/domain/clinicalCribMaternalAssociation';
import { neonatalMaternalLookupRut } from '@/features/rayen-import/domain/neonatalMaternalLookupIdentity';
import { resolveNeonatalPlacements } from '@/features/rayen-import/domain/neonatalPlacementReview';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import {
  evaluationScalesAsOf,
  evaluationScalesForCensusDay,
} from '@/features/rayen-import/mapping/parseEvaluationScales';
import { parseHistoryScales } from '@/features/rayen-import/mapping/parseHistoryScales';
import { parseVitalSigns } from '@/features/rayen-import/mapping/parseVitalSigns';
import { formatRun, rayenToPatientData } from '@/features/rayen-import/mapping/rayenToPatientData';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { describe, expect, it, vi } from 'vitest';

describe('parseHistoryScales', () => {
  /**
   * Synthetic fixture mirroring the slimmed clinical-history events the extension forwards from
   * `getPatientEncounterHistoryReportServer` (encId 141121): every event carries `publishDatetime` (the
   * REAL application stamp, naive Rapa Nui wall-clock) and an `evaluationInstrumentsResume` of campos
   * `{ FORM_NAME, LABEL, VALUE, ARCHIVED, MCAM_ID, PUBLISH_DATE_HCP_NAME, PRACTITIONER_ROLE }`.
   * Timeline: Braden 17 (07-10) and Downton re-applied several times across 07-10 and 07-11 — the case
   * that encounterFormEntry mis-dated (all under 07-10) and where the last 07-11 score must win.
   */
  const BRADEN = 'Escala de riesgo UPP (Braden)';
  const DOWNTON = 'Escala de Riesgo de caídas (J. H. DOWNTON)';

  const campo = (
    FORM_NAME: string,
    LABEL: string,
    VALUE: string,
    extra: Record<string, unknown> = {}
  ) => ({
    FORM_NAME,
    LABEL,
    VALUE,
    ARCHIVED: false,
    MCAM_ID: 0,
    PUBLISH_DATE_HCP_NAME: 'Enf. Ejemplo',
    PRACTITIONER_ROLE: 'Enfermera(o)',
    ...extra,
  });

  const bradenEvent = (publishDatetime: string, puntaje: string, severidad: string) => ({
    publishDatetime,
    evaluationInstrumentsResume: [
      campo(BRADEN, 'Percepción sensorial ', 'No Limitado', { MCAM_ID: 111 }),
      campo(BRADEN, 'Nivel de Severidad', severidad),
      campo(BRADEN, 'Puntaje', puntaje),
    ],
  });

  const downtonEvent = (publishDatetime: string, puntaje: string, severidad: string) => ({
    publishDatetime,
    evaluationInstrumentsResume: [
      campo(DOWNTON, 'Deambulación', 'Insegura con ayuda/sin ayuda', { MCAM_ID: 222 }),
      campo(DOWNTON, 'Nivel de Severidad', severidad),
      campo(DOWNTON, 'Puntaje', puntaje),
    ],
  });

  /** A Downton whose whole record is archived (superseded) in Ficha Médico. */
  const archivedDowntonEvent = (publishDatetime: string, puntaje: string, severidad: string) => ({
    publishDatetime,
    evaluationInstrumentsResume: [
      campo(DOWNTON, 'Deambulación', 'Insegura con ayuda/sin ayuda', {
        MCAM_ID: 222,
        ARCHIVED: true,
      }),
      campo(DOWNTON, 'Nivel de Severidad', severidad, { ARCHIVED: true }),
      campo(DOWNTON, 'Puntaje', puntaje, { ARCHIVED: true }),
    ],
  });

  const EVENTS = [
    downtonEvent('2026-07-11T12:35:29.97', '5', 'Riesgo alto'), // last of 07-11
    downtonEvent('2026-07-11T12:29:00', '4', 'Riesgo medio'),
    downtonEvent('2026-07-10T12:55:00', '5', 'Riesgo alto'), // last of 07-10
    downtonEvent('2026-07-10T10:54:16', '8', 'Riesgo alto'),
    bradenEvent('2026-07-10T07:14:31', '17', 'Riesgo bajo'),
  ];

  describe('parseHistoryScales', () => {
    it('parses Braden + Downton with total, severity, items and the real application day', () => {
      const scales = parseHistoryScales(EVENTS);

      const braden = scales.find(s => s.code === 'BRADEN');
      expect(braden).toBeDefined();
      expect(braden?.total).toBe(17);
      expect(braden?.severity).toBe('Riesgo bajo');
      expect(braden?.recordedDate).toBe('2026-07-10');
      expect(braden?.recordedAt).toBe('2026-07-10T07:14:31');
      // Puntaje / Nivel de Severidad are extracted, only the sub-scale answers remain as items.
      expect(braden?.items).toEqual([
        { id: '111', label: 'Percepción sensorial', value: '', valueName: 'No Limitado' },
      ]);
      expect(scales.filter(s => s.code === 'DOWNTON')).toHaveLength(4);
    });

    it('derives recordedDate from publishDatetime WITHOUT Date.parse (naive = Rapa Nui day)', () => {
      // A stamp just after local midnight must stay on its printed day, never shift to UTC.
      const [scale] = parseHistoryScales([downtonEvent('2026-07-11T00:20:00', '3', 'Riesgo bajo')]);
      expect(scale.recordedDate).toBe('2026-07-11');
    });

    it('selects the LAST score applied on the census day being synced (not the newest overall)', () => {
      const scales = parseHistoryScales(EVENTS);

      const day11 = evaluationScalesForCensusDay(scales, '2026-07-11');
      expect(day11.find(s => s.code === 'DOWNTON')?.total).toBe(5); // 12:35, not the 12:29 (4)
      // No Braden re-applied on 07-11 → strict-day selection omits it.
      expect(day11.find(s => s.code === 'BRADEN')).toBeUndefined();

      const day10 = evaluationScalesForCensusDay(scales, '2026-07-10');
      expect(day10.find(s => s.code === 'DOWNTON')?.total).toBe(5); // 12:55, not the 10:54 (8)
      expect(day10.find(s => s.code === 'BRADEN')?.total).toBe(17);
    });

    it('keeps the last known score as-of a past census day (drives the reapplication reminder)', () => {
      const scales = parseHistoryScales(EVENTS);
      // As-of 07-11, Braden was last done 07-10 and still carries (7-day validity + overdue reminder).
      const asOf11 = evaluationScalesAsOf(scales, '2026-07-11');
      expect(asOf11.find(s => s.code === 'BRADEN')?.recordedDate).toBe('2026-07-10');
      expect(asOf11.find(s => s.code === 'DOWNTON')?.total).toBe(5); // still the 07-11 12:35
    });

    it('retains archived applications as evidence while current-value selection ignores them', () => {
      // Same day: both applications belong in the trace. Only the live one is eligible as the current
      // clinical result; the archived one can still advance the reapplication clock downstream.
      const scales = parseHistoryScales([
        archivedDowntonEvent('2026-07-10T12:55:12', '5', 'Riesgo alto'),
        downtonEvent('2026-07-10T10:54:16', '8', 'Riesgo alto'),
      ]);
      expect(scales.filter(s => s.code === 'DOWNTON')).toHaveLength(2);
      expect(scales.find(s => s.archived)?.total).toBe(5);
      expect(
        evaluationScalesForCensusDay(scales, '2026-07-10').find(s => s.code === 'DOWNTON')?.total
      ).toBe(8);
    });

    it('keeps an archived-only application in the trace without presenting it as current', () => {
      const scales = parseHistoryScales([
        archivedDowntonEvent('2026-07-10T11:00:00', '3', 'Riesgo alto'),
      ]);
      expect(scales).toHaveLength(1);
      expect(scales[0].total).toBe(3);
      expect(scales[0].archived).toBe(true);
      expect(
        evaluationScalesForCensusDay(scales, '2026-07-10').find(s => s.code === 'DOWNTON')?.total
      ).toBe(3);
    });

    it('ignores forms that are not a tracked scale', () => {
      const scales = parseHistoryScales([
        {
          publishDatetime: '2026-07-11T09:00:00',
          evaluationInstrumentsResume: [
            campo(DOWNTON, 'Puntaje', '6'),
            campo(DOWNTON, 'Nivel de Severidad', 'Riesgo alto'),
            campo('Escala de Glasgow', 'Puntaje', '15'), // not Braden/Downton → ignored
          ],
        },
      ]);
      expect(scales).toHaveLength(1);
      expect(scales[0].code).toBe('DOWNTON');
      expect(scales[0].total).toBe(6);
    });

    it('collapses the report duplicating the same event verbatim (one dot per assessment)', () => {
      // The Jasper report repeated one 10:54 Downton 3× — history must keep a single entry.
      const dup = downtonEvent('2026-07-10T10:54:16', '8', 'Riesgo alto');
      const scales = parseHistoryScales([dup, { ...dup }, { ...dup }]);
      expect(scales).toHaveLength(1);
      expect(scales[0].total).toBe(8);
    });

    it('is defensive about malformed input', () => {
      expect(parseHistoryScales(null)).toEqual([]);
      // A null/undefined element inside evaluationInstrumentsResume must not throw.
      expect(
        parseHistoryScales([
          {
            publishDatetime: '2026-07-11T09:00:00',
            evaluationInstrumentsResume: [null, undefined],
          },
        ])
      ).toEqual([]);
      expect(
        parseHistoryScales([{ publishDatetime: '', evaluationInstrumentsResume: [] }])
      ).toEqual([]);
      expect(parseHistoryScales([{ publishDatetime: 'no-date' }])).toEqual([]);
    });
  });
});

describe('parseVitalSigns', () => {
  // No per-campo createDatetime, so `effectiveWhen` resolves the day from the form's createDateTime.
  const campo = (id: string, value: string) => ({ id, value, valueName: null, sectionId: 0 });

  const vitalsForm = (over: Record<string, unknown> = {}) => ({
    formCodigo: 'VITAL_SIGNS',
    nameForm: 'Examen Fisico SAPU',
    encounterEventId: 8670131,
    startDateTime: '11-07-2026 22:49:00',
    createDateTime: '11-07-2026 23:01:00 -06:00',
    authorHealthCarePractitionerName: 'Johanna  Pascua ',
    authorHealthCarePractitionerRoleName: 'Paramédico',
    archived: false,
    metaCampList: [
      campo('global_FechaHoraSapu', '12-07-2026 05:00'),
      campo('global_PASSent', '130'),
      campo('global_PADSent', '82'),
      campo('global_Pulso', '84'),
      campo('exa_Fisic_G_SaturacionO2', '98'),
      campo('global_TempAxilar', '36'),
      campo('exa_Fisic_Frecuencia_Respiratoria', '18'),
      campo('global_EscalaDolorEVA', '3'),
      campo('global_Observaciones', 'PAM (94) DIURESIS (+)'),
    ],
    ...over,
  });

  describe('parseVitalSigns', () => {
    it.each([
      ['120', '80', 93],
      ['121', '80', 94],
      ['120,5', '80', 94],
      ['120', '', null],
      ['', '80', null],
      ['0', '0', null],
      ['80', '120', null],
      ['80', '80', null],
      ['invalid', '80', null],
    ])(
      'matches Eloísa PAM for pressure %s/%s, rounded to an integer',
      (systolic, diastolic, expected) => {
        const [reading] = parseVitalSigns([
          vitalsForm({
            metaCampList: [
              campo('global_Pulso', '80'),
              campo('global_PASSent', systolic),
              campo('global_PADSent', diastolic),
            ],
          }),
        ]);
        expect(reading.meanArterialPressure).toBe(expected);
      }
    );
    it('uses the pressure calculation shown by Eloísa, independent of free-text observations', () => {
      expect(parseVitalSigns([vitalsForm()])[0].meanArterialPressure).toBe(98);
    });

    it('parses a full VITAL_SIGNS form into a vitals record (Rapa Nui day + local time)', () => {
      const [v] = parseVitalSigns([vitalsForm()]);
      expect(v).toMatchObject({
        recordedDate: '2026-07-11',
        // global_FechaHoraSapu is a naive UTC stamp: 05:00Z on 07-12 is 23:00 the day before in Rapa
        // Nui (−06 in winter). The census must show island time, never the raw UTC stamp (+6h).
        recordedAt: '11-07-2026 23:00',
        systolic: 130,
        diastolic: 82,
        heartRate: 84,
        spo2: 98,
        temperature: 36,
        respiratoryRate: 18,
        painEva: 3,
        observations: 'PAM (94) DIURESIS (+)',
        authorRole: 'Paramédico',
      });
    });

    it('honors an explicit offset on the clinical-time field instead of assuming UTC', () => {
      const [v] = parseVitalSigns([
        vitalsForm({
          metaCampList: [
            campo('global_FechaHoraSapu', '11-07-2026 23:00:00 -06:00'), // already island-local
            campo('global_Pulso', '84'),
          ],
        }),
      ]);
      expect(v.recordedAt).toBe('11-07-2026 23:00');
      expect(v.recordedDate).toBe('2026-07-11');
    });

    it('falls back to the form instant (Rapa Nui local) when no clinical-time field is present', () => {
      const [v] = parseVitalSigns([
        vitalsForm({
          createDateTime: '11-07-2026 22:49:00 -06:00',
          metaCampList: [campo('global_Pulso', '70')], // no FechaHoraSapu
        }),
      ]);
      expect(v.recordedAt).toBe('11-07-2026 22:49');
      expect(v.recordedDate).toBe('2026-07-11');
    });

    it('ignores non-VITAL_SIGNS forms and archived measurements', () => {
      expect(parseVitalSigns([{ formCodigo: 'INSTRUMENTO', metaCampList: [] }])).toEqual([]);
      expect(parseVitalSigns([vitalsForm({ archived: true })])).toEqual([]);
    });

    it('keeps nullable readings when a reading is absent', () => {
      const [v] = parseVitalSigns([
        vitalsForm({ metaCampList: [campo('global_Pulso', '77'), campo('global_PASSent', '')] }),
      ]);
      expect(v.heartRate).toBe(77);
      expect(v.systolic).toBeNull();
      expect(v.spo2).toBeNull();
    });

    it('parses HGT and administered rapid insulin (units + quadrant)', () => {
      const [v] = parseVitalSigns([
        vitalsForm({
          metaCampList: [
            campo('global_Rexa_Hemoglucotest', '142'),
            campo('exam_Fis_Adm_InsulinaUIC', '6'),
            campo('exam_Fis_Adm_InsulinaSentCUAD', 'CSI'),
          ],
        }),
      ]);
      expect(v).toMatchObject({ hgt: 142, insulinUnits: 6, insulinQuadrant: 'CSI' });
    });

    it('keeps a form that carries ONLY a glucose reading (no classic vitals)', () => {
      const [v] = parseVitalSigns([
        vitalsForm({ metaCampList: [campo('global_Rexa_Hemoglucotest', '98')] }),
      ]);
      expect(v).toMatchObject({ hgt: 98, heartRate: null });
    });

    it('skips a VITAL_SIGNS form with only a timestamp and no readings', () => {
      expect(
        parseVitalSigns([
          vitalsForm({ metaCampList: [campo('global_FechaHoraSapu', '12-07 05:00')] }),
        ])
      ).toEqual([]);
    });

    it('the census picks the most recent measurement on or before the census day', () => {
      const older = vitalsForm({
        encounterEventId: 100,
        createDateTime: '10-07-2026 08:00:00 -06:00',
        metaCampList: [campo('global_Pulso', '70')],
      });
      const newer = vitalsForm({
        encounterEventId: 200,
        createDateTime: '11-07-2026 08:00:00 -06:00',
        metaCampList: [campo('global_Pulso', '90')],
      });
      const records = parseVitalSigns([older, newer]);

      // Most-recent-first ordering.
      expect(records[0].heartRate).toBe(90);
      // Viewing 07-11 → newest; viewing 07-10 → the older one (never the 07-11 future measurement).
      expect(
        mergeReportVitals(createEmptyPatient('R1'), records, '2026-07-11').vitalSigns?.heartRate
      ).toBe(90);
      expect(
        mergeReportVitals(createEmptyPatient('R1'), records, '2026-07-10').vitalSigns?.heartRate
      ).toBe(70);
      expect(
        mergeReportVitals(createEmptyPatient('R1'), records, '2026-07-09').vitalSigns
      ).toBeUndefined();
    });

    it('fecha la toma por su propio instante, no por el sello del formulario', () => {
      // Caso reportado en vivo (01-09, cama R1): el sello clínico naive-UTC
      // 01-09 05:59 es 31-08 23:59 en la isla, pero el formulario se creó el
      // 01-09. `recordedDate` seguía al formulario, así que la toma se agrupaba
      // bajo 01-09 aunque su hora dijera 31-08 23:59.
      const [v] = parseVitalSigns([
        vitalsForm({
          createDateTime: '01-09-2026 08:00:00 -06:00',
          metaCampList: [
            campo('SIGNS_FechaHora', '01-09-2026 05:59'),
            campo('global_PASSent', '174'),
            campo('global_PADSent', '74'),
          ],
        }),
      ]);

      expect(v.recordedAt).toBe('31-08-2026 23:59');
      expect(v.recordedDate).toBe('2026-08-31');
    });

    it('ordena por el instante clínico aunque Rayen asigne un id de evento mayor', () => {
      // La toma del día anterior se cargó después (id mayor) y encabezaba la
      // lista como si fuera «la más actual» del censo de hoy.
      const cargadaDespues = vitalsForm({
        encounterEventId: 900,
        createDateTime: '01-09-2026 09:00:00 -06:00',
        metaCampList: [campo('SIGNS_FechaHora', '01-09-2026 05:59'), campo('global_Pulso', '49')],
      });
      const tomaDeHoy = vitalsForm({
        encounterEventId: 100,
        createDateTime: '01-09-2026 08:00:00 -06:00',
        metaCampList: [campo('SIGNS_FechaHora', '01-09-2026 13:43'), campo('global_Pulso', '85')],
      });

      const records = parseVitalSigns([cargadaDespues, tomaDeHoy]);

      expect(records.map(record => record.heartRate)).toEqual([85, 49]);
      expect(records[0].recordedDate).toBe('2026-09-01');
      expect(records[1].recordedDate).toBe('2026-08-31');
      // La lectura vigente del censo de hoy es la de hoy, no la del día anterior.
      expect(
        mergeReportVitals(createEmptyPatient('R1'), records, '2026-09-01').vitalSigns?.heartRate
      ).toBe(85);
      // Y el censo del día anterior sigue viendo la suya.
      expect(
        mergeReportVitals(createEmptyPatient('R1'), records, '2026-08-31').vitalSigns?.heartRate
      ).toBe(49);
    });

    it('is defensive about malformed input', () => {
      expect(parseVitalSigns(null)).toEqual([]);
      expect(parseVitalSigns([null, undefined, {}])).toEqual([]);
    });
  });
});

describe('passportRutComparisons', () => {
  const mother = () =>
    encounter({ run: 'P123456785', firstGivenName: 'Sintética', firstFamilyName: 'Prueba' });
  const child = () => ({
    ...newborn(),
    run: '12.345.678-5',
    firstGivenName: 'RN de Distinta',
    firstFamilyName: 'Prueba',
  });
  const mapped = (source: ReturnType<typeof encounter>) => ({
    encounter: source,
    mapped: rayenToPatientData(source, REFERENCE),
  });

  describe('passport digits never identify another person by RUN', () => {
    it.each(['census', 'source'])(
      'does not select a passport mother from %s for flow lookup',
      origin => {
        const parent = mother();
        const rn = child();
        const record: DailyRecord = {
          ...recordWith(parent, rn),
          beds: origin === 'census' ? { H5C1: seed(parent) } : {},
        };
        expect(
          neonatalMaternalLookupRut(
            record,
            origin === 'source' ? [parent] : [],
            rn.encounterId,
            rn.run
          )
        ).toBeUndefined();
      }
    );
    it('does not automatically associate a crib with a passport mother by digits', () => {
      const result = associateClinicalCribsWithMothers(
        [mapped(mother()), mapped(child())],
        () => undefined,
        () => undefined
      );
      expect(result[1].maternalAssociationConflict).toBe('unmatched');
    });
    it.each([false, true])(
      'keeps an established episode link without marking the child RUN maternal (reviewed=%s)',
      reviewed => {
        const result = associateClinicalCribsWithMothers(
          [mapped(child())],
          () => undefined,
          () => ({ episodeId: 'MOTHER', bedId: 'H5C1', rut: 'P123456785', reviewed })
        );
        expect(result[0].mapped.bedId).toBe('H5C1');
        expect(result[0].usesMaternalRun).toBe(false);
      }
    );
    it('independent review retains the child document instead of assigning a passport maternal RUN', () => {
      const parent = mother();
      const rn = child();
      const record: DailyRecord = { ...recordWith(parent, rn), beds: { H5C1: seed(parent) } };
      const diff = prepareNeonatalReview().diff;
      diff.neonatalPlacementReviews![0].source = rn;
      diff.neonatalPlacementReviews![0].patient = seed(rn);
      const resolved = resolveNeonatalPlacements(
        record,
        diff,
        [
          {
            episodeId: 'NEWBORN',
            kind: 'independent',
            bedId: 'NEO1',
            effectiveAt: INDEPENDENT_CARE_AT,
          },
        ],
        REVIEWED_AT,
        'Synthetic reviewer'
      );
      const saved = applyNeonatalReview(record, resolved).beds.NEO1;
      expect(saved.rut).toBe('12.345.678-5');
      expect(saved.neonatalPlacementDecision?.maternalRut).toBeUndefined();
    });
    it('preserves valid RUN formatting and maternal lookup', () => {
      const parent = { ...mother(), run: '123456785' };
      const rn = child();
      expect(formatRun(parent.run)).toBe('12.345.678-5');
      expect(
        neonatalMaternalLookupRut(
          { ...recordWith(parent, rn), beds: { H5C1: seed(parent) } },
          [],
          rn.encounterId,
          rn.run
        )
      ).toBe('12.345.678-5');
    });

    it('never rewrites the stored document of a patient already in the census', () => {
      // The source carries text with a letter for the same episode; whatever the mapper makes of it,
      // an ordinary sync must not turn it into a change of this patient's official document.
      const source = encounter({ run: '12A3456785' });
      const stored = { ...rayenToPatientData(source, REFERENCE).patient, rut: '12.345.678-5' };
      const current: DailyRecord = {
        ...recordWith(source, newborn()),
        beds: { [stored.bedId]: stored },
      };
      const diff = reconcileCensus(current, snapshotOf([source]), { reference: REFERENCE });
      const saved = applyCensusImportDiff(current, diff, {
        idFactory: () => 'SYNTHETIC',
        now: REFERENCE,
        syncRunId: 'SYNTHETIC',
      }).record.beds[stored.bedId];
      expect(saved?.rut).toBe('12.345.678-5');
      expect(diff.admissions).toEqual([]);
      expect(diff.discharges).toEqual([]);
    });
  });
});

describe('patientClinicalBundleRuntime', () => {
  const runtime = (
    globalThis as typeof globalThis & {
      HhrPatientClinicalBundleRuntime: {
        create: (
          deps: Record<string, unknown>
        ) => (input: Record<string, unknown>) => Promise<unknown>;
      };
    }
  ).HhrPatientClinicalBundleRuntime;

  describe('patient clinical bundle device negotiation', () => {
    it.each([true, false, undefined])('preserves explicit JSON opt-in: %s', async acceptEntries => {
      const readDevices = vi.fn().mockResolvedValue({ entries: [], source: 'json' });
      const readHistory = vi.fn().mockResolvedValue({ events: [] });
      const readForms = vi.fn().mockResolvedValue({ forms: [] });
      const readAlerts = vi.fn().mockResolvedValue({ ok: true, alerts: [] });
      const read = runtime.create({ readDevices, readHistory, readForms, readAlerts });
      await read({ encId: 'synthetic-episode', fecha: '2026-09-05', acceptEntries });
      expect(readDevices).toHaveBeenCalledWith({
        encId: 'synthetic-episode',
        fecha: '2026-09-05',
        acceptEntries: acceptEntries === true,
      });
      expect(readHistory).toHaveBeenCalledTimes(1);
      expect(readForms).toHaveBeenCalledTimes(1);
    });

    it('reads the chart alerts in the same message and isolates their failure', async () => {
      const readAlerts = vi.fn().mockRejectedValue(new Error('alertas caídas'));
      const read = runtime.create({
        readDevices: vi.fn().mockResolvedValue({ entries: [], source: 'json' }),
        readHistory: vi.fn().mockResolvedValue({ events: [] }),
        readForms: vi.fn().mockResolvedValue({ forms: [] }),
        readAlerts,
      });
      const sender = { tab: { id: 7 } };

      await expect(
        read({ encId: 'synthetic-episode', fecha: '2026-09-05', sender })
      ).resolves.toEqual({
        ok: true,
        devices: { entries: [], source: 'json' },
        history: { events: [] },
        forms: { forms: [] },
        alerts: { error: 'alertas caídas' },
      });
      expect(readAlerts).toHaveBeenCalledWith({
        encId: 'synthetic-episode',
        fecha: '2026-09-05',
        sender,
      });
    });
  });
});
