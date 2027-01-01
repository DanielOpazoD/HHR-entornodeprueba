import { buildInitializedDayRecord } from '@/services/repositories/dailyRecordInitializationSupport';
import { PatientDataSchema } from '@/schemas/zod/patient';
import { resolveNeonatalPlacements } from '@/features/rayen-import/domain/neonatalPlacementReview';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import { requiresReview } from '@/features/rayen-import/domain/censusReconciliationPredicates';
import { applyNeonatalReview, REVIEWED_AT } from './neonatalPlacementReview.fixtures';
import {
  encounter,
  newborn,
  recordWith,
  seed,
  snapshotOf,
  REFERENCE,
} from './clinicalCribDischargePromotion.fixtures';
import type { ClinicalFillDeps } from '@/features/rayen-import/contracts/clinicalFillContracts';
import { describe, expect, it, vi } from 'vitest';
import { cudyrPlacementsFromPatientFlow } from '@/features/rayen-import/mapping/cudyrPatientFlowPlacements';
import { persistCudyrSyncCapture } from '@/features/rayen-import/domain/persistCudyrSyncCapture';
import { startCudyrSyncCapture } from '@/features/rayen-import/workflow/startCudyrSyncCapture';
import { presentRayenCoverageIssue } from '@/features/rayen-import/components/rayenSyncPresentation';
import { asStoredDailyRecordShape } from '@/tests/factories/DataFactory';

const observedAt = '2026-10-10T04:16:00.000Z';
const flow = `Paciente: RN Ejemplo RUN Materno/progenitor(a): 11.111.111-1
09/10/2026 16:23:14 Área médica indiferenciada Área Médica Pediátrica Cunas RN Cuna R3 Intermedia Cuna R3`;

describe('CUDYR bed recovery for a newborn identified by parental RUN', () => {
  it('remembers the exact confirmed pair across syncs when the parental header repeats the source typo', async () => {
    const mother = encounter({ encounterId: '2001', run: '222222222' });
    const child = {
      ...newborn(),
      encounterId: '1001',
      firstGivenName: 'RN de Otra',
      run: '111111111',
    };
    const current = { ...recordWith(mother, child), beds: { H5C1: seed(mother) } };
    const reconcile = (record: ReturnType<typeof recordWith>) =>
      reconcileCensus(record, snapshotOf([mother, child]), { reference: REFERENCE });
    const first = reconcile(current);
    expect(first.neonatalPlacementReviews).toHaveLength(1);
    const reviewed = resolveNeonatalPlacements(
      current,
      first,
      [{ episodeId: '1001', kind: 'mother', bedId: 'H5C1', parentEpisodeId: '2001' }],
      REVIEWED_AT,
      'Nurse'
    );
    const saved = applyNeonatalReview(current, reviewed);
    saved.beds.H5C1 = PatientDataSchema.parse(saved.beds.H5C1);
    expect(requiresReview(reconcile(saved))).toBe(false);
    const record = buildInitializedDayRecord('2026-07-09', saved);
    expect(reconcile(record).neonatalPlacementReviews).toEqual([]);
    const archive = (text: string) =>
      startCudyrSyncCapture({
        record,
        censusDate: record.date,
        captureEpisodes: ['1001'],
        needsRead: true,
        deps: {
          fetchCudyrCategories: async () => ({
            items: [],
            source: 'gestion_camas',
            historyAvailable: true,
            observedEpisodeIds: ['1001'],
          }),
          archiveCudyrCapture: vi.fn().mockResolvedValue('persisted'),
          recoverCudyrPlacements: async (
            ...args: Parameters<NonNullable<ClinicalFillDeps['recoverCudyrPlacements']>>
          ) => cudyrPlacementsFromPatientFlow(text, ...args),
          now: () => new Date(observedAt),
          createId: () => 'capture',
        } as unknown as ClinicalFillDeps,
        trackRequest: operation => operation(),
        recordTimeout: vi.fn(),
      }).archive;
    expect(await archive(flow)).toEqual([]);
    expect(await archive(flow.replace('11.111.111-1', '22.222.222-2'))).toEqual([]);
    expect(await archive(flow.replace('11.111.111-1', '33.333.333-3'))).toMatchObject([
      { cause: 'maternal_run_mismatch' },
    ]);
    expect(
      await archive(flow.replace('RUN Materno/progenitor(a): 11.111.111-1', 'RUN: 33.333.333-3'))
    ).toMatchObject([{ source: 'bed_history' }]);
    record.beds.H5C1.clinicalEpisodeId = '2002';
    expect(await archive(flow)).toMatchObject([{ cause: 'maternal_run_mismatch' }]);
  });

  it.each(
    ['11.111.111-1', '', '22.222.222-2'].flatMap(run =>
      [false, true, 'source' as const].map(independent => [run, independent] as const)
    )
  )(
    'accepts a maternal header for RN RUN %s and independent bed %s',
    async (childRun, independent) => {
      const recover = vi.fn(async (episode, rut, at, identityKind, maternalRut) =>
        cudyrPlacementsFromPatientFlow(flow, episode, rut, at, identityKind, maternalRut)
      );
      const write = vi.fn().mockResolvedValue('persisted');
      const { archive } = startCudyrSyncCapture({
        record: asStoredDailyRecordShape({
          date: '2026-10-09',
          beds: {
            R3: independent
              ? {
                  clinicalEpisodeId: '1001',
                  rut: childRun,
                  bedMode: 'Cama',
                  ...(independent === 'source'
                    ? { neonatalMaternalRut: '11.111.111-1' }
                    : {
                        neonatalPlacementDecision: {
                          clinicalEpisodeId: '1001',
                          kind: 'independent',
                          bedId: 'R3',
                          effectiveAt: '2026-10-09T14:00:00-05:00',
                          reviewedAt: observedAt,
                          reviewedBy: 'Nurse',
                          maternalRut: '11.111.111-1',
                        },
                      }),
                }
              : { rut: '11.111.111-1', clinicalCrib: { clinicalEpisodeId: '1001', rut: childRun } },
          },
        }),
        censusDate: '2026-10-09',
        captureEpisodes: ['1001'],
        needsRead: true,
        deps: {
          fetchCudyrCategories: async () => ({
            items: [],
            source: 'gestion_camas',
            historyAvailable: true,
            observedEpisodeIds: [],
          }),
          archiveCudyrCapture: write,
          recoverCudyrPlacements: recover,
          now: () => new Date(observedAt),
          createId: () => 'capture',
        } as unknown as ClinicalFillDeps,
        trackRequest: operation => operation(),
        recordTimeout: vi.fn(),
      });
      expect(await archive).toEqual([]);
      expect(recover).toHaveBeenCalledWith(
        '1001',
        (childRun || '11.111.111-1').replace(/[^0-9]/g, ''),
        observedAt,
        'maternal',
        '111111111'
      );
      expect(write.mock.calls[0][0].capture.sourcePlacements).toMatchObject([
        { clinicalEpisodeId: '1001', modality: 'cuna', sourceStartAt: '2026-10-09T16:23:14-05:00' },
      ]);
    }
  );
  it.each([
    [
      'nested crib',
      {
        rut: '11.111.111-1',
        clinicalCrib: { clinicalEpisodeId: '1001', rut: '790.695-3', bedMode: 'Cuna' },
      },
    ],
    [
      'independent bed',
      {
        clinicalEpisodeId: '1001',
        rut: '790.695-3',
        age: '0d',
        bedMode: 'Cama',
        neonatalMaternalRut: '11.111.111-1',
      },
    ],
  ])(
    'searches by the mother when a %s newborn stored a delivery folio as its RUT',
    async (_placement, bed) => {
      const recover = vi.fn(async (episode, rut, at, identityKind, maternalRut) =>
        cudyrPlacementsFromPatientFlow(flow, episode, rut, at, identityKind, maternalRut)
      );
      const { archive } = startCudyrSyncCapture({
        record: asStoredDailyRecordShape({ date: '2026-10-09', beds: { R3: bed } }),
        censusDate: '2026-10-09',
        captureEpisodes: ['1001'],
        needsRead: true,
        deps: {
          fetchCudyrCategories: async () => ({
            items: [],
            source: 'gestion_camas',
            historyAvailable: true,
            observedEpisodeIds: [],
          }),
          archiveCudyrCapture: vi.fn().mockResolvedValue('persisted'),
          recoverCudyrPlacements: recover,
          now: () => new Date(observedAt),
          createId: () => 'capture',
        } as unknown as ClinicalFillDeps,
        trackRequest: operation => operation(),
        recordTimeout: vi.fn(),
      });

      expect(await archive).toEqual([]);
      expect(recover).toHaveBeenCalledWith(
        '1001',
        '111111111',
        observedAt,
        'maternal',
        '111111111'
      );
    }
  );
  it.each([
    ['replacement', false, '11.111.111-1'],
    ['replacement', true, '11.111.111-1'],
    ['original', true, '33.333.333-3'],
  ] as const)(
    'uses a corrected maternal RUN only for the same pair of episodes (%s, reviewed=%s)',
    async (parentEpisode, reviewed, expected) => {
      const recover = vi.fn(async (episode, rut, at, identityKind, maternalRut) =>
        cudyrPlacementsFromPatientFlow(
          flow.replace('11.111.111-1', expected),
          episode,
          rut,
          at,
          identityKind,
          maternalRut
        )
      );
      const write = vi.fn().mockResolvedValue('persisted');
      const { archive } = startCudyrSyncCapture({
        record: asStoredDailyRecordShape({
          date: '2026-10-09',
          beds: {
            R3: {
              clinicalEpisodeId: parentEpisode,
              rut: '33.333.333-3',
              clinicalCrib: {
                clinicalEpisodeId: '1001',
                rut: '',
                neonatalMaternalRut: '11.111.111-1',
                neonatalPlacementDecision: reviewed
                  ? {
                      clinicalEpisodeId: '1001',
                      kind: 'mother',
                      bedId: 'R3',
                      parentEpisodeId: 'original',
                      maternalRut: '11.111.111-1',
                      effectiveAt: observedAt,
                      reviewedAt: observedAt,
                      reviewedBy: 'Nurse',
                    }
                  : undefined,
              },
            },
          },
        }),
        censusDate: '2026-10-09',
        captureEpisodes: ['1001'],
        needsRead: true,
        deps: {
          fetchCudyrCategories: async () => ({
            items: [],
            source: 'gestion_camas',
            historyAvailable: true,
            observedEpisodeIds: [],
          }),
          archiveCudyrCapture: write,
          recoverCudyrPlacements: recover,
          now: () => new Date(observedAt),
          createId: () => 'capture',
        } as unknown as ClinicalFillDeps,
        trackRequest: operation => operation(),
        recordTimeout: vi.fn(),
      });
      expect(await archive).toEqual([]);
      expect(recover).toHaveBeenCalledWith(
        '1001',
        expected.replace(/[.-]/g, ''),
        observedAt,
        'maternal',
        expected.replace(/[.-]/g, '')
      );
      expect(write.mock.calls[0][0].capture.sourcePlacements).toHaveLength(1);
    }
  );

  it('reads the bed history of a newborn Eloísa identifies only by its delivery-receipt folio', () => {
    // Layout of the real report: the folio value wraps under its label.
    const receiptFlow = `Paciente: RN de Número Folio Comprobante de Parto:
Ejemplo Sintético 7906953
Sexo: Mujer Edad: 0 año(s)
09/10/2026 16:23:14 Área médica indiferenciada Área Médica Pediátrica Cuidados Básicos Cuna R3 Cunas RN Cuna R3 Básica`;

    expect(
      cudyrPlacementsFromPatientFlow(
        receiptFlow,
        '1001',
        '111111111',
        observedAt,
        'maternal',
        '111111111'
      )
    ).toMatchObject([{ clinicalEpisodeId: '1001', modality: 'cuna' }]);
    // Only a known newborn: a patient read by its own document still needs its RUN printed.
    expect(() =>
      cudyrPlacementsFromPatientFlow(receiptFlow, '1001', '111111111', observedAt)
    ).toThrow();
    // A printed RUN beside the folio is still compared.
    expect(() =>
      cudyrPlacementsFromPatientFlow(
        receiptFlow.replace('Edad:', 'RUN: 22.222.222-2 Edad:'),
        '1001',
        '111111111',
        observedAt,
        'maternal',
        '111111111'
      )
    ).toThrow();
  });
  it('rejects a maternal header without a separately proven maternal RUN', () => {
    expect(() =>
      cudyrPlacementsFromPatientFlow(flow, '1001', '111111111', observedAt, 'maternal')
    ).toThrow();
    expect(() =>
      cudyrPlacementsFromPatientFlow(flow, '1001', '111111111', observedAt, 'maternal', '')
    ).toThrow();
  });
  it('does not accept a maternal RUN as the personal RUN of an adult', () => {
    expect(() => cudyrPlacementsFromPatientFlow(flow, '1001', '111111111', observedAt)).toThrow();
  });
  it('rejects mismatched or contradictory newborn identity', () => {
    for (const text of [
      flow.replace('11.111.111-1', '22.222.222-2'),
      flow + '\nRUN: 22.222.222-2',
    ]) {
      expect(() =>
        cudyrPlacementsFromPatientFlow(text, '1001', '111111111', observedAt, 'maternal')
      ).toThrow();
    }
  });
  it('keeps personal headers authoritative when a separate maternal identity is available', () => {
    expect(() =>
      cudyrPlacementsFromPatientFlow(
        flow + '\nRUN: 33.333.333-3',
        '1001',
        '222222222',
        observedAt,
        'maternal',
        '111111111'
      )
    ).toThrow();
  });
  describe('after the crib newborn left with its mother and the bed is empty', () => {
    // Layout of the real report for a newborn Eloísa identifies only by its delivery folio.
    const receiptFlow = `Paciente: RN de Número Folio Comprobante de Parto:
Ejemplo Sintético 7906953
Sexo: Mujer Edad: 0 año(s)
09/10/2026 16:23:14 Área médica indiferenciada Área Médica Pediátrica Cuidados Básicos Cuna R3 Cunas RN Cuna R3 Básica`;
    const run = (movement: Record<string, unknown>, text: string) => {
      const recover = vi.fn(async (episode, rut, at, identityKind, maternalRut) =>
        cudyrPlacementsFromPatientFlow(text, episode, rut, at, identityKind, maternalRut)
      );
      const write = vi.fn().mockResolvedValue('persisted');
      const { archive } = startCudyrSyncCapture({
        record: asStoredDailyRecordShape({
          date: '2026-10-09',
          // Mother and newborn left together: nothing in the bed names the mother any more.
          beds: { R3: { patientName: '', rut: '', bedMode: 'Cama' } },
          discharges: [
            {
              id: 'mother',
              bedId: 'R3',
              clinicalEpisodeId: '900',
              patientName: 'Madre Sintética',
              rut: '11.111.111-1',
              time: '14:10',
              isNested: false,
            },
            { id: 'child', bedId: 'R3', clinicalEpisodeId: '1001', time: '14:10', ...movement },
          ],
        }),
        censusDate: '2026-10-09',
        captureEpisodes: ['1001'],
        needsRead: true,
        deps: {
          fetchCudyrCategories: async () => ({
            items: [],
            source: 'gestion_camas',
            historyAvailable: true,
            observedEpisodeIds: [],
          }),
          archiveCudyrCapture: write,
          recoverCudyrPlacements: recover,
          now: () => new Date(observedAt),
          createId: () => 'capture',
        } as unknown as ClinicalFillDeps,
        trackRequest: operation => operation(),
        recordTimeout: vi.fn(),
      });
      return { archive, recover, write };
    };
    const folioNewborn = {
      patientName: 'RN de Ejemplo Sintético',
      rut: '',
      isNested: true,
      originalData: { clinicalEpisodeId: '1001', bedMode: 'Cuna', documentType: 'RUT' },
    };

    it('reads the bed history by exact episode when the report prints only the delivery folio', async () => {
      const { archive, recover, write } = run(folioNewborn, receiptFlow);

      expect(await archive).toEqual([]);
      expect(recover).toHaveBeenCalledWith('1001', '', observedAt, 'maternal', undefined);
      expect(write.mock.calls[0][0].capture.sourcePlacements).toMatchObject([
        { clinicalEpisodeId: '1001', modality: 'cuna' },
      ]);
    });
    it('still leaves it pending when the report names a mother nobody can vouch for', async () => {
      const { archive, write } = run(folioNewborn, flow);
      const errors = await archive;
      expect(errors).toMatchObject([
        { source: 'bed_history', clinicalEpisodeId: '1001', cause: 'maternal_run_mismatch' },
      ]);
      expect(presentRayenCoverageIssue(errors[0])).toContain('RUN materno');
      expect(write).toHaveBeenCalledOnce();
      expect(write.mock.calls[0][0].capture.sourcePlacements ?? []).toEqual([]);
    });
    it('never asks for the report of a patient without a document who is not a newborn', async () => {
      const { archive, recover } = run(
        { patientName: 'Adulto Sintético', rut: '', isNested: false },
        receiptFlow
      );

      expect(await archive).toMatchObject([{ source: 'bed_history', clinicalEpisodeId: '1001' }]);
      expect(recover).not.toHaveBeenCalled();
    });
  });
  it('reports unavailable bed movements separately while keeping the CUDYR archive', async () => {
    const write = vi.fn().mockResolvedValue('persisted');
    const errors = await persistCudyrSyncCapture({
      censusDate: '2026-10-09',
      runId: 'run',
      captureId: 'capture',
      observedAt,
      episodes: ['1001'],
      source: { map: new Map(), historyAvailable: true },
      write,
      recoverPlacements: async () => {
        throw new Error('unavailable');
      },
    });
    expect(write).toHaveBeenCalledOnce();
    expect(errors).toMatchObject([{ source: 'bed_history', reason: 'source_unavailable' }]);
    expect(presentRayenCoverageIssue(errors[0])).toContain('Movimientos de camas');
  });

  it('recovers CUDYR bed history for a patient with a manual document override', async () => {
    const adultFlow = `Paciente: Persona Sintética RUN: 55.123.456-7
09/10/2026 16:23:14 Área Médico Quirúrgica Servicio Hospitalizados HHR Habitacion 1 Básica H1C1`;
    const recover = vi.fn(async (episode, rut, at, identityKind, maternalRut, options) =>
      cudyrPlacementsFromPatientFlow(
        adultFlow,
        episode,
        rut,
        at,
        identityKind,
        maternalRut,
        options
      )
    );
    const write = vi.fn().mockResolvedValue('persisted');
    const { archive } = startCudyrSyncCapture({
      record: asStoredDailyRecordShape({
        date: '2026-10-09',
        beds: {
          H1C1: {
            clinicalEpisodeId: '1001',
            patientName: 'Persona Sintética',
            documentType: 'Pasaporte',
            rut: 'AB987654',
            documentManualOverride: true,
            bedMode: 'Cama',
          },
        },
      }),
      censusDate: '2026-10-09',
      captureEpisodes: ['1001'],
      needsRead: true,
      deps: {
        fetchCudyrCategories: async () => ({
          items: [],
          source: 'gestion_camas',
          historyAvailable: true,
          observedEpisodeIds: [],
        }),
        archiveCudyrCapture: write,
        recoverCudyrPlacements: recover,
        now: () => new Date(observedAt),
        createId: () => 'capture',
      } as unknown as ClinicalFillDeps,
      trackRequest: operation => operation(),
      recordTimeout: vi.fn(),
    });

    expect(await archive).toEqual([]);
    expect(recover).toHaveBeenCalledWith('1001', 'AB987654', observedAt, 'patient', undefined, {
      allowManualDocumentOverride: true,
    });
    expect(write.mock.calls[0][0].capture.sourcePlacements).toMatchObject([
      {
        clinicalEpisodeId: '1001',
        bedId: 'H1C1',
        modality: 'hospitalizacion',
        sourceStartAt: '2026-10-09T16:23:14-05:00',
      },
    ]);
  });
});
