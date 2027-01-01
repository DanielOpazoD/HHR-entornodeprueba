import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import { EMPTY_PATIENT } from '@/constants/patient';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import type { DischargeEntry } from '@/features/rayen-import/contracts/censusImportDiff';
import type { NursingStaffingProposal } from '@/features/rayen-import/contracts/nursingShiftInference';
import { applyCrossDayDiff } from '@/features/rayen-import/domain/applyCrossDayDiff';
import type { CrossDayEntry } from '@/features/rayen-import/domain/applyCrossDayDiff';
import {
  buildNursingShiftProposalPatch,
  reconcileNursingShiftProposal,
} from '@/features/rayen-import/workflow/applyNursingShiftProposal';
import { applyHistoricalCudyrBatchAuthoritatively } from '@/features/rayen-import/workflow/applyHistoricalCudyr';
import { DataFactory } from '@/tests/factories/DataFactory';
import { buildMockDailyRecordRepository } from '@/tests/factories/dailyRecordRepositoryMock';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { ImportedCudyr } from '@/types/domain/evaluationScores';
import type { PatientData } from '@/types/domain/patient';
import { describe, expect, it, vi } from 'vitest';

describe('applyCrossDayMotherNewborn', () => {
  const day = '2026-07-11';
  const ctx = {
    idFactory: () => 'random-id',
    now: new Date(2026, 6, 12, 15, 30, 0),
    syncRunId: 'cross-day-run-1',
  };
  const sharedRun = '11.111.111-1';

  const makeRecord = (discharges: DailyRecord['discharges'] = []): DailyRecord => ({
    date: day,
    beds: {},
    discharges,
    transfers: [],
    cma: [],
    lastUpdated: '',
    activeExtraBeds: [],
  });

  const dischargeEntry = (patientName: string, encounterId: string): DischargeEntry => ({
    bedId: 'H4C2',
    rut: sharedRun,
    patientName,
    encounterId,
    kind: 'alta',
    status: 'Vivo',
    reason: 'administrative-discharge',
    correctedDay: day,
    correctedTime: '14:44',
  });

  const patient = (patientName: string, clinicalEpisodeId: string): PatientData => ({
    ...EMPTY_PATIENT,
    bedId: 'H4C2',
    rut: sharedRun,
    patientName,
    clinicalEpisodeId,
  });

  describe('historical mother and newborn discharge writer', () => {
    it('keeps the exact historical newborn snapshot when its mother is already discharged', () => {
      const motherEntry = dischargeEntry('Madre Sintética', '910001');
      const childEntry = dischargeEntry('RN de Madre Sintética', '910080');
      const motherMovement = applyCrossDayDiff(
        makeRecord(),
        [
          {
            entry: motherEntry,
            patient: patient(motherEntry.patientName, '910001'),
          },
        ],
        ctx
      ).record.discharges[0];
      const child = {
        ...patient(childEntry.patientName, '910080'),
        bedMode: 'Cuna' as const,
        rut: '',
        handoffNoteNightShift: 'Nota neonatal conservada',
      };
      const current = {
        ...makeRecord([motherMovement]),
        beds: { H4C2: { ...patient(motherEntry.patientName, '910001'), clinicalCrib: child } },
      };
      const result = applyCrossDayDiff(
        current,
        [
          {
            entry: childEntry,
            patient: { ...child, handoffNoteNightShift: '' },
            isNested: true,
          },
        ],
        ctx
      );
      expect(result.record.beds).toEqual(current.beds);
      expect(result.record.discharges[0]).toEqual(motherMovement);
      expect(result.record.discharges[1]).toMatchObject({
        isNested: true,
        rut: '',
        originalData: { handoffNoteNightShift: 'Nota neonatal conservada' },
      });
      expect(current.beds.H4C2.clinicalCrib).toEqual(child);
    });
    it('uses exact episodes, preserves nested scope, replays safely and repairs a partial run', () => {
      const motherEntry = dischargeEntry('Paciente Madre Sintética', '910001');
      const newbornEntry = dischargeEntry('Rn De Paciente Madre Sintética', '910080');
      const entries: CrossDayEntry[] = [
        { entry: motherEntry, patient: patient(motherEntry.patientName, '910001') },
        {
          entry: newbornEntry,
          patient: { ...patient(newbornEntry.patientName, '910080'), bedMode: 'Cuna' },
          isNested: true,
        },
      ];

      const first = applyCrossDayDiff(makeRecord(), entries, ctx);
      expect(first.applied).toBe(2);
      expect(first.record.discharges.map(discharge => discharge.id).sort()).toEqual([
        'rayen-egreso:episode-910001:2026-07-11',
        'rayen-egreso:episode-910080:2026-07-11',
      ]);
      expect(first.record.discharges.filter(discharge => discharge.isNested)).toHaveLength(1);

      const replay = applyCrossDayDiff(first.record, entries, ctx);
      expect(replay.applied).toBe(0);
      expect(replay.record.discharges).toHaveLength(2);

      const motherOnly = makeRecord(
        first.record.discharges.filter(discharge => discharge.clinicalEpisodeId === '910001')
      );
      const repaired = applyCrossDayDiff(motherOnly, entries, ctx);
      expect(repaired.applied).toBe(1);
      expect(repaired.record.discharges).toHaveLength(2);
      expect(repaired.record.discharges.find(discharge => discharge.isNested)).toMatchObject({
        clinicalEpisodeId: '910080',
      });
    });
  });
});

describe('applyHistoricalCudyr.authority', () => {
  const cudyr: ImportedCudyr = {
    category: 'C1',
    recordedDate: '2026-07-29',
    recordedAt: '2026-07-30T02:15:00Z',
    source: 'Eloísa · Gestión de Camas',
  };

  const record = (revision: string): DailyRecord =>
    DataFactory.createMockDailyRecord('2026-07-29', {
      beds: {
        H2C1: {
          ...createEmptyPatient('H2C1'),
          patientName: 'Paciente',
          clinicalEpisodeId: '142000',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
      activeExtraBeds: [],
      lastUpdated: revision,
    });

  const sourceRecord = (): DailyRecord =>
    ({ ...record('revision-source'), date: '2026-07-30' }) satisfies DailyRecord;

  describe('historical CUDYR remote authority', () => {
    it('stops before dispatch when the historical authoritative read crosses the session boundary', async () => {
      let changed = false;
      const applyBatch = vi.fn();
      const dailyRecord: DailyRecordRepositoryPort = {
        ...buildMockDailyRecordRepository(),
        getAuthoritativeForDate: vi.fn(async () => {
          changed = true;
          return record('revision-1');
        }),
      };
      await expect(
        applyHistoricalCudyrBatchAuthoritatively({
          dailyRecord,
          sourceRecord: sourceRecord(),
          censusDay: '2026-07-29',
          items: [{ clinicalEpisodeId: '142000', cudyr }],
          role: 'admin',
          runId: 'run-a',
          applyBatch,
          checkSession: () => {
            if (changed) throw new Error('La sesión cambió.');
          },
        })
      ).rejects.toThrow('La sesión cambió.');
      expect(applyBatch).not.toHaveBeenCalled();
    });

    it.each(['admin', 'nurse_hospital'] as const)(
      'never consults a local fallback when Firestore authority is unavailable (%s)',
      async role => {
        const repository: DailyRecordRepositoryPort = {
          ...buildMockDailyRecordRepository(),
          getAuthoritativeForDate: vi.fn().mockRejectedValue(new Error('Firestore unavailable')),
          getForDateWithMeta: vi.fn().mockResolvedValue({ record: record('local-stale') }),
        };

        await expect(
          applyHistoricalCudyrBatchAuthoritatively({
            sourceRecord: sourceRecord(),
            runId: 'synthetic-run',
            dailyRecord: repository,
            censusDay: '2026-07-29',
            items: [{ clinicalEpisodeId: '142000', cudyr }],
            role,
          })
        ).rejects.toThrow('Firestore unavailable');

        expect(repository.getForDateWithMeta).not.toHaveBeenCalled();
        expect(repository.updatePartial).not.toHaveBeenCalled();
      }
    );

    it.each(['admin', 'nurse_hospital'] as const)(
      'preserves an authoritative administrative result and adjacent scales (%s)',
      async role => {
        const historicalRecord = record('revision-1');
        historicalRecord.beds.H2C1.evaluationScores = {
          braden: { total: 18 },
          downton: { total: 2 },
          cudyr: {
            category: 'D2',
            recordedDate: '2026-07-29',
            source: 'HHR · ajuste administrativo',
          },
        } as never;
        const repository: DailyRecordRepositoryPort = {
          ...buildMockDailyRecordRepository(),
          getAuthoritativeForDate: vi.fn().mockResolvedValue(historicalRecord),
        };
        const applyBatch = vi.fn();

        await expect(
          applyHistoricalCudyrBatchAuthoritatively({
            dailyRecord: repository,
            sourceRecord: sourceRecord(),
            censusDay: '2026-07-29',
            items: [{ clinicalEpisodeId: '142000', cudyr }],
            role,
            runId: 'run-authoritative',
            applyBatch,
          })
        ).resolves.toEqual({
          results: [
            {
              clinicalEpisodeId: '142000',
              persisted: false,
              changed: false,
              administrativeOverridePreserved: true,
            },
          ],
        });

        expect(applyBatch).not.toHaveBeenCalled();
        expect(historicalRecord.beds.H2C1.evaluationScores).toMatchObject({
          braden: { total: 18 },
          downton: { total: 2 },
          cudyr: { category: 'D2', source: 'HHR · ajuste administrativo' },
        });
      }
    );

    it.each(['admin', 'nurse_hospital'] as const)(
      'drops a rebuilt operation when a concurrent administrative adjustment becomes authoritative (%s)',
      async role => {
        const administrativeRecord = record('revision-2');
        administrativeRecord.beds.H2C1.evaluationScores = {
          cudyr: {
            category: 'D2',
            recordedDate: '2026-07-29',
            source: 'HHR · ajuste administrativo',
          },
        } as never;
        const repository: DailyRecordRepositoryPort = {
          ...buildMockDailyRecordRepository(),
          getAuthoritativeForDate: vi.fn().mockResolvedValue(record('revision-1')),
        };
        const applyBatch = vi
          .fn()
          .mockImplementation(
            async (input: { rebuildOperations: (record: DailyRecord) => unknown[] }) => {
              expect(input.rebuildOperations(administrativeRecord)).toEqual([]);
              return { patientWrites: 0, historySnapshots: 0, retries: 1 };
            }
          );

        await expect(
          applyHistoricalCudyrBatchAuthoritatively({
            dailyRecord: repository,
            sourceRecord: sourceRecord(),
            censusDay: '2026-07-29',
            items: [{ clinicalEpisodeId: '142000', cudyr }],
            role,
            runId: 'run-concurrent-admin',
            applyBatch,
          })
        ).resolves.toEqual({
          results: [
            {
              clinicalEpisodeId: '142000',
              persisted: false,
              changed: false,
              administrativeOverridePreserved: true,
            },
          ],
          retries: 1,
        });
      }
    );

    it.each(['admin', 'nurse_hospital'] as const)(
      'keeps enforced work pending when the authoritative remote read fails (%s)',
      async role => {
        const repository: DailyRecordRepositoryPort = {
          ...buildMockDailyRecordRepository(),
          getAuthoritativeForDate: vi.fn().mockRejectedValue(new Error('remote read failed')),
          getForDateWithMeta: vi.fn().mockResolvedValue({ record: record('local-stale') }),
        };
        const applyBatch = vi.fn();

        await expect(
          applyHistoricalCudyrBatchAuthoritatively({
            dailyRecord: repository,
            sourceRecord: sourceRecord(),
            censusDay: '2026-07-29',
            items: [{ clinicalEpisodeId: '142000', cudyr }],
            role,
            runId: 'run-remote-failure',
            applyBatch,
          })
        ).rejects.toThrow('remote read failed');

        expect(repository.getForDateWithMeta).not.toHaveBeenCalled();
        expect(applyBatch).not.toHaveBeenCalled();
      }
    );
  });
});

describe('applyNursingShiftProposal.identity-catalog', () => {
  const suggestion = (names: string[], catalogNames: string[] = names) => ({
    names,
    catalogNames,
    candidates: names.map((name, index) => ({
      name,
      observedNames: [name],
      records: 2,
      patients: 2,
      activeHours: 2,
      score: 16 - index,
      hasShiftChange: false,
      catalogMatched: true,
    })),
    ignoredBoundaryRecords: 0,
    ambiguous: false,
  });

  const withIdentityAliases = (
    value: ReturnType<typeof suggestion>,
    aliases: Record<string, string[]>
  ): ReturnType<typeof suggestion> => ({
    ...value,
    candidates: value.candidates.map(candidate => ({
      ...candidate,
      identityAliases: aliases[candidate.name] ?? [],
    })),
  });

  const proposal: NursingStaffingProposal = {
    censusDate: '2026-07-20',
    day: suggestion([]),
    night: suggestion([]),
  };

  const record = (overrides: Partial<DailyRecord> = {}): DailyRecord =>
    ({
      date: '2026-07-20',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      activeExtraBeds: [],
      nursesDayShift: ['', ''],
      nursesNightShift: ['', ''],
      tensDayShift: ['', '', ''],
      tensNightShift: ['', '', ''],
      lastUpdated: '',
      ...overrides,
    }) as DailyRecord;

  describe('nursing shift catalog identity reconciliation', () => {
    it('does not replace a complete roster when Eloisa only adds second surnames', () => {
      const current = record({ nursesNightShift: ['Camila Soto', 'Pedro Moreno'] });
      const review = reconcileNursingShiftProposal(current, {
        ...proposal,
        night: withIdentityAliases(suggestion(['Camila Soto Alegría', 'Pedro Moreno Opazo']), {
          'Camila Soto Alegría': ['Camila Soto'],
          'Pedro Moreno Opazo': ['Pedro Moreno'],
        }),
      });

      expect(review.night.names).toEqual([]);
      expect(review.night.alreadyAssigned).toEqual(['Camila Soto Alegría', 'Pedro Moreno Opazo']);
      expect(review.night.replaceStandardSlots).toBe(false);
      expect(review.night.currentNames).toBeUndefined();
      expect(buildNursingShiftProposalPatch(current, review)).toBeNull();
    });

    it('keeps distinct exact candidates even when their names share tokens', () => {
      const current = record();
      const review = reconcileNursingShiftProposal(current, {
        ...proposal,
        day: suggestion(['Ana Pérez', 'Ana Pérez Soto', 'Ana Pérez Rojas']),
      });

      expect(review.day.names).toEqual(['Ana Pérez', 'Ana Pérez Soto']);
      expect(review.day.candidates).toHaveLength(3);
      expect(review.day.ambiguous).toBe(false);
      expect(buildNursingShiftProposalPatch(current, review)?.nursesDayShift).toEqual([
        'Ana Pérez',
        'Ana Pérez Soto',
      ]);
    });

    it('does not treat a candidate self-observation as an ambiguous second identity', () => {
      const current = record({ nursesDayShift: ['Ana Pérez', ''] });
      const review = reconcileNursingShiftProposal(current, {
        ...proposal,
        day: suggestion(['Ana Pérez', 'Ana Pérez Soto']),
      });

      expect(review.day.ambiguous).toBe(false);
      expect(review.day.alreadyAssigned).toEqual(['Ana Pérez']);
      expect(review.day.names).toEqual(['Ana Pérez Soto']);
      expect(buildNursingShiftProposalPatch(current, review)?.nursesDayShift).toEqual([
        'Ana Pérez',
        'Ana Pérez Soto',
      ]);
    });

    it('removes a non-catalog short alias when every known full identity is selected', () => {
      const current = record();
      const inferred = withIdentityAliases(
        suggestion(['Ana Pérez Soto', 'Ana Pérez Rojas'], ['Ana Pérez Soto', 'Ana Pérez Rojas']),
        {
          'Ana Pérez Soto': ['Ana Pérez'],
          'Ana Pérez Rojas': ['Ana Pérez'],
        }
      );
      const review = reconcileNursingShiftProposal(current, {
        ...proposal,
        day: { ...inferred, names: ['Ana Pérez', 'Ana Pérez Soto', 'Ana Pérez Rojas'] },
      });

      expect(review.day.names).toEqual(['Ana Pérez Soto', 'Ana Pérez Rojas']);
      expect(review.day.ambiguous).toBe(false);
      expect(buildNursingShiftProposalPatch(current, review)?.nursesDayShift).toEqual([
        'Ana Pérez Soto',
        'Ana Pérez Rojas',
      ]);
    });

    it('does not merge full identities that share the same observed short alias', () => {
      const current = record();
      const inferred = suggestion(['Ana Pérez Soto', 'Ana Pérez Rojas']);
      const review = reconcileNursingShiftProposal(current, {
        ...proposal,
        day: {
          ...inferred,
          candidates: inferred.candidates.map(candidate => ({
            ...candidate,
            observedNames: ['Ana Pérez'],
          })),
        },
      });

      expect(review.day.names).toEqual(['Ana Pérez Soto', 'Ana Pérez Rojas']);
    });

    it('does not reinterpret an exact short candidate from catalog shape alone', () => {
      const current = record();
      const review = reconcileNursingShiftProposal(current, {
        ...proposal,
        day: suggestion(['Ana Pérez'], ['Ana Pérez', 'Ana Pérez Soto', 'Ana Pérez Rojas']),
      });

      expect(review.day.names).toEqual(['Ana Pérez']);
      expect(review.day.ambiguous).toBe(false);
      expect(buildNursingShiftProposalPatch(current, review)?.nursesDayShift).toEqual([
        'Ana Pérez',
        '',
      ]);
    });

    it('quarantines a full proposal when an occupied short alias is ambiguous', () => {
      const current = record({ nursesDayShift: ['Ana Pérez', ''] });
      const review = reconcileNursingShiftProposal(current, {
        ...proposal,
        day: withIdentityAliases(
          suggestion(['Ana Pérez Soto'], ['Ana Pérez', 'Ana Pérez Soto', 'Ana Pérez Rojas']),
          { 'Ana Pérez Soto': ['Ana Pérez'] }
        ),
      });

      expect(review.day.names).toEqual([]);
      expect(review.day.ambiguous).toBe(true);
      expect(buildNursingShiftProposalPatch(current, review)).toBeNull();
    });

    it('uses other occupied full names when deciding whether a short alias is ambiguous', () => {
      const current = record({ nursesDayShift: ['Ana Pérez', 'Ana Pérez Rojas'] });
      const review = reconcileNursingShiftProposal(current, {
        ...proposal,
        day: withIdentityAliases(suggestion(['Ana Pérez Soto'], ['Ana Pérez Soto']), {
          'Ana Pérez Soto': ['Ana Pérez'],
        }),
      });

      expect(review.day.names).toEqual([]);
      expect(review.day.ambiguous).toBe(true);
      expect(buildNursingShiftProposalPatch(current, review)).toBeNull();
    });

    it('keeps selected exact candidates distinct from unselected catalog names', () => {
      const current = record();
      const review = reconcileNursingShiftProposal(current, {
        ...proposal,
        day: suggestion(
          ['Ana Pérez', 'Ana Pérez Soto', 'Ana Pérez Rojas'],
          ['Ana Pérez', 'Ana Pérez Soto', 'Ana Pérez Rojas', 'Ana Pérez Díaz']
        ),
      });

      expect(review.day.ambiguous).toBe(false);
      expect(buildNursingShiftProposalPatch(current, review)?.nursesDayShift).toEqual([
        'Ana Pérez',
        'Ana Pérez Soto',
      ]);
    });

    it('never duplicates an exact occupied short label from an unreconciled proposal', () => {
      const current = record({ nursesDayShift: ['Ana Pérez', ''] });
      const rawProposal: NursingStaffingProposal = {
        ...proposal,
        day: suggestion(['Ana Pérez'], ['Ana Pérez', 'Ana Pérez Soto', 'Ana Pérez Rojas']),
      };

      expect(buildNursingShiftProposalPatch(current, rawProposal)).toBeNull();
    });

    it('does not replace an occupied short alias when multiple full identities are known', () => {
      const current = record({ nursesDayShift: ['Ana Pérez', 'Manual'] });
      const rawReplacement: NursingStaffingProposal = {
        ...proposal,
        day: {
          ...withIdentityAliases(
            suggestion(
              ['Ana Pérez Soto', 'Nueva Enfermera'],
              ['Ana Pérez Soto', 'Ana Pérez Rojas', 'Nueva Enfermera']
            ),
            { 'Ana Pérez Soto': ['Ana Pérez'] }
          ),
          currentNames: ['Ana Pérez', 'Manual'],
          replaceStandardSlots: true,
        },
      };

      expect(buildNursingShiftProposalPatch(current, rawReplacement)).toBeNull();
    });
  });
});
