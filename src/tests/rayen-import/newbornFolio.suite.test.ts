import {
  dischargeRow,
  encounter,
  newborn,
  recordWith,
  REFERENCE,
  snapshotOf,
} from './clinicalCribDischargePromotion.fixtures';
import type { ClinicalFillDeps } from '@/features/rayen-import/contracts/clinicalFillContracts';
import type {
  RayenCensusSnapshot,
  RayenEncounter,
} from '@/features/rayen-import/contracts/rayenSnapshot';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { applyEgresoReport } from '@/features/rayen-import/domain/applyEgresoReport';
import { newbornOwnRut } from '@/features/rayen-import/domain/clinicalCribMaternalAssociation';
import { selectEligibleEgresoRows } from '@/features/rayen-import/domain/egresoReportEligibility';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import { dropRedundantUnverifiedReportConflicts } from '@/features/rayen-import/domain/redundantReportRowConflicts';
import { startCudyrSyncCapture } from '@/features/rayen-import/workflow/startCudyrSyncCapture';
import { rayenToPatientData } from '@/features/rayen-import/mapping/rayenToPatientData';
import * as cudyrFacts from '@/services/cudyr/cudyrReportFacts';
import { buildMovementsSummaryTables } from '@/services/pdf/handoffPdfMovementsSummarySection';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DischargeData } from '@/types/domain/movements';
import type { PatientData } from '@/types/domain/patient';
import { describe, expect, it, vi } from 'vitest';

describe('newbornFolioDischargeRow', () => {
  const mother = encounter();
  const child = newborn();
  const folioRow = () => ({
    ...dischargeRow(child),
    correctedDay: '2026-07-08',
    correctedTime: '12:00',
    encounterId: '',
    run: '7654322',
    patientName: '  RN de Ána   Pérez ',
    exactEpisodeVerification: 'unverified' as const,
  });
  const firstRun = (newbornRows = [folioRow()]) => {
    const record = recordWith(mother, child);
    const diff = reconcileCensus(
      record,
      { ...snapshotOf([]), isComplete: true },
      { reference: REFERENCE }
    );
    const enriched = applyEgresoReport(
      diff,
      [
        { ...dischargeRow(mother), correctedDay: record.date, correctedTime: '12:00' },
        ...newbornRows,
      ],
      record
    );
    const applied = applyCensusImportDiff(record, enriched, {
      idFactory: () => 'synthetic-movement',
      now: REFERENCE,
      syncRunId: 'synthetic-folio-sync',
    });
    return { enriched, applied };
  };
  const emptyDiff = () => ({
    admissions: [],
    updates: [],
    moves: [],
    discharges: [],
    pendingAdministrativeDischarges: [],
    conflicts: [],
    unchangedCount: 0,
    summary: {
      admissions: 0,
      updates: 0,
      moves: 0,
      discharges: 0,
      pendingAdministrativeDischarges: 0,
      conflicts: 0,
      unchanged: 0,
    },
  });
  const movement = (): DischargeData => ({
    id: 'synthetic-newborn-discharge',
    diagnosis: 'Control neonatal sintético',
    bedId: 'H5C1',
    bedName: 'H5C1 (Cuna RN)',
    bedType: 'Cuna',
    patientName: 'RN de Ana Perez',
    rut: '',
    clinicalEpisodeId: 'NEWBORN',
    isNested: true,
    movementDate: '2026-07-08',
    time: '12:00',
    status: 'Vivo',
  });
  const recorded = (discharges = [movement()]): DailyRecord => ({
    ...recordWith(mother, child),
    beds: {},
    discharges,
  });

  describe('newborn folio discharge report row', () => {
    it('explains the folio row when the mother discharge attaches the document-less crib', () => {
      const { enriched, applied } = firstRun();
      expect(enriched.conflicts).toEqual([]);
      expect(enriched.discharges).toHaveLength(1);
      expect(enriched.discharges[0]?.associatedClinicalCrib).toMatchObject({
        rut: '',
        clinicalEpisodeId: 'NEWBORN',
      });
      expect(applied.record.discharges).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            clinicalEpisodeId: 'NEWBORN',
            rut: '',
            isNested: true,
            time: '12:00',
          }),
          expect.objectContaining({ clinicalEpisodeId: 'MOTHER', isNested: false }),
        ])
      );
    });

    it('does not reopen review or change movements on the next run', () => {
      const record = recorded([
        movement(),
        {
          ...movement(),
          id: 'mother-discharge',
          rut: mother.run,
          clinicalEpisodeId: 'MOTHER',
          isNested: false,
        },
      ]);
      const before = structuredClone(record);
      const result = applyEgresoReport(emptyDiff(), [dischargeRow(mother), folioRow()], record);
      expect(result.conflicts).toEqual([]);
      expect(result.discharges).toEqual([]);
      expect(result.reportEgresos ?? []).toEqual([]);
      const reapplied = applyCensusImportDiff(record, result, {
        idFactory: () => 'unexpected-new-movement',
        now: REFERENCE,
        syncRunId: 'repeat-folio-sync',
      });
      expect(reapplied.record.discharges).toEqual(before.discharges);
      expect(record).toEqual(before);
    });

    it('recognises a dawn discharge, which the census stores under the next calendar day', () => {
      const dawnRow = { ...folioRow(), correctedTime: '03:00' };
      const record = recorded([{ ...movement(), movementDate: '2026-07-09', time: '03:00' }]);
      const result = applyEgresoReport(emptyDiff(), [dawnRow], record);
      expect(result.conflicts).toEqual([]);
      expect(result.discharges).toEqual([]);
    });

    it('recognises a Friday 08:30 discharge stored under its official Friday date', () => {
      // 08:30 is inside Friday's census both on Friday and on Saturday (09:00 weekend handoff).
      const fridayRow = {
        ...folioRow(),
        correctedDay: '2026-07-10',
        correctedTime: '08:30',
        correctedCalendarDay: '2026-07-10',
      };
      const stored = {
        ...movement(),
        movementDate: '2026-07-10',
        movementDateSource: 'official' as const,
        time: '08:30',
      };
      const record = { ...recorded([stored]), date: '2026-07-10' };
      const result = applyEgresoReport(emptyDiff(), [fridayRow], record);
      expect(result.conflicts).toEqual([]);
      expect(result.discharges).toEqual([]);
    });

    it.each([
      { patientName: 'RN de Otra Madre' },
      { run: 'AB123456', patientName: 'Adulto Pasaporte' },
      { bedLabel: 'H4C1' },
      { correctedTime: '12:01' },
      { correctedTime: '13:00' },
    ])('keeps review without matching crib evidence: %j', overrides => {
      const result = selectEligibleEgresoRows(
        emptyDiff(),
        [{ ...folioRow(), ...overrides }],
        recorded()
      );
      expect(result.diff.conflicts).toHaveLength(1);
    });

    it.each([
      { isNested: false },
      { deletedAt: '2026-07-08T20:00:00Z' },
      { rut: mother.run },
      { movementDate: '2026-07-07' },
      { time: '12:01' },
    ])('keeps review for a nonmatching recorded movement: %j', overrides => {
      const result = selectEligibleEgresoRows(
        emptyDiff(),
        [folioRow()],
        recorded([{ ...movement(), ...overrides }])
      );
      expect(result.diff.conflicts).toHaveLength(1);
    });

    it('keeps review without any recorded crib', () => {
      expect(
        selectEligibleEgresoRows(emptyDiff(), [folioRow()], recorded([])).diff.conflicts
      ).toHaveLength(1);
    });

    it('uses each recorded crib once when two folio rows compete', () => {
      const result = selectEligibleEgresoRows(
        emptyDiff(),
        [folioRow(), { ...folioRow(), run: '7654323' }],
        recorded()
      );
      expect(result.diff.conflicts).toHaveLength(1);
      expect(result.diff.conflicts[0]?.rut).toBe('7654323');
    });

    it('keeps both folio conflicts when one attached crib cannot explain two rows', () => {
      const twins = firstRun([folioRow(), { ...folioRow(), run: '7654323' }]);
      expect(twins.enriched.conflicts).toHaveLength(2);
      const { enriched } = firstRun();
      const conflicts = ['7654322', '7654323'].map(rut => ({
        bedId: 'H5C1',
        rut,
        patientName: child.firstGivenName + ' ' + child.firstFamilyName,
        code: 'unverified-report-row' as const,
        reason: 'Fila sin episodio',
      }));
      expect(
        dropRedundantUnverifiedReportConflicts(
          conflicts,
          enriched.discharges,
          recordWith(mother, child)
        )
      ).toEqual(conflicts);
    });

    it('keeps review in the first run when the folio row reports another minute than the crib discharge', () => {
      expect(firstRun([{ ...folioRow(), correctedTime: '13:00' }]).enriched.conflicts).toHaveLength(
        1
      );
    });

    it('explains the rows the report repeats for each diagnosis once the discharge is recorded', () => {
      const repeated = [folioRow(), { ...folioRow(), diagnostico: 'Otro diagnóstico sintético' }];
      expect(selectEligibleEgresoRows(emptyDiff(), repeated, recorded()).diff.conflicts).toEqual(
        []
      );
      // In the run that applies the discharge the repeated rows still ask once, as on main: the bed
      // count that labels a row as redundant counts rows, not events. The next run clears it.
      expect(firstRun(repeated).enriched.conflicts).toHaveLength(1);
    });

    it('keeps a different name or an adult passport in the first run', () => {
      for (const row of [
        { ...folioRow(), patientName: 'Otro RN' },
        { ...folioRow(), run: 'AB123456', patientName: 'Adulto Pasaporte' },
      ]) {
        expect(firstRun([row]).enriched.conflicts).toHaveLength(1);
      }
    });
  });
});

describe('newbornFolioRetainedRecords', () => {
  const now = new Date('2026-11-07T12:00:00-05:00');
  const mother = (): RayenEncounter => ({
    encounterId: 'MOTHER',
    run: '100001314',
    firstGivenName: 'Ana',
    firstFamilyName: 'Perez',
    birthDate: '1990-01-01',
    service: 'Área Médico Quirúrgica Indiferenciada',
    room: 'H5',
    bed: 'C1',
    admissionDatetime: '2026-11-05T10:00:00-05:00',
    diagnosis: 'Puerperio',
  });
  const newborn = (run = '7906953'): RayenEncounter => ({
    ...mother(),
    encounterId: 'NEWBORN',
    run,
    firstGivenName: 'RN de Ana',
    birthDate: '2026-11-07',
    room: 'Cunas',
    bed: 'CH5C1',
    clinicalCribParentBedId: 'H5C1',
    admissionDatetime: '2026-11-07T00:03:00-05:00',
    diagnosis: 'Recién nacido',
  });
  const independent = (): RayenEncounter => ({
    ...newborn(),
    room: 'Neo 1',
    bed: 'Neo1',
    clinicalCribParentBedId: undefined,
  });
  const seed = (source: RayenEncounter) => rayenToPatientData(source, now).patient;
  const record = (beds: Record<string, PatientData>, date = '2026-11-07'): DailyRecord => ({
    date,
    beds,
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '',
    activeExtraBeds: [],
  });
  const snapshot = (encounters: RayenEncounter[]): RayenCensusSnapshot => ({
    encounters,
    capturedAt: now.toISOString(),
    facilityId: 1342,
  });
  const sync = (current: DailyRecord, sources: RayenEncounter[], reference = now) => {
    const diff = reconcileCensus(current, snapshot(sources), { reference });
    const result = applyCensusImportDiff(current, diff, {
      now: reference,
      syncRunId: 'newborn-folio',
      idFactory: () => 'id',
    });
    return { diff, ...result };
  };
  const recover = async (current: DailyRecord, captureEpisodes = ['NEWBORN']) => {
    const spy = vi.fn(async (..._args: unknown[]) => []);
    const { archive } = startCudyrSyncCapture({
      record: current,
      censusDate: current.date,
      captureEpisodes,
      needsRead: true,
      deps: {
        fetchCudyrCategories: async () => ({
          items: [],
          source: 'gestion_camas',
          historyAvailable: true,
          observedEpisodeIds: [],
        }),
        archiveCudyrCapture: async () => 'persisted',
        recoverCudyrPlacements: spy,
        now: () => now,
        createId: () => 'capture',
      } as unknown as ClinicalFillDeps,
      trackRequest: operation => operation(),
      recordTimeout: vi.fn(),
    });
    await archive;
    return spy;
  };

  describe('a newborn folio leaves every record the sync keeps', () => {
    it('reads the census once per capture and keeps mother and crib identities separate', async () => {
      const current = record({ H5C1: { ...seed(mother()), clinicalCrib: seed(newborn('')) } });
      const collect = vi.spyOn(cudyrFacts, 'collectCudyrDailyFacts');
      try {
        const calls = await recover(current, ['MOTHER', 'NEWBORN']);
        expect(collect).toHaveBeenCalledOnce();
        expect(calls).toHaveBeenCalledWith(
          'MOTHER',
          '100001314',
          now.toISOString(),
          'patient',
          undefined
        );
        expect(calls).toHaveBeenCalledWith(
          'NEWBORN',
          '100001314',
          now.toISOString(),
          'maternal',
          '100001314'
        );
        await recover(current);
        expect(collect).toHaveBeenCalledTimes(2);
      } finally {
        collect.mockRestore();
      }
    });
    it('nested folio cleanup actually sends maternal RUN to CUDYR', async () => {
      const current = record({ H5C1: { ...seed(mother()), clinicalCrib: seed(newborn()) } });
      const saved = sync(current, [mother(), newborn()]);
      expect(saved.diff.conflicts).toEqual([]);
      expect(saved.record.beds.H5C1.clinicalCrib?.rut).toBe('');
      expect((await recover(saved.record)).mock.calls[0]).toEqual([
        'NEWBORN',
        '100001314',
        now.toISOString(),
        'maternal',
        '100001314',
      ]);
    });
    it('independent same-bed active folio cleanup sends maternal RUN', async () => {
      const child = independent();
      const current = record({ NEO1: { ...seed(child), neonatalMaternalRut: seed(mother()).rut } });
      const saved = sync(current, [child]);
      expect(saved.record.beds.NEO1.rut).toBe('');
      expect((await recover(saved.record)).mock.calls[0]?.[1]).toBe('100001314');
    });
    it('independent moved newborn must drop stored folio', async () => {
      const child = independent();
      const moved = { ...child, room: 'Neo 2', bed: 'Neo2' };
      const current = record({ NEO1: { ...seed(child), neonatalMaternalRut: seed(mother()).rut } });
      const saved = sync(current, [moved]);
      expect(saved.diff.conflicts).toEqual([]);
      expect(saved.applied.moves).toBe(1);
      expect((await recover(saved.record)).mock.calls[0]?.[1]).toBe('100001314');
      expect(saved.record.beds.NEO2.rut).toBe('');
    });
    it('independent clinically closed newborn must drop stored folio', async () => {
      const child = independent();
      const closed = { ...child, hasMedicalDischarge: true };
      const current = record({ NEO1: { ...seed(child), neonatalMaternalRut: seed(mother()).rut } });
      const saved = sync(current, [closed]);
      expect(saved.diff.conflicts).toEqual([]);
      expect(saved.diff.pendingAdministrativeDischarges).toHaveLength(1);
      expect((await recover(saved.record)).mock.calls[0]?.[1]).toBe('100001314');
      expect(saved.record.beds.NEO1.rut).toBe('');
    });
    it('does not reinstate the same source number two days after birth', () => {
      const child = newborn('7906953');
      const first = sync(record({ H5C1: seed(mother()) }), [mother(), child]);
      expect(first.record.beds.H5C1.clinicalCrib?.rut).toBe('');
      const later = sync(
        { ...first.record, date: '2026-11-09' },
        [mother(), child],
        new Date('2026-11-09T12:00:00-05:00')
      );
      expect(later.record.beds.H5C1.clinicalCrib?.rut).toBe('');
    });
    it('past-day reimport does not reinstate a number observed at birth', () => {
      const child = newborn('7906953');
      const current = record({
        H5C1: {
          ...seed(mother()),
          clinicalCrib: { ...seed(child), rut: '', identityStatus: 'provisional' },
        },
      });
      const saved = sync(current, [mother(), child], new Date('2026-11-10T12:00:00-05:00'));
      expect(saved.record.beds.H5C1.clinicalCrib?.rut).toBe('');
    });
    it('independently discharged nested newborn does not archive stored folio', async () => {
      const child = newborn();
      const current = record({
        H5C1: {
          ...seed(mother()),
          clinicalCrib: { ...seed(child), neonatalMaternalRut: seed(mother()).rut },
        },
      });
      const diff = reconcileCensus(current, snapshot([mother(), child]), { reference: now });
      const enriched = applyEgresoReport(
        diff,
        [
          {
            encounterId: 'NEWBORN',
            run: child.run,
            patientName: 'RN de Ana Perez',
            bedLabel: 'CH5C1',
            servicio: child.service ?? '',
            edad: '0',
            destino: 'Domicilio',
            motivo: 'Alta hospitalaria',
            fechaEgreso: '07-11-2026 12:00',
            correctedDay: '2026-11-07',
            correctedTime: '12:00',
          },
        ],
        current
      );
      const saved = applyCensusImportDiff(current, enriched, {
        now,
        syncRunId: 'newborn-folio',
        idFactory: () => 'id',
      });
      expect(saved.record.discharges).toHaveLength(1);
      expect(saved.record.discharges[0].clinicalEpisodeId).toBe('NEWBORN');
      expect((await recover(saved.record)).mock.calls[0]?.[1]).toBe('100001314');
      expect(saved.record.discharges[0].rut).toBe('');
      expect(buildMovementsSummaryTables(saved.record)[0].rows[0][1]).not.toContain('790.695-3');
    });
    it('preserves an older infant passport on hospital readmission', () => {
      const child = {
        ...independent(),
        run: 'AB1234567',
        firstGivenName: 'Bebe',
        birthDate: '2026-10-22',
      };
      const current = record({ NEO1: seed(child) });
      expect(current.beds.NEO1.documentType).toBe('Pasaporte');
      const saved = sync(current, [child]);
      expect(saved.record.beds.NEO1.rut).toBe('AB1234567');
      expect(saved.record.beds.NEO1.documentType).toBe('Pasaporte');
    });
  });

  describe('newborn identity guards around the folio rule', () => {
    it('accepts a valid-DV number consistently at birth and two days later (accepted limitation)', () => {
      const child = newborn('222222222');
      const first = sync(record({ H5C1: seed(mother()) }), [mother(), child]);
      const later = sync(
        { ...first.record, date: '2026-11-09' },
        [mother(), child],
        new Date('2026-11-09T12:00:00-05:00')
      );
      expect(first.record.beds.H5C1.clinicalCrib?.rut).toBe('22.222.222-2');
      expect(later.record.beds.H5C1.clinicalCrib?.rut).toBe('22.222.222-2');
    });
    it('keeps a manually confirmed numeric passport for the same newborn episode and queries it as its own document', async () => {
      const child = independent();
      const current = record({
        NEO1: {
          ...seed(child),
          rut: '7906953',
          documentType: 'Pasaporte',
          documentManualOverride: true,
          neonatalMaternalRut: seed(mother()).rut,
        },
      });
      const saved = sync(current, [child]);
      expect(saved.record.beds.NEO1.rut).toBe('7906953');
      expect(saved.record.beds.NEO1.documentType).toBe('Pasaporte');
      expect((await recover(saved.record)).mock.calls[0]?.[1]).toBe('7906953');
    });
    it('keeps mother and child separate when the child uses the maternal RUN', async () => {
      const child = newborn(mother().run);
      const saved = sync(record({ H5C1: seed(mother()) }), [mother(), child]);
      expect(saved.record.beds.H5C1.rut).toBe('10.000.131-4');
      expect(saved.record.beds.H5C1.clinicalEpisodeId).toBe('MOTHER');
      expect(saved.record.beds.H5C1.clinicalCrib?.rut).toBe('');
      expect(saved.record.beds.H5C1.clinicalCrib?.clinicalEpisodeId).toBe('NEWBORN');
      expect((await recover(saved.record)).mock.calls[0]).toEqual([
        'NEWBORN',
        '100001314',
        now.toISOString(),
        'maternal',
        '100001314',
      ]);
    });
    it('does not reinterpret an adult invalid-DV document as a newborn folio', () => {
      expect(
        newbornOwnRut({ rut: '790.695-3', age: '36', patientName: 'Ana Perez', bedMode: 'Cama' })
      ).toBe('790.695-3');
    });
  });
});
