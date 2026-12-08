import { buildAdmissionAuditEntry } from '@/features/admin/admission-audit/admissionAuditModel';
import type { RayenClinicalPanelEvent } from '@/features/rayen-import/bridge/clinicalPanelBridge';
import { mapScalesFormsPayload } from '@/features/rayen-import/bridge/patientClinicalBundleChannel';
import { decodeClinicalReadFailure } from '@/features/rayen-import/contracts/clinicalReadError';
import type { RayenCensusSnapshot } from '@/features/rayen-import/contracts/rayenSnapshot';
import type { ClinicalFillCandidate } from '@/features/rayen-import/domain/clinicalFillCandidates';
import { createClinicalFormsAuthorizationRecovery } from '@/features/rayen-import/domain/clinicalFormsAuthorizationRecovery';
import { mergeClinicalSourceCheckpoint } from '@/features/rayen-import/domain/clinicalIncrementalSync';
import { compareStamps } from '@/features/rayen-import/mapping/clinicalPanelParsingUtils';
import type { ClinicalPanelEntry } from '@/features/rayen-import/mapping/clinicalPanelTypes';
import { parseClinicalPanel } from '@/features/rayen-import/mapping/parseClinicalPanel';
import { projectValidatedMedicationDays } from '@/features/rayen-import/mapping/projectValidatedMedicationDays';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('clinicalIncrementalSync', () => {
  describe('clinical incremental checkpoint', () => {
    it('classifies the same source fact as a duplicate without changing the checkpoint', () => {
      const first = mergeClinicalSourceCheckpoint(undefined, 'vitals', [
        { sourceId: 10, watermark: 10, value: { heartRate: 80 } },
      ]);
      const second = mergeClinicalSourceCheckpoint(first.checkpoint, 'vitals', [
        { sourceId: 10, watermark: 10, value: { heartRate: 80 } },
      ]);

      expect(first.metrics).toMatchObject({ newFacts: 1, duplicates: 0, corrections: 0 });
      expect(second.metrics).toMatchObject({ newFacts: 0, duplicates: 1, corrections: 0 });
      expect(second.changed).toBe(false);
      expect(second.checkpoint).toBe(first.checkpoint);
    });

    it('accepts a late correction with the same source identity and keeps no plaintext values', () => {
      const first = mergeClinicalSourceCheckpoint(undefined, 'scales', [
        { sourceId: 'BRADEN:10', watermark: 10, value: { total: 17, author: 'Persona Uno' } },
      ]);
      const corrected = mergeClinicalSourceCheckpoint(first.checkpoint, 'scales', [
        { sourceId: 'BRADEN:10', watermark: 10, value: { total: 11, author: 'Persona Uno' } },
      ]);

      expect(corrected.metrics).toMatchObject({ newFacts: 0, duplicates: 0, corrections: 1 });
      expect(corrected.changed).toBe(true);
      expect(JSON.stringify(corrected.checkpoint)).not.toContain('Persona Uno');
      expect(JSON.stringify(corrected.checkpoint)).not.toContain('BRADEN:10');
    });

    it('invalidates an incompatible checkpoint safely and rebuilds it from source truth', () => {
      const incompatible = {
        version: 99,
        fingerprintVersion: 99,
        sources: {},
      } as never;
      const result = mergeClinicalSourceCheckpoint(incompatible, 'staffing', [
        { watermark: '2026-07-27T08:00:00Z', value: { role: 'TENS' } },
      ]);

      expect(result.changed).toBe(true);
      expect(result.checkpoint).toMatchObject({ version: 3, fingerprintVersion: 1 });
      expect(result.metrics.newFacts).toBe(1);
    });

    it('counts only repeated identities as duplicates and retains the 128 newest facts', () => {
      const facts = Array.from({ length: 200 }, (_, index) => ({
        sourceId: index,
        watermark: index,
        value: { value: index },
      }));
      const first = mergeClinicalSourceCheckpoint(undefined, 'vitals', facts);

      expect(first.metrics).toEqual({
        received: 200,
        newFacts: 200,
        duplicates: 0,
        corrections: 0,
      });
      expect(first.checkpoint.sources.vitals?.packedFacts).toHaveLength(128);
      expect(first.checkpoint.sources.vitals?.watermark).toBe('199');

      const newestRetry = mergeClinicalSourceCheckpoint(first.checkpoint, 'vitals', [facts[199]]);
      expect(newestRetry.metrics).toMatchObject({ newFacts: 0, duplicates: 1, corrections: 0 });
    });

    it('reports duplicate identities inside one source response without treating retention as dedupe', () => {
      const repeated = { sourceId: 10, watermark: 10, value: { heartRate: 80 } };
      const result = mergeClinicalSourceCheckpoint(undefined, 'vitals', [repeated, repeated]);

      expect(result.metrics).toEqual({
        received: 2,
        newFacts: 1,
        duplicates: 1,
        corrections: 0,
      });
    });

    it('preserves retained overlap facts when a later response is partial or empty', () => {
      const first = mergeClinicalSourceCheckpoint(undefined, 'vitals', [
        { sourceId: 10, watermark: 10, value: { heartRate: 80 } },
        { sourceId: 11, watermark: 11, value: { heartRate: 81 } },
      ]);
      const partial = mergeClinicalSourceCheckpoint(first.checkpoint, 'vitals', [
        { sourceId: 11, watermark: 11, value: { heartRate: 81 } },
      ]);
      const empty = mergeClinicalSourceCheckpoint(partial.checkpoint, 'vitals', []);

      expect(partial.checkpoint.sources.vitals?.packedFacts).toHaveLength(2);
      expect(empty.changed).toBe(false);
      expect(empty.checkpoint).toBe(partial.checkpoint);
    });

    it('persists the lookback proven and attempted by a full-window read', () => {
      const validationAt = '2026-08-03T12:00:00.000Z';
      const result = mergeClinicalSourceCheckpoint(undefined, 'scales', [], {
        fullValidationAt: validationAt,
        fullValidationAttemptAt: validationAt,
        fullValidationLookbackDays: 22,
      });

      expect(result.checkpoint.sources.scales).toMatchObject({
        lastFullValidationAt: validationAt,
        lastFullValidationLookbackDays: 22,
        lastFullValidationAttemptAt: validationAt,
        lastFullValidationAttemptLookbackDays: 22,
      });
    });

    it('replaces previous validation coverage when a narrower window is recorded', () => {
      const baseline = mergeClinicalSourceCheckpoint(undefined, 'scales', [], {
        fullValidationAt: '2026-08-03T10:00:00.000Z',
        fullValidationAttemptAt: '2026-08-03T10:00:00.000Z',
        fullValidationLookbackDays: 22,
      });
      const narrowed = mergeClinicalSourceCheckpoint(baseline.checkpoint, 'scales', [], {
        fullValidationAt: '2026-08-03T12:00:00.000Z',
        fullValidationAttemptAt: '2026-08-03T12:00:00.000Z',
        fullValidationLookbackDays: 14,
      });

      expect(narrowed.checkpoint.sources.scales).toMatchObject({
        lastFullValidationLookbackDays: 14,
        lastFullValidationAttemptLookbackDays: 14,
      });
    });

    it('clears stale validation coverage when updated timestamps omit their window', () => {
      const baseline = mergeClinicalSourceCheckpoint(undefined, 'scales', [], {
        fullValidationAt: '2026-08-03T10:00:00.000Z',
        fullValidationAttemptAt: '2026-08-03T10:00:00.000Z',
        fullValidationLookbackDays: 22,
      });
      const withoutCoverage = mergeClinicalSourceCheckpoint(baseline.checkpoint, 'scales', [], {
        fullValidationAt: '2026-08-03T12:00:00.000Z',
        fullValidationAttemptAt: '2026-08-03T12:00:00.000Z',
      });

      expect(withoutCoverage.checkpoint.sources.scales).toMatchObject({
        lastFullValidationAt: '2026-08-03T12:00:00.000Z',
        lastFullValidationAttemptAt: '2026-08-03T12:00:00.000Z',
      });
      expect(
        withoutCoverage.checkpoint.sources.scales?.lastFullValidationLookbackDays
      ).toBeUndefined();
      expect(
        withoutCoverage.checkpoint.sources.scales?.lastFullValidationAttemptLookbackDays
      ).toBeUndefined();
    });

    it('migra un checkpoint v2 (facts legados): los reconoce como conocidos y reescribe empaquetado', () => {
      const fact = { sourceId: 'braden-1', watermark: '100', value: { score: 17 } };
      const modern = mergeClinicalSourceCheckpoint(undefined, 'scales', [fact]);
      const packed = modern.checkpoint.sources.scales?.packedFacts;
      expect(packed).toHaveLength(1);
      // Los strings empaquetados no llevan el prefijo v1- (vive a nivel checkpoint)
      // y pesan aprox. la mitad que el objeto por hecho de la v2.
      expect(packed?.[0]).not.toContain('v1-');
      expect(packed?.[0]).toContain('|');

      const legacyV2 = {
        version: 2,
        fingerprintVersion: 1,
        sources: {
          scales: {
            watermark: '100',
            facts: modern.checkpoint.sources.scales!.packedFacts!.map(item => {
              const [identity, fingerprint, watermark] = item.split('|');
              return { identity: `v1-${identity}`, fingerprint: `v1-${fingerprint}`, watermark };
            }),
          },
        },
      };

      const migrated = mergeClinicalSourceCheckpoint(legacyV2, 'scales', [fact]);
      // El hecho ya era conocido en la forma v2: no cuenta como nuevo.
      expect(migrated.metrics).toMatchObject({ newFacts: 0, duplicates: 1, corrections: 0 });
      expect(migrated.checkpoint.version).toBe(3);
      expect(migrated.checkpoint.sources.scales?.packedFacts).toHaveLength(1);
      expect(migrated.checkpoint.sources.scales?.facts).toBeUndefined();
    });
  });
});

describe('clinicalPanelStampOrder', () => {
  const ZONES = [
    'UTC',
    'America/Santiago',
    'Pacific/Easter',
    'Pacific/Auckland',
    'Pacific/Pago_Pago',
  ];
  const SHIFTS = [-13, -6, -5, -1, 1, 5, 6, 13];

  const deviceZone = process.env.TZ;
  afterEach(() => {
    if (deviceZone === undefined) delete process.env.TZ;
    else process.env.TZ = deviceZone;
  });

  /** `iso` (UTC, without offset) moved by `hours`, still without offset. */
  const shifted = (iso: string, hours: number): string =>
    new Date(Date.parse(`${iso}Z`) + hours * 3_600_000).toISOString().slice(0, 19);

  /** The same result with the device in each zone. */
  const inEveryZone = <T>(run: () => T): T[] =>
    ZONES.map(zone => {
      process.env.TZ = zone;
      return run();
    });

  const order = (stamp: string): ClinicalPanelEntry => ({
    id: '910',
    kind: 'pharma',
    title: 'CEFTRIAXONA',
    text: '1 g c/8 h',
    author: '',
    role: '',
    publishedAt: stamp,
    prescribedAt: stamp,
    archived: false,
    suspended: false,
    finalized: false,
    isNew: false,
    crossedOut: false,
  });

  const project = (
    validations: string[],
    stamp: string,
    state: Record<string, unknown> = {},
    sourceDays: string[] = []
  ) =>
    projectValidatedMedicationDays({
      treatmentValidations: validations,
      candidatesByMedicationId: new Map([['910', [order(stamp)]]]),
      sourceMedicationDays: new Set(sourceDays),
      medicationStates: new Map([['910', state]]),
    }).map(entry => entry.publishedAt);

  const event = (over: Partial<RayenClinicalPanelEvent>): RayenClinicalPanelEvent => ({
    publishDatetime: '2026-07-15T08:00:00',
    evolutionResume: [],
    shiftChangeResume: [],
    patientPharmaIndicationResume: [],
    patientFreeIndicationResume: [],
    nutritionOrderResume: [],
    restResume: [],
    ...over,
  });

  describe('stamp order without offsets, against Date.parse on a Rapa Nui device', () => {
    // Mulberry32 with a fixed seed: the same pairs on every run.
    const random = (() => {
      let seed = 20261114;
      return () => {
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
      };
    })();
    // Around both clock changes of 2026 and anywhere in the year.
    const anchors = ['2026-04-04T21:00:00', '2026-09-05T22:00:00', '2026-01-01T00:00:00'];
    const stamp = (): string => {
      const anchor = anchors[Math.floor(random() * anchors.length)];
      const span = anchor.startsWith('2026-01') ? 365 * 24 : 6;
      return shifted(anchor, Math.floor((random() - 0.5) * 2 * span * 3600) / 3600);
    };
    // 21:00–21:59 of 04-04 happens twice; 22:00–22:59 of 05-09 does not exist in Rapa Nui.
    const changeHour = (value: string): 'repeated' | 'missing' | null =>
      value.startsWith('2026-04-04T21:')
        ? 'repeated'
        : value.startsWith('2026-09-05T22:')
          ? 'missing'
          : null;

    it('gives the same order outside the hours of a clock change', () => {
      process.env.TZ = 'Pacific/Easter';
      const disagreements: Array<{ a: string; b: string }> = [];
      for (let i = 0; i < 20_000; i += 1) {
        const a = stamp();
        const b = stamp();
        if (Math.sign(compareStamps(a, b)) !== Math.sign(Date.parse(a) - Date.parse(b))) {
          disagreements.push({ a, b });
        }
      }
      for (const { a, b } of disagreements) expect(changeHour(a) ?? changeHour(b)).not.toBeNull();
      // Only the missing hour disagrees: Date.parse moves it an hour ahead, the wall clock keeps it.
      expect(disagreements.length).toBeGreaterThan(0);
      expect(
        disagreements.every(
          ({ a, b }) => changeHour(a) === 'missing' || changeHour(b) === 'missing'
        )
      ).toBe(true);
    });
  });

  describe('stamp comparisons are the same on every device', () => {
    it('keeps a projected sheet when the validation carries its offset (R1)', () => {
      const sheets = inEveryZone(() =>
        parseClinicalPanel(
          [
            event({
              publishDatetime: '2026-07-15T06:10:00Z',
              validationDatetime: '2026-07-15T06:10:00Z',
              patientPharmaIndicationResume: [
                {
                  MRE_ID: 910,
                  DESCRIPTOR: 'CEFTRIAXONA',
                  PUBLISH_DATETIME: '2026-07-15T05:30:00Z',
                },
              ],
            }),
          ],
          { carePlanHeaders: [], medicationStates: [{ id: 910 }] }
        ).indicationDays.map(day => [day.day, day.active.map(entry => entry.validitySource)])
      );
      for (const sheet of sheets) {
        expect(sheet).toEqual([
          ['2026-07-15', ['daily-validation']],
          ['2026-07-14', ['indication']],
        ]);
      }
    });

    it('chooses the original order of an admission in the repeated hour (R2)', () => {
      // 02:50Z is 21:50 and 03:10Z is 21:10 of 04-04 in Rapa Nui: the original came first.
      const versions = ['2026-04-05T02:50:00', '2026-04-05T03:10:00'].map((stamp, i) =>
        event({
          publishDatetime: '2026-04-05T08:00:00',
          patientPharmaIndicationResume: [
            {
              MRE_ID: 910,
              DESCRIPTOR: 'CEFTRIAXONA',
              POSOLOGY: i ? 'revisión posterior' : 'original',
              PUBLISH_DATETIME: stamp,
            },
          ],
        })
      );
      const patient = {
        key: 'person:1',
        episodeId: '1',
        patientName: 'Paciente Sintético',
        document: '12.345.678-5',
        admissionDate: '2026-04-04',
        admissionTime: '20:00',
      };
      for (const events of [versions, [...versions].reverse()]) {
        const chosen = inEveryZone(() =>
          buildAdmissionAuditEntry(patient, events, [], 'first-set').indications.map(n => n.text)
        );
        expect(chosen).toEqual(ZONES.map(() => ['original']));
      }
    });

    describe('a stamp without offset inside the repeated hour', () => {
      // Two versions of an order (21:50 then 21:10 of 04-04 in Rapa Nui, 20 real minutes apart) and a
      // free indication written 21:30 without offset. A pairwise rule formed a cycle here and the
      // result depended on the order the events arrived in.
      const first = '2026-04-05T02:50:00Z';
      const later = '2026-04-05T03:10:00Z';
      const naive = '2026-04-04T21:30:00';
      const permutations = <T>(items: T[]): T[][] =>
        items.length <= 1
          ? [items]
          : items.flatMap((item, i) =>
              permutations([...items.slice(0, i), ...items.slice(i + 1)]).map(rest => [
                item,
                ...rest,
              ])
            );

      it('orders mixed stamps the same way whatever order they arrive in', () => {
        const sorted = permutations([first, later, naive]).flatMap(stamps =>
          inEveryZone(() => [...stamps].sort(compareStamps).join(' '))
        );
        expect(new Set(sorted)).toEqual(new Set([[naive, first, later].join(' ')]));
      });

      it('never takes the later version as the first order of an admission', () => {
        const events = [
          ...['2026-04-05T02:50:00', '2026-04-05T03:10:00'].map((stamp, i) =>
            event({
              publishDatetime: '2026-04-05T08:00:00',
              patientPharmaIndicationResume: [
                {
                  MRE_ID: 910,
                  DESCRIPTOR: 'CEFTRIAXONA',
                  POSOLOGY: i ? 'revisión posterior' : 'original',
                  PUBLISH_DATETIME: stamp,
                },
              ],
            })
          ),
          event({
            publishDatetime: '2026-04-05T08:00:00',
            patientFreeIndicationResume: [
              { AMRE_ID: 77, INDICATION: 'Reposo relativo', PUBLISH_DATETIME: naive },
            ],
          }),
        ];
        const patient = {
          key: 'person:1',
          episodeId: '1',
          patientName: 'Paciente Sintético',
          document: '12.345.678-5',
          admissionDate: '2026-04-04',
          admissionTime: '20:00',
        };
        const chosen = permutations(events).flatMap(input =>
          inEveryZone(() =>
            JSON.stringify(
              buildAdmissionAuditEntry(patient, input, [], 'first-set')
                .indications.filter(n => n.kind === 'pharma')
                .map(n => n.text)
            )
          )
        );
        expect(new Set(chosen).size).toBe(1);
        expect(chosen[0]).not.toContain('revisión posterior');
      });
    });

    describe.each(SHIFTS)('%i hours from each threshold', hours => {
      const after = hours > 0;
      // 18:00Z is 12:00 in Rapa Nui (winter, UTC-6).
      const noonInstant = '2026-07-15T18:00:00Z';

      it('compares an order with a validation, with and without offset', () => {
        const wall = inEveryZone(
          () => project([shifted('2026-07-15T12:00:00', hours)], noonInstant).length
        );
        const instant = inEveryZone(
          () => project([`${shifted('2026-07-15T18:00:00', hours)}Z`], noonInstant).length
        );
        expect(wall).toEqual(ZONES.map(() => (after ? 1 : 0)));
        expect(instant).toEqual(ZONES.map(() => (after ? 1 : 0)));
      });

      it('compares a validation with an inactivation of the other clock (R3)', () => {
        const end = `${shifted('2026-07-15T18:00:00', hours)}Z`;
        const ended = inEveryZone(
          () =>
            project(['2026-07-15T12:00:00'], '2026-07-14T18:00:00Z', { endDateTime: end }, [
              '910:2026-07-14',
            ]).length
        );
        const earliest = inEveryZone(
          () =>
            project(
              ['2026-07-15T12:00:00'],
              '2026-07-14T18:00:00Z',
              { endDateTime: end, deletedDateTime: '2026-07-15T13:00:00' },
              ['910:2026-07-14']
            ).length
        );
        expect(ended).toEqual(ZONES.map(() => (after ? 1 : 0)));
        expect(earliest).toEqual(ZONES.map(() => (after ? 1 : 0)));
      });

      it('keeps the latest validation of a day, with and without offset (R3)', () => {
        const second = `${shifted('2026-07-15T18:00:00', hours)}Z`;
        const chosen = inEveryZone(() =>
          project(['2026-07-15T12:00:00', second], '2026-07-13T18:00:00Z', {}, ['910:2026-07-13'])
        );
        for (const zone of chosen) expect(zone).toEqual(chosen[0]);
        if (Math.abs(hours) <= 6) {
          expect(chosen[0]).toEqual([after ? second : '2026-07-15T12:00:00']);
        }
      });
    });
  });
});

describe('clinicalReadErrorContract', () => {
  const legacyDenied = 'Las escalas no fueron autorizadas para el episodio de esta pestaña.';
  const candidate = {
    bedId: 'R1',
    clinicalCrib: false,
    patient: {
      patientName: 'Paciente sintético',
      rut: '12.345.678-5',
      clinicalEpisodeId: '142040',
    },
  } as ClinicalFillCandidate;

  const recovery = () => {
    const deps = {
      readForms: vi.fn(async () => ({ forms: [] })),
      refreshSnapshot: vi.fn(
        async () =>
          ({ encounters: [{ encounterId: '142040', run: '12345678-5' }] }) as RayenCensusSnapshot
      ),
      verifyEpisode: vi.fn(async () => []),
    };
    const reader = createClinicalFormsAuthorizationRecovery(
      [candidate],
      new AbortController().signal,
      {
        ...deps,
      }
    );
    return { reader, deps };
  };

  describe('clinical read error wire compatibility', () => {
    it.each([
      ['episode_not_authorized', 'Mensaje actualizado'],
      [undefined, legacyDenied],
    ] as const)(
      'renews verified episode for new and legacy denial: %s',
      async (errorCode, error) => {
        const { reader, deps } = recovery();
        reader.observe('142040', { forms: [], error, errorCode });
        await reader.readForms('142040');
        expect(deps.refreshSnapshot).toHaveBeenCalledTimes(1);
        expect(deps.readForms).toHaveBeenCalledTimes(1);
      }
    );
    it.each(['permission_denied', 'session_required', 'future_code', null, 42])(
      'never interprets an explicit non-authorization code through its message: %s',
      async code => {
        const { reader, deps } = recovery();
        reader.observe(
          '142040',
          mapScalesFormsPayload({ forms: [], error: legacyDenied, errorCode: code })
        );
        await reader.readForms('142040');
        expect(deps.refreshSnapshot).not.toHaveBeenCalled();
        expect(deps.verifyEpisode).not.toHaveBeenCalled();
      }
    );
    it('preserves successful empty forms and rejects a code-only failure', () => {
      expect(mapScalesFormsPayload({ forms: [] })).toEqual({ forms: [] });
      expect(mapScalesFormsPayload({ forms: [], errorCode: 'session_required' })).toMatchObject({
        errorCode: 'session_required',
        error: expect.any(String),
      });
    });
    it('classifies malformed source data separately from a valid empty response', () => {
      expect(mapScalesFormsPayload({ forms: {} })).toMatchObject({ errorCode: 'invalid_response' });
    });
    it('treats unknown codes as failures without falling back to a legacy authorization phrase', () => {
      expect(decodeClinicalReadFailure({ error: legacyDenied, errorCode: 'future_code' })).toEqual({
        error: legacyDenied,
        errorCode: 'unexpected',
      });
    });
  });
});
