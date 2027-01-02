import { formatWhen } from '@/features/census/components/patient-row/ClinicalPanelSections';
import type { RayenClinicalPanelEvent } from '@/features/rayen-import/bridge/clinicalPanelBridge';
import { parseClinicalPanel } from '@/features/rayen-import/mapping/parseClinicalPanel';
import {
  listFluidBalance,
  parseFluidBalance,
} from '@/features/rayen-import/mapping/parseFluidBalance';
import { afterEach, describe, expect, it } from 'vitest';

describe('parseClinicalPanelEvolutions', () => {
  const event = (over: Partial<RayenClinicalPanelEvent>): RayenClinicalPanelEvent => ({
    publishDatetime: '2026-07-12T10:00:00',
    evolutionResume: [],
    shiftChangeResume: [],
    patientPharmaIndicationResume: [],
    patientFreeIndicationResume: [],
    nutritionOrderResume: [],
    restResume: [],
    ...over,
  });

  describe('parseClinicalPanel — evoluciones', () => {
    it('composes people names and buckets evolution and handoff roles', () => {
      const panel = parseClinicalPanel([
        event({
          evolutionResume: [
            {
              id: 71,
              OBE_NOTES: 'Paciente estable, afebril.',
              OBE_PUBLISH_DATETIME: '2026-07-12T09:30:00',
              HCPR_NAME: 'Médico',
              HCP_FGN: 'ANA',
              HCP_NGN: 'MARÍA',
              HCP_FFN: 'PÉREZ',
              HCP_SFN: 'SOTO',
            },
            {
              id: 72,
              OBE_NOTES: 'Valoración kinésica.',
              OBE_PUBLISH_DATETIME: '2026-07-12T11:00:00',
              HCPR_NAME: 'Kinesiólogo',
              HCP_FGN: 'PEDRO',
              HCP_FFN: 'ROJAS',
            },
          ],
          shiftChangeResume: [
            {
              ID: 5,
              OBSERVATION: 'Sin novedades nocturnas.',
              HCPR_NAME: 'Enfermera(o)',
              HCP_FGN: 'LUISA',
              HCP_FFN: 'MIRANDA',
              PUBLISH_DATETIME: '2026-07-12T20:15:00',
            },
          ],
        }),
      ]);

      expect(panel.evolutions.map(entry => entry.profession)).toEqual([
        'nursing',
        'other',
        'medical',
      ]);
      expect(panel.evolutions.find(entry => entry.profession === 'medical')).toMatchObject({
        author: 'Ana María Pérez Soto',
        role: 'Médico',
      });
      expect(panel.evolutions.find(entry => entry.kind === 'shift-change')).toMatchObject({
        author: 'Luisa Miranda',
        profession: 'nursing',
        title: 'Entrega de turno',
      });
      expect(panel.evolutions.find(entry => entry.profession === 'other')).toMatchObject({
        author: 'Pedro Rojas',
        role: 'Kinesiólogo',
      });
    });

    it.each([
      ['Cirujano', 'medical'],
      ['Médico Cirujano', 'medical'],
      ['Traumatólogo', 'medical'],
      ['Paramédico', 'nursing'],
      ['Técnico Paramédico', 'nursing'],
      ['TENS', 'nursing'],
      ['Enfermera(o)', 'nursing'],
      ['Matrona', 'other'],
      ['Kinesiólogo', 'other'],
      ['Nutricionista', 'other'],
    ] as const)('classifies the clinical role %s as %s', (HCPR_NAME, expected) => {
      const panel = parseClinicalPanel([
        event({ evolutionResume: [{ id: HCPR_NAME, OBE_NOTES: 'x', HCPR_NAME }] }),
      ]);
      expect(panel.evolutions[0].profession).toBe(expected);
    });

    it('files a medical shift handoff in the medical bucket', () => {
      const panel = parseClinicalPanel([
        event({
          shiftChangeResume: [
            {
              ID: 8,
              OBSERVATION: 'Entrega turno médico: pendiente TAC.',
              HCPR_NAME: 'Médico',
              PUBLISH_DATETIME: '2026-07-12T08:00:00',
            },
          ],
        }),
      ]);
      expect(panel.evolutions[0]).toMatchObject({
        kind: 'shift-change',
        profession: 'medical',
        role: 'Médico',
      });
    });

    it('accepts numeric and S-style archived/crossed-out flags', () => {
      const panel = parseClinicalPanel([
        event({
          evolutionResume: [
            {
              id: 1,
              OBE_NOTES: 'Nota anulada',
              ARCHIVED: 1,
              IS_CROSSED_OUT: 'S',
              HCPR_NAME: 'Médico',
            },
          ],
        }),
      ]);
      expect(panel.evolutions[0]).toMatchObject({ archived: true, crossedOut: true });
    });
  });
});

describe('parseClinicalPanelHospitalDay', () => {
  const event = (over: Partial<RayenClinicalPanelEvent> = {}): RayenClinicalPanelEvent => ({
    publishDatetime: '2026-07-10T08:00:00',
    evolutionResume: [],
    shiftChangeResume: [],
    patientPharmaIndicationResume: [],
    patientFreeIndicationResume: [],
    nutritionOrderResume: [],
    restResume: [],
    ...over,
  });

  const pharma = (publishedAt: string) =>
    event({
      patientPharmaIndicationResume: [
        { MRE_ID: 910, DESCRIPTOR: 'CEFTRIAXONA 2 g', PUBLISH_DATETIME: publishedAt },
      ],
    });

  // Not a medication order: those are written in UTC and read by their own clock (TIME-02).
  const freeIndication = (publishedAt: string) =>
    event({
      patientFreeIndicationResume: [
        { AMRE_ID: 911, INDICATION: 'Curación diaria', PUBLISH_DATETIME: publishedAt },
      ],
    });

  // Auckland is more than twelve hours ahead of UTC and Pago Pago eleven behind: a day read on the
  // device clock instead of the hospital clock shifts in one of them.
  describe.each([
    'UTC',
    'America/Santiago',
    'Pacific/Easter',
    'Pacific/Auckland',
    'Pacific/Pago_Pago',
  ])('clinical panel days on a device in %s', zone => {
    const deviceZone = process.env.TZ;
    afterEach(() => {
      if (deviceZone === undefined) delete process.env.TZ;
      else process.env.TZ = deviceZone;
    });

    it('files an instant with an offset under its Rapa Nui day', () => {
      process.env.TZ = zone;
      // 20:30 on 14-07 in Rapa Nui (UTC-6 in winter), already 15-07 in UTC.
      expect(parseClinicalPanel([pharma('2026-07-15T02:30:00Z')]).indicationDays[0].day).toBe(
        '2026-07-14'
      );
      // 21:30 on 07-01 in Rapa Nui (UTC-5 in summer): the zone, not a fixed number of hours.
      expect(parseClinicalPanel([pharma('2026-01-08T02:30:00Z')]).indicationDays[0].day).toBe(
        '2026-01-07'
      );
      // 23:00 on 11-07 in Rapa Nui, written with the mainland offset.
      expect(parseClinicalPanel([pharma('2026-07-12T01:00:00-04:00')]).indicationDays[0].day).toBe(
        '2026-07-11'
      );
    });

    it('projects a daily validation with an offset onto its Rapa Nui day', () => {
      process.env.TZ = zone;
      const panel = parseClinicalPanel(
        [
          pharma('2026-07-10T08:00:00'),
          event({
            publishDatetime: '2026-07-12T01:00:00-04:00',
            validationDatetime: '2026-07-12T01:00:00-04:00',
          }),
        ],
        {
          medicationStates: [{ id: 910, suspended: false, archived: false, finalized: false }],
        }
      );

      expect(
        panel.indicationDays.map(day => [day.day, day.active[0]?.validitySource ?? null])
      ).toEqual([
        ['2026-07-11', 'daily-validation'],
        ['2026-07-10', 'indication'],
      ]);
    });

    it('keeps the date Eloísa wrote for a date alone or a time without an offset', () => {
      process.env.TZ = zone;
      expect(
        parseClinicalPanel([freeIndication('2026-07-14T23:30:00')]).indicationDays[0].day
      ).toBe('2026-07-14');
      expect(parseClinicalPanel([freeIndication('2026-07-15T00:30')]).indicationDays[0].day).toBe(
        '2026-07-15'
      );
    });
  });
});

describe('parseClinicalPanelMedicationClock', () => {
  const event = (over: Partial<RayenClinicalPanelEvent> = {}): RayenClinicalPanelEvent => ({
    publishDatetime: '2026-07-10T08:00:00',
    evolutionResume: [],
    shiftChangeResume: [],
    patientPharmaIndicationResume: [],
    patientFreeIndicationResume: [],
    nutritionOrderResume: [],
    restResume: [],
    ...over,
  });

  const medicationOrder = (publishDatetime: string, posology = '1 g c/8 h', suspended = false) =>
    event({
      patientPharmaIndicationResume: [
        {
          MRE_ID: 910,
          DESCRIPTOR: 'CEFTRIAXONA',
          POSOLOGY: posology,
          PUBLISH_DATETIME: publishDatetime,
          SUSPENDED: suspended,
        },
      ],
    });

  /** Active and suspended versions of the order on the sheets, for the events in both orders. */
  const versionsInBothOrders = (events: RayenClinicalPanelEvent[]) =>
    [events, [...events].reverse()].map(order =>
      parseClinicalPanel(order).indicationDays.map(day => ({
        day: day.day,
        active: day.active.map(entry => entry.text),
        suspended: day.suspended.map(entry => entry.text),
      }))
    );

  /** Sheet and time the panel shows for the only medication order of `events`. */
  const shown = (events: RayenClinicalPanelEvent[]) => {
    const [sheet] = parseClinicalPanel(events).indicationDays;
    return { sheet: sheet.label, when: formatWhen(sheet.active[0].publishedAt) };
  };

  // TIME-02: the history JSON writes medication orders' PUBLISH_DATETIME in UTC without an offset,
  // as the extension's prescription center reads them. Rapa Nui is UTC-6 in winter, UTC-5 in summer.
  const SIGNED_IN_RAPA_NUI: Array<[utc: string, sheet: string, when: string]> = [
    ['2026-07-14T14:00:00', '14-07-2026', '14-07-2026 08:00'],
    ['2026-07-14T23:59:00', '14-07-2026', '14-07-2026 17:59'],
    ['2026-07-15T00:00:00', '14-07-2026', '14-07-2026 18:00'],
    ['2026-07-15T01:30:00', '14-07-2026', '14-07-2026 19:30'],
    ['2026-07-15T05:30:00', '14-07-2026', '14-07-2026 23:30'],
    ['2026-01-14T13:00:00', '14-01-2026', '14-01-2026 08:00'],
    ['2026-01-14T22:59:00', '14-01-2026', '14-01-2026 17:59'],
    ['2026-01-14T23:00:00', '14-01-2026', '14-01-2026 18:00'],
    ['2026-01-15T00:30:00', '14-01-2026', '14-01-2026 19:30'],
    ['2026-01-15T04:30:00', '14-01-2026', '14-01-2026 23:30'],
  ];

  describe.each([
    'UTC',
    'America/Santiago',
    'Pacific/Easter',
    'Pacific/Auckland',
    'Pacific/Pago_Pago',
  ])('medication orders on a device in %s', zone => {
    const deviceZone = process.env.TZ;
    afterEach(() => {
      if (deviceZone === undefined) delete process.env.TZ;
      else process.env.TZ = deviceZone;
    });

    it.each(SIGNED_IN_RAPA_NUI)(
      'shows an order published %s UTC on the %s sheet at %s',
      (utc, sheet, when) => {
        process.env.TZ = zone;
        expect(shown([medicationOrder(utc)])).toEqual({ sheet, when });
      }
    );

    it('keeps a stamp that already carries its offset', () => {
      process.env.TZ = zone;
      expect(shown([medicationOrder('2026-07-15T01:30:00Z')])).toEqual({
        sheet: '14-07-2026',
        when: '14-07-2026 19:30',
      });
    });

    it('shows the evening change of posology as that day’s current order', () => {
      process.env.TZ = zone;
      const panel = parseClinicalPanel([
        medicationOrder('2026-07-14T14:00:00', '1 g c/8 h'),
        medicationOrder('2026-07-15T01:30:00', '2 g c/12 h'),
      ]);
      expect(
        panel.indicationDays.map(day => [day.day, day.active.map(entry => entry.text)])
      ).toEqual([['2026-07-14', ['2 g c/12 h']]]);
    });

    // On 05-04-2026 Rapa Nui goes back from UTC-5 to UTC-6: 02:50Z is 21:50 and 03:10Z is 21:10.
    it('keeps the later suspension within the repeated hour of the clock change', () => {
      process.env.TZ = zone;
      const sheets = versionsInBothOrders([
        medicationOrder('2026-04-05T02:50:00', 'activa'),
        medicationOrder('2026-04-05T03:10:00', 'suspendida', true),
      ]);
      for (const sheet of sheets) {
        expect(sheet).toEqual([{ day: '2026-04-04', active: [], suspended: ['suspendida'] }]);
      }
    });

    it('keeps the later reactivation within the repeated hour of the clock change', () => {
      process.env.TZ = zone;
      const sheets = versionsInBothOrders([
        medicationOrder('2026-04-05T02:50:00', 'suspendida', true),
        medicationOrder('2026-04-05T03:10:00', 'reactivada'),
      ]);
      for (const sheet of sheets) {
        expect(sheet).toEqual([{ day: '2026-04-04', active: ['reactivada'], suspended: [] }]);
      }
    });

    it('orders a stamp with Z and one without an offset by their instants', () => {
      process.env.TZ = zone;
      const sheets = versionsInBothOrders([
        medicationOrder('2026-07-14T15:00:00Z', 'activa'),
        medicationOrder('2026-07-14T16:00:00', 'suspendida', true),
      ]);
      for (const sheet of sheets) {
        expect(sheet).toEqual([{ day: '2026-07-14', active: [], suspended: ['suspendida'] }]);
      }
    });

    // The validation's clock is not measured: it is compared, as before, with the Rapa Nui time.
    it('compares a daily validation with the order’s Rapa Nui time', () => {
      process.env.TZ = zone;
      const panel = parseClinicalPanel(
        [
          medicationOrder('2026-07-15T05:30:00'),
          event({
            publishDatetime: '2026-07-15T00:10:00',
            validationDatetime: '2026-07-15T00:10:00',
          }),
        ],
        {
          medicationStates: [{ id: 910, suspended: false, archived: false, finalized: false }],
        }
      );
      expect(panel.indicationDays.map(day => [day.day, day.active[0]?.validitySource])).toEqual([
        ['2026-07-15', 'daily-validation'],
        ['2026-07-14', 'indication'],
      ]);
    });

    it('projects a daily validation from the order’s Rapa Nui time', () => {
      process.env.TZ = zone;
      const panel = parseClinicalPanel(
        [
          medicationOrder('2026-07-15T01:30:00'),
          event({
            publishDatetime: '2026-07-15T09:00:00',
            validationDatetime: '2026-07-15T09:00:00',
          }),
        ],
        {
          medicationStates: [{ id: 910, suspended: false, archived: false, finalized: false }],
        }
      );
      expect(
        panel.indicationDays.map(day => [
          day.day,
          day.active[0]?.validitySource,
          formatWhen(day.active[0]?.prescribedAt ?? ''),
        ])
      ).toEqual([
        ['2026-07-15', 'daily-validation', '14-07-2026 19:30'],
        ['2026-07-14', 'indication', '14-07-2026 19:30'],
      ]);
    });
  });
});

describe('parseFluidBalance', () => {
  const DAY = '2026-11-04';
  const entry = (id: number, regDatetime: string, extra: Record<string, unknown> = {}) => ({
    id,
    regDatetime,
    hydBalType: 'IN',
    hydBalName: 'Oral',
    inputQuantity: 100,
    ...extra,
  });

  describe('Eloísa intake and diuresis by hospital shift', () => {
    it('respects all four shift boundaries and adds next-day morning to the preceding night', () => {
      const result = parseFluidBalance(
        [
          entry(1, `${DAY}T07:59:59-05:00`),
          entry(2, `${DAY}T08:00:00-05:00`),
          entry(3, `${DAY}T19:59:59-05:00`),
          entry(4, `${DAY}T20:00:00-05:00`),
          entry(5, '2026-11-05T07:59:59-05:00'),
          entry(6, '2026-11-05T08:00:00-05:00'),
        ],
        DAY
      );
      expect(result.day).toEqual({ intakeMl: 200, urineOutputMl: 0, records: 2 });
      expect(result.night).toEqual({ intakeMl: 200, urineOutputMl: 0, records: 2 });
    });
    it('converts mainland and UTC instants, regardless of the workstation timezone', () => {
      expect(
        parseFluidBalance([entry(1, `${DAY}T09:59:00-03:00`), entry(2, `${DAY}T13:00:00Z`)], DAY)
          .day.intakeMl
      ).toBe(100);
      expect(parseFluidBalance([entry(3, '2026-07-10T14:00:00Z')], '2026-07-10').day.intakeMl).toBe(
        100
      );
    });
    it('counts only diuresis outputs, includes every author and deduplicates the same entry', () => {
      const urine = entry(1, `${DAY}T09:00:00-05:00`, {
        hydBalType: 'EG',
        hydBalName: ' Diurésis ',
        outputQuantity: -250,
        authorHealthCarePractitionerRoleName: 'TENS',
      });
      const result = parseFluidBalance(
        [
          urine,
          urine,
          entry(2, `${DAY}T10:00:00-05:00`, {
            inputQuantity: '125,5',
            authorHealthCarePractitionerId: 99,
          }),
          entry(3, `${DAY}T10:00:00-05:00`, {
            hydBalType: 'EG',
            hydBalName: 'Deposiciones',
            outputQuantity: -80,
          }),
          entry(4, `${DAY}T10:00:00-05:00`, { archived: true }),
          entry(5, `${DAY}T10:00:00-05:00`, { deleted: true }),
        ],
        DAY
      );
      expect(result.day).toEqual({ intakeMl: 125.5, urineOutputMl: 250, records: 2 });
    });
    it.each([
      { regDatetime: '2026-11-04' },
      { regDatetime: '2026-11-04T25:00:00' },
      { regDatetime: 'badZ' },
      { inputQuantity: '' },
      { inputQuantity: -10 },
      { inputQuantity: Infinity },
      { id: undefined },
      { hydBalType: 'unknown' },
    ])('rejects ambiguous clinical evidence: %j', extra => {
      expect(() => parseFluidBalance([entry(1, `${DAY}T09:00:00-05:00`, extra)], DAY)).toThrow();
    });
    it('rejects conflicting copies rather than counting an arbitrary revision', () => {
      expect(() =>
        parseFluidBalance(
          [
            entry(1, `${DAY}T09:00:00-05:00`),
            entry(1, `${DAY}T09:00:00-05:00`, { inputQuantity: 200 }),
          ],
          DAY
        )
      ).toThrow();
    });
    it('lists every output with its hour and kind, and counts what it cannot add up', () => {
      const output = (id: number, name: string, extra: Record<string, unknown> = {}) =>
        entry(id, `${DAY}T10:30:00-05:00`, {
          hydBalType: 'EG',
          hydBalName: name,
          inputQuantity: null,
          outputQuantity: -80,
          ...extra,
        });
      const { records, unread } = listFluidBalance([
        output(2, 'Deposiciones'),
        output(2, 'Deposiciones'),
        output(3, ' Diurésis '),
        entry(1, `${DAY}T13:15:00Z`, { inputQuantity: '125,5' }),
        output(4, 'Vómito', { outputQuantity: null }),
        output(5, 'Vómito', { regDatetime: '2026-11-04' }),
        output(6, 'Vómito', { deleted: true, outputQuantity: null }),
      ]);
      expect(unread).toBe(2);
      expect(
        records.map(({ at, kind, name, isUrine, ml }) => [
          new Date(at).toISOString().slice(11, 16),
          kind,
          name,
          isUrine,
          ml,
        ])
      ).toEqual([
        ['08:15', 'in', 'Oral', false, 125.5],
        ['10:30', 'out', 'Deposiciones', false, 80],
        ['10:30', 'out', 'Diurésis', true, 80],
      ]);
      expect(() =>
        listFluidBalance([output(7, 'Vómito'), output(7, 'Vómito', { outputQuantity: -90 })])
      ).toThrow();
    });
    it('reads the hour Eloísa writes without a zone on the Rapa Nui clock, in both seasons', () => {
      const urine = (id: number, regDatetime: string, ml: number) => ({
        id,
        regDatetime,
        hydBalType: 'EG',
        hydBalName: 'Diuresis ',
        inputQuantity: 0,
        outputQuantity: -ml,
        archived: false,
        deleted: false,
        deletedDateTime: null,
      });
      for (const [day, next] of [
        ['2026-01-05', '2026-01-06'],
        ['2026-07-10', '2026-07-11'],
      ] as const) {
        const entries = [
          urine(1, `${day}T19:00:33`, 200),
          urine(2, `${day}T21:51:13`, 300),
          urine(3, `${next}T02:53:07`, 150),
        ];
        const { records, unread } = listFluidBalance(entries);
        expect(unread).toBe(0);
        expect(
          records.map(({ at, ml, isUrine }) => [
            new Date(at).toISOString().slice(0, 16),
            ml,
            isUrine,
          ])
        ).toEqual([
          [`${day}T19:00`, 200, true],
          [`${day}T21:51`, 300, true],
          [`${next}T02:53`, 150, true],
        ]);
        const census = parseFluidBalance(entries, day);
        expect([census.day.urineOutputMl, census.night.urineOutputMl]).toEqual([200, 450]);
      }
    });
    it('distinguishes a verified empty period from zero volume explicitly recorded', () => {
      expect(parseFluidBalance([], DAY).day.records).toBe(0);
      expect(
        parseFluidBalance([entry(1, `${DAY}T09:00:00-05:00`, { inputQuantity: 0 })], DAY).day
      ).toEqual({ intakeMl: 0, urineOutputMl: 0, records: 1 });
    });
  });
});
