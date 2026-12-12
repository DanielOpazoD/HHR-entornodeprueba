import { readHhrBridgeSource } from './support/hhrOriginPolicyFixture';
import { EMPTY_PATIENT } from '@/constants/patient';
import type { RayenEncounter } from '@/features/rayen-import/contracts/rayenSnapshot';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { resolveNeonatalPlacements } from '@/features/rayen-import/domain/neonatalPlacementReview';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import { rayenToPatientData } from '@/features/rayen-import/mapping/rayenToPatientData';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

describe('standaloneCribMaternalReview', () => {
  const now = new Date('2026-07-08T20:00:00-06:00');
  const mother: RayenEncounter = {
    encounterId: 'synthetic-mother',
    run: '100001314',
    firstGivenName: 'Ana',
    firstFamilyName: 'Perez',
    birthDate: '1980-01-01',
    service: 'AMQI',
    room: 'H5',
    bed: 'C1',
    admissionDatetime: '2026-07-08T10:00:00-06:00',
    diagnosis: 'Diagnóstico materno',
  };
  const child: RayenEncounter = {
    ...mother,
    encounterId: 'synthetic-newborn',
    firstGivenName: 'RN de Ana',
    birthDate: '2026-07-08',
    room: 'Cunas',
    bed: 'CR3',
    clinicalCribParentBedId: 'R3',
    diagnosis: 'Diagnóstico neonatal',
  };
  const current = (): DailyRecord => ({
    date: '2026-07-08',
    lastUpdated: '',
    discharges: [],
    transfers: [],
    cma: [],
    activeExtraBeds: [],
    beds: {
      H5C1: rayenToPatientData(mother, now).patient,
      R3: { ...EMPTY_PATIENT, ...rayenToPatientData(child, now).patient, bedMode: 'Cuna' },
    },
  });
  const plan = (record: DailyRecord, sources = [mother, child]) =>
    reconcileCensus(
      record,
      {
        capturedAt: now.toISOString(),
        facilityId: 1342,
        isComplete: true,
        encounters: sources,
      },
      { reference: now }
    );

  describe('standalone crib with a verified hospitalized mother', () => {
    it('defaults to accompanying the identified mother while keeping the operator accountable at confirmation', () => {
      const record = current();
      const diff = plan(record);
      expect(diff.neonatalPlacementReviews?.[0].automaticMother).toEqual({
        bedId: 'H5C1',
        episodeId: mother.encounterId,
      });
      const resolved = resolveNeonatalPlacements(
        record,
        diff,
        [],
        now.toISOString(),
        'Operador sintético'
      );
      const result = applyCensusImportDiff(record, resolved, {
        now,
        idFactory: () => 'unused',
        syncRunId: 'auto',
      });
      expect(result.skipped).toEqual([]);
      expect(result.record.beds.R3.patientName).toBe('');
      expect(result.record.beds.H5C1.clinicalCrib).toMatchObject({
        clinicalEpisodeId: child.encounterId,
        bedMode: 'Cuna',
        neonatalPlacementDecision: {
          parentEpisodeId: mother.encounterId,
          reviewedBy: 'Operador sintético',
        },
      });
    });

    it('retains the exact maternal evidence for the automatic placement plan', () => {
      const diff = plan(current());
      expect(diff.neonatalPlacementReviews).toEqual([
        expect.objectContaining({
          episodeId: child.encounterId,
          existingBedId: 'R3',
          mothers: expect.arrayContaining([
            expect.objectContaining({ bedId: 'H5C1', episodeId: mother.encounterId }),
          ]),
        }),
      ]);
    });

    it('discards a stale manual choice once identity and crib classification prove maternal continuity', () => {
      const record = current();
      const resolved = resolveNeonatalPlacements(
        record,
        plan(record),
        [
          {
            episodeId: child.encounterId,
            kind: 'independent',
            bedId: 'R3',
            effectiveAt: '2026-07-08T12:00:00-06:00',
          },
        ],
        now.toISOString(),
        'Operador sintético'
      );
      const result = applyCensusImportDiff(record, resolved, {
        now,
        idFactory: () => 'unused',
        syncRunId: 'auto',
      });
      expect(result.record.beds.R3.patientName).toBe('');
      expect(result.record.beds.H5C1.clinicalCrib?.clinicalEpisodeId).toBe(child.encounterId);
    });

    it('attaches only the reviewed episode, clears its previous representation and preserves neonatal data', () => {
      const record = current();
      record.beds.R3.handoffNoteDayShift = 'Nota neonatal que debe conservarse';
      const diff = plan(record);
      expect(diff.neonatalPlacementReviews).toHaveLength(1);
      const resolved = resolveNeonatalPlacements(
        record,
        diff,
        [
          {
            episodeId: child.encounterId,
            kind: 'mother',
            bedId: 'H5C1',
            parentEpisodeId: mother.encounterId,
          },
        ],
        now.toISOString(),
        'Operador sintético'
      );
      const result = applyCensusImportDiff(record, resolved, {
        now,
        idFactory: () => 'unused',
        syncRunId: 'synthetic',
      });
      expect(result.skipped).toEqual([]);
      expect(result.record.beds.R3.patientName).toBe('');
      expect(result.record.beds.H5C1.clinicalCrib).toMatchObject({
        clinicalEpisodeId: child.encounterId,
        bedMode: 'Cuna',
        rut: '',
        handoffNoteDayShift: 'Nota neonatal que debe conservarse',
      });
      expect(result.record.beds.H5C1.pathology).toBe('Diagnóstico materno');
      expect(result.record.beds.H5C1.clinicalCrib?.pathology).toBe('Diagnóstico neonatal');
      expect(plan(result.record).neonatalPlacementReviews).toEqual([]);
      const caughtUp = { ...child, room: 'Cunas', bed: 'CH5C1', clinicalCribParentBedId: 'H5C1' };
      expect(plan(result.record, [mother, caughtUp]).neonatalPlacementReviews).toEqual([]);
      expect(
        plan(result.record, [
          mother,
          {
            ...caughtUp,
            bed: 'CR2',
            clinicalCribParentBedId: 'R2',
          },
        ]).neonatalPlacementReviews
      ).toHaveLength(1);
    });

    it('preserves an independently hospitalized newborn instead of moving it into its mother crib', () => {
      const record = current();
      record.beds.R3.bedMode = 'Cama';
      const diff = plan(record, [
        mother,
        {
          ...child,
          service: 'AMQI',
          room: 'R3',
          bed: 'R3',
          clinicalCribParentBedId: undefined,
        },
      ]);
      expect(diff.neonatalPlacementReviews ?? []).toEqual([]);
      const result = applyCensusImportDiff(record, diff, {
        now,
        idFactory: () => 'unused',
        syncRunId: 'synthetic',
      });
      expect(result.record.beds.R3).toMatchObject({
        clinicalEpisodeId: child.encounterId,
        bedMode: 'Cama',
      });
      expect(result.record.beds.H5C1.clinicalCrib).toBeUndefined();
    });

    it('keeps a standalone crib when no hospitalized mother can be identified', () => {
      const record = current();
      delete record.beds.H5C1;
      expect(plan(record, [child]).neonatalPlacementReviews).toEqual([]);
    });
  });
});

describe('statisticalDischargeContentBridgeExtension', () => {
  const source = readHhrBridgeSource('contenido/content-hhr-statistical-discharge.js');
  const evidenceSource = readHhrBridgeSource('contenido/content-hhr-statistical-evidence.js');

  describe('HHR statistical-discharge content bridge', () => {
    it('only installs on trusted HHR origins', () => {
      const addEventListener = vi.fn();
      const context = vm.createContext({
        window: { location: { origin: 'http://localhost:4000' }, addEventListener },
        HhrRayenMessageContract: { types: { STATISTICAL_DISCHARGE_REPORT_REQUEST: 'REQUEST' } },
      });

      vm.runInContext(evidenceSource, context, {
        filename: 'contenido/content-hhr-statistical-evidence.js',
      });
      expect(addEventListener).not.toHaveBeenCalled();
    });

    it('forwards the exact episode and returns the operational result', async () => {
      let onMessage:
        | ((event: { source: unknown; origin?: string; data: Record<string, unknown> }) => void)
        | undefined;
      const postMessage = vi.fn();
      const sendMessage = vi.fn(async () => ({ ok: true }));
      const windowObject = {
        location: { origin: 'http://localhost:3000' },
        removeEventListener: () => undefined,
        addEventListener: vi.fn((type: string, listener: typeof onMessage) => {
          if (type === 'message') onMessage = listener;
        }),
        postMessage,
      };
      const context = vm.createContext({
        window: windowObject,
        chrome: { runtime: { id: 'current-extension', sendMessage } },
        console: { warn: vi.fn() },
        HhrRayenMessageContract: {
          types: {
            STATISTICAL_DISCHARGE_REPORT_REQUEST: 'RAYEN_STATISTICAL_DISCHARGE_REPORT_REQUEST',
          },
        },
      });
      vm.runInContext(source, context, {
        filename: 'contenido/content-hhr-statistical-discharge.js',
      });

      onMessage?.({
        source: windowObject,
        origin: windowObject.location.origin,
        data: {
          type: 'HHR_RAYEN_STATISTICAL_DISCHARGE_DOWNLOAD_REQUEST',
          reqId: 'egreso-1',
          encId: '141704',
        },
      });

      await vi.waitFor(() =>
        expect(sendMessage).toHaveBeenCalledWith({
          type: 'RAYEN_STATISTICAL_DISCHARGE_REPORT_REQUEST',
          encId: '141704',
        })
      );
      expect(postMessage).toHaveBeenCalledWith(
        {
          type: 'HHR_RAYEN_STATISTICAL_DISCHARGE_DOWNLOAD_RESULT',
          reqId: 'egreso-1',
          ok: true,
          error: undefined,
        },
        'http://localhost:3000'
      );
    });

    it('returns private PDF evidence to the requesting localhost tab without triggering a download', async () => {
      let onMessage:
        | ((event: { source: unknown; origin?: string; data: Record<string, unknown> }) => void)
        | undefined;
      const postMessage = vi.fn();
      const sendMessage = vi.fn(async () => ({ ok: true, base64: 'JVBERg==' }));
      const windowObject = {
        location: { origin: 'http://localhost:3001' },
        removeEventListener: () => undefined,
        addEventListener: vi.fn((type: string, listener: typeof onMessage) => {
          if (type === 'message') onMessage = listener;
        }),
        postMessage,
      };
      const context = vm.createContext({
        window: windowObject,
        chrome: { runtime: { id: 'current-extension', sendMessage } },
        HhrRayenMessageContract: {
          types: {
            STATISTICAL_DISCHARGE_EVIDENCE_REQUEST: 'RAYEN_STATISTICAL_DISCHARGE_EVIDENCE_REQUEST',
          },
        },
      });
      vm.runInContext(evidenceSource, context, {
        filename: 'contenido/content-hhr-statistical-evidence.js',
      });

      onMessage?.({
        source: windowObject,
        origin: windowObject.location.origin,
        data: {
          type: 'HHR_RAYEN_STATISTICAL_DISCHARGE_EVIDENCE_REQUEST',
          reqId: 'evidence-1',
          encId: '142083',
        },
      });

      await vi.waitFor(() =>
        expect(postMessage).toHaveBeenCalledWith(
          {
            type: 'HHR_RAYEN_STATISTICAL_DISCHARGE_EVIDENCE_RESULT',
            reqId: 'evidence-1',
            ok: true,
            base64: 'JVBERg==',
            error: undefined,
          },
          'http://localhost:3001'
        )
      );
    });

    it('preserves a controlled evidence error from the extension runtime', async () => {
      let onMessage:
        | ((event: { source: unknown; origin?: string; data: Record<string, unknown> }) => void)
        | undefined;
      const postMessage = vi.fn();
      const sendMessage = vi.fn(async () => ({ error: 'La sesión cambió.' }));
      const windowObject = {
        location: { origin: 'http://localhost:3000' },
        removeEventListener: () => undefined,
        addEventListener: vi.fn((type: string, listener: typeof onMessage) => {
          if (type === 'message') onMessage = listener;
        }),
        postMessage,
      };
      const context = vm.createContext({
        window: windowObject,
        chrome: { runtime: { id: 'current-extension', sendMessage } },
        HhrRayenMessageContract: {
          types: {
            STATISTICAL_DISCHARGE_EVIDENCE_REQUEST: 'RAYEN_STATISTICAL_DISCHARGE_EVIDENCE_REQUEST',
          },
        },
      });
      vm.runInContext(evidenceSource, context, {
        filename: 'contenido/content-hhr-statistical-evidence.js',
      });

      onMessage?.({
        source: windowObject,
        origin: windowObject.location.origin,
        data: {
          type: 'HHR_RAYEN_STATISTICAL_DISCHARGE_EVIDENCE_REQUEST',
          reqId: 'evidence-error',
          encId: '142083',
        },
      });

      await vi.waitFor(() =>
        expect(postMessage).toHaveBeenCalledWith(
          {
            type: 'HHR_RAYEN_STATISTICAL_DISCHARGE_EVIDENCE_RESULT',
            reqId: 'evidence-error',
            ok: false,
            base64: undefined,
            error: 'La sesión cambió.',
          },
          'http://localhost:3000'
        )
      );
    });

    it('reports downstream invalidation when its own relay is still current', async () => {
      let onMessage:
        | ((event: { source: unknown; origin?: string; data: Record<string, unknown> }) => void)
        | undefined;
      const postMessage = vi.fn();
      const sendMessage = vi.fn(() => {
        throw new Error('Extension context invalidated.');
      });
      const windowObject = {
        location: { origin: 'http://localhost:3000' },
        removeEventListener: () => undefined,
        addEventListener: vi.fn((type: string, listener: typeof onMessage) => {
          if (type === 'message') onMessage = listener;
        }),
        postMessage,
      };
      const context = vm.createContext({
        window: windowObject,
        chrome: { runtime: { id: 'current-extension', sendMessage } },
        console: { warn: vi.fn() },
        HhrRayenMessageContract: {
          types: {
            STATISTICAL_DISCHARGE_REPORT_REQUEST: 'RAYEN_STATISTICAL_DISCHARGE_REPORT_REQUEST',
          },
        },
      });
      vm.runInContext(source, context, {
        filename: 'contenido/content-hhr-statistical-discharge.js',
      });

      onMessage?.({
        source: windowObject,
        origin: windowObject.location.origin,
        data: {
          type: 'HHR_RAYEN_STATISTICAL_DISCHARGE_DOWNLOAD_REQUEST',
          reqId: 'egreso-invalidated',
          encId: '141704',
        },
      });

      await vi.waitFor(() =>
        expect(postMessage).toHaveBeenCalledWith(
          expect.objectContaining({
            reqId: 'egreso-invalidated',
            ok: false,
            error: 'Extension context invalidated.',
          }),
          'http://localhost:3000'
        )
      );
    });
  });
});
