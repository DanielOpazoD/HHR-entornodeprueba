import {
  hasLocalSyncAttention,
  listQuarantinedOperations,
  LOCAL_SYNC_PENDING_VISIBILITY_MS,
} from '@/features/rayen-import/components/localSyncPresentation';
import type { QuarantinedOperationView } from '@/features/rayen-import/components/localSyncPresentation';
import type {
  AdmissionEntry,
  ConflictEntry,
} from '@/features/rayen-import/contracts/censusImportDiff';
import type {
  RayenCensusSnapshot,
  RayenEncounter,
} from '@/features/rayen-import/contracts/rayenSnapshot';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { applyEgresoReport } from '@/features/rayen-import/domain/applyEgresoReport';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import type {
  SyncQueueOperation,
  SyncQueueStats,
} from '@/features/rayen-import/hooks/useSyncQueueMonitor';
import { rayenToPatientData } from '@/features/rayen-import/mapping/rayenToPatientData';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { describe, expect, it } from 'vitest';

describe('localBedTurnover', () => {
  const REFERENCE = new Date('2026-07-24T12:00:00-06:00');
  const encounter = (overrides: Partial<RayenEncounter> = {}): RayenEncounter => ({
    encounterId: 'old-episode',
    run: '111111111',
    firstGivenName: 'Paciente',
    firstFamilyName: 'Anterior',
    service: 'Área Médico Quirúrgica Indiferenciada',
    room: 'Neo 1',
    bed: 'Neo1',
    admissionDatetime: '2026-07-23T13:21:41-06:00',
    ...overrides,
  });

  const currentRecord = (): DailyRecord => ({
    date: '2026-07-24',
    beds: { NEO1: { ...rayenToPatientData(encounter(), REFERENCE).patient, bedId: 'NEO1' } },
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '',
    activeExtraBeds: [],
  });

  const newEncounter = encounter({
    encounterId: 'new-episode',
    run: '222222222',
    firstFamilyName: 'Nuevo',
    admissionDatetime: '2026-07-24T08:00:00-06:00',
  });

  const snapshot = (): RayenCensusSnapshot => ({
    capturedAt: '2026-07-24T12:30:00-06:00',
    facilityId: 1342,
    isComplete: true,
    encounters: [newEncounter, encounter({ hasMedicalDischarge: true })],
  });

  const blockedAdmission = (source = newEncounter): AdmissionEntry => ({
    bedId: 'NEO1',
    patient: { ...rayenToPatientData(source, REFERENCE).patient, bedId: 'NEO1' },
    isCma: false,
    source,
  });

  const conflict = (admission = blockedAdmission()): ConflictEntry => ({
    bedId: 'NEO1',
    rut: admission.patient.rut,
    patientName: admission.patient.patientName,
    code: 'occupied-local-bed',
    blockedAdmission: admission,
    reason: 'ocupada',
    source: admission.source,
  });

  const unverifiedEgresoRow = (overrides: Record<string, unknown> = {}) => ({
    run: '111111111',
    encounterId: undefined,
    patientName: 'Paciente Anterior',
    bedLabel: 'Neo 1',
    servicio: 'Área Médico Quirúrgica',
    edad: '',
    destino: 'Domicilio',
    motivo: 'Alta hospitalaria',
    fechaEgreso: '24-07-2026 10:00',
    exactEpisodeVerification: 'unverified' as const,
    ...overrides,
  });

  describe('local sequential bed turnover', () => {
    it('applies the locally identified discharge before the distinct same-bed admission', () => {
      const current = currentRecord();
      const initialDiff = reconcileCensus(current, snapshot(), { reference: REFERENCE });
      const enriched = applyEgresoReport(initialDiff, [unverifiedEgresoRow()], current);

      expect(enriched.summary).toMatchObject({ admissions: 1, discharges: 1, conflicts: 0 });
      expect(enriched.discharges).toEqual([
        expect.objectContaining({
          bedId: 'NEO1',
          encounterId: 'old-episode',
          expectedOccupant: expect.objectContaining({
            clinicalEpisodeId: 'old-episode',
            rut: '11.111.111-1',
          }),
        }),
      ]);

      const applied = applyCensusImportDiff(current, enriched, {
        idFactory: () => 'movement-id',
        now: REFERENCE,
        syncRunId: 'sync-run',
      });
      expect(applied.skipped).toHaveLength(0);
      expect(applied.applied).toMatchObject({ admissions: 1, discharges: 1 });
      expect(applied.record.beds.NEO1.clinicalEpisodeId).toBe('new-episode');
    });

    it('stays blocked without an exact departure signal for the local episode', () => {
      const current = currentRecord();
      const initialDiff = reconcileCensus(current, snapshot(), { reference: REFERENCE });
      const enriched = applyEgresoReport(
        { ...initialDiff, pendingAdministrativeDischarges: [] },
        [unverifiedEgresoRow()],
        current
      );

      expect(enriched.admissions).toHaveLength(0);
      expect(enriched.discharges).toHaveLength(0);
      expect(enriched.conflicts).toHaveLength(2);
    });

    it.each([
      ['another bed', { bedLabel: 'H2C2' }],
      ['a discharge before the active admission', { fechaEgreso: '22-07-2026 10:00' }],
    ])('stays blocked when the report has %s', (_case, overrides) => {
      const current = currentRecord();
      const initialDiff = reconcileCensus(current, snapshot(), { reference: REFERENCE });
      const enriched = applyEgresoReport(initialDiff, [unverifiedEgresoRow(overrides)], current);

      expect(enriched.admissions).toHaveLength(0);
      expect(enriched.discharges).toHaveLength(0);
    });

    it('stays blocked when duplicate unverified rows could identify more than one discharge', () => {
      const current = currentRecord();
      const initialDiff = reconcileCensus(current, snapshot(), { reference: REFERENCE });
      const enriched = applyEgresoReport(
        initialDiff,
        [unverifiedEgresoRow(), unverifiedEgresoRow({ fechaEgreso: '24-07-2026 10:05' })],
        current
      );

      expect(enriched.admissions).toHaveLength(0);
      expect(enriched.discharges).toHaveLength(0);
    });

    it('requires the independent signal to identify the exact stored episode', () => {
      const current = currentRecord();
      const initialDiff = reconcileCensus(current, snapshot(), { reference: REFERENCE });
      const mismatchedSignal = {
        ...initialDiff,
        pendingAdministrativeDischarges: initialDiff.pendingAdministrativeDischarges.map(entry => ({
          ...entry,
          encounterId: 'another-episode',
          source: entry.source ? { ...entry.source, encounterId: 'another-episode' } : entry.source,
        })),
      };
      const enriched = applyEgresoReport(mismatchedSignal, [unverifiedEgresoRow()], current);

      expect(enriched.admissions).toHaveLength(0);
      expect(enriched.discharges).toHaveLength(0);
    });

    it('rejects an unverified report row that identifies another episode', () => {
      const current = currentRecord();
      const initialDiff = reconcileCensus(current, snapshot(), { reference: REFERENCE });
      const enriched = applyEgresoReport(
        initialDiff,
        [unverifiedEgresoRow({ encounterId: 'another-episode' })],
        current
      );

      expect(enriched.admissions).toHaveLength(0);
      expect(enriched.discharges).toHaveLength(0);
    });

    it('stays blocked while an attached clinical crib is occupied', () => {
      const current = currentRecord();
      current.beds.NEO1.clinicalCrib = {
        ...rayenToPatientData(
          encounter({ encounterId: 'crib-episode', run: '333333333', firstFamilyName: 'RN' }),
          REFERENCE
        ).patient,
        bedId: 'NEO1',
        bedMode: 'Cuna',
      };
      const initialDiff = reconcileCensus(current, snapshot(), { reference: REFERENCE });
      const enriched = applyEgresoReport(initialDiff, [unverifiedEgresoRow()], current);

      expect(enriched.admissions).toHaveLength(0);
      expect(enriched.discharges).toHaveLength(0);
    });

    it('stays blocked when two different admissions claim the released bed', () => {
      const current = currentRecord();
      const initialDiff = reconcileCensus(current, snapshot(), { reference: REFERENCE });
      const secondIncoming = encounter({
        encounterId: 'second-incoming-episode',
        run: '333333333',
        firstFamilyName: 'Segundo',
      });
      const ambiguousDiff = {
        ...initialDiff,
        conflicts: [...initialDiff.conflicts, conflict(blockedAdmission(secondIncoming))],
      };
      const enriched = applyEgresoReport(ambiguousDiff, [unverifiedEgresoRow()], current);

      expect(enriched.admissions).toHaveLength(0);
      expect(enriched.discharges).toHaveLength(0);
    });

    it('counts an unidentifiable second claimant as ambiguity', () => {
      const current = currentRecord();
      const initialDiff = reconcileCensus(current, snapshot(), { reference: REFERENCE });
      const unidentified = encounter({
        encounterId: 'unidentified-episode',
        run: '',
        firstFamilyName: 'Sin RUN',
      });
      const ambiguousDiff = {
        ...initialDiff,
        conflicts: [...initialDiff.conflicts, conflict(blockedAdmission(unidentified))],
      };
      const enriched = applyEgresoReport(ambiguousDiff, [unverifiedEgresoRow()], current);

      expect(enriched.admissions).toHaveLength(0);
      expect(enriched.discharges).toHaveLength(0);
    });

    it('does not clear a bed whose occupant changed after preview', () => {
      const current = currentRecord();
      const initialDiff = reconcileCensus(current, snapshot(), { reference: REFERENCE });
      const enriched = applyEgresoReport(initialDiff, [unverifiedEgresoRow()], current);
      const concurrent = currentRecord();
      concurrent.beds.NEO1 = {
        ...rayenToPatientData(
          encounter({
            encounterId: 'concurrent-episode',
            run: '333333333',
            firstFamilyName: 'Concurrente',
          }),
          REFERENCE
        ).patient,
        bedId: 'NEO1',
      };

      const applied = applyCensusImportDiff(concurrent, enriched, {
        idFactory: () => 'movement-id',
        now: REFERENCE,
        syncRunId: 'sync-run',
      });

      expect(applied.applied).toMatchObject({ admissions: 0, discharges: 0 });
      expect(applied.skipped.length).toBeGreaterThan(0);
      expect(applied.record.beds.NEO1.clinicalEpisodeId).toBe('concurrent-episode');
    });
  });
});

describe('localSyncPresentation', () => {
  const makeStats = (overrides: Partial<SyncQueueStats> = {}): SyncQueueStats => ({
    pending: 0,
    failed: 0,
    retrying: 0,
    acked: 0,
    conflict: 0,
    oldestPendingAgeMs: 0,
    ...overrides,
  });

  describe('localSyncPresentation', () => {
    it('keeps normal saves quiet, including the visibility grace period', () => {
      expect(hasLocalSyncAttention(makeStats())).toBe(false);
      expect(
        hasLocalSyncAttention(
          makeStats({ pending: 1, oldestPendingAgeMs: LOCAL_SYNC_PENDING_VISIBILITY_MS - 1 })
        )
      ).toBe(false);
    });

    it('shows aged pending writes without requiring a failure', () => {
      expect(
        hasLocalSyncAttention(
          makeStats({ pending: 2, oldestPendingAgeMs: LOCAL_SYNC_PENDING_VISIBILITY_MS })
        )
      ).toBe(true);
      expect(hasLocalSyncAttention(makeStats({ pending: 1, oldestPendingAgeMs: 300_000 }))).toBe(
        true
      );
      expect(hasLocalSyncAttention(makeStats({ oldestPendingAgeMs: 300_000 }))).toBe(false);
    });

    it.each([
      { failed: 1 },
      { conflict: 1 },
      { retrying: 1 },
      { readState: 'unavailable' as const },
      { recentOperationsReadState: 'unavailable' as const },
    ])('shows interrupted saves immediately: %j', stats =>
      expect(hasLocalSyncAttention(makeStats(stats))).toBe(true)
    );

    it('presenta las operaciones en cuarentena con la taxonomía en castellano', () => {
      const operations: SyncQueueOperation[] = [
        {
          id: 7,
          type: 'UPDATE_DAILY_RECORD',
          status: 'FAILED',
          retryCount: 5,
          timestamp: 1,
          key: 'daily:2026-09-01',
          lastErrorCategory: 'authorization',
          lastErrorAction: 'Revisar permisos/reglas y sesión del usuario.',
        },
        {
          id: 8,
          type: 'UPDATE_DAILY_RECORD',
          status: 'CONFLICT',
          retryCount: 0,
          timestamp: 2,
          key: 'daily:2026-09-02',
          lastErrorCategory: 'conflict',
        },
        // Activas o sin id: fuera de la lista de cuarentena.
        { id: 9, type: 'UPDATE_DAILY_RECORD', status: 'PENDING', retryCount: 0, timestamp: 3 },
        { type: 'UPDATE_DAILY_RECORD', status: 'FAILED', retryCount: 0, timestamp: 4 },
      ];

      expect(listQuarantinedOperations(operations)).toEqual([
        {
          id: 7,
          targetLabel: 'Censo del 01-09-2026',
          categoryLabel: 'Sin permisos',
          recovery: 'review_authorization',
          retryGuidance:
            'El servidor rechazó este envío por permisos. Revisa el acceso de tu cuenta antes de reenviarlo.',
          canRetire: true,
        },
        {
          id: 8,
          targetLabel: 'Censo del 02-09-2026',
          categoryLabel: 'El censo cambió antes del envío',
          recovery: 'retry',
          canRetire: true,
        },
      ]);
    });
  });

  it('distinguishes a preserved logout send from a server permission refusal', () => {
    const operations = listQuarantinedOperations([
      {
        id: 24,
        type: 'UPDATE_DAILY_RECORD',
        key: 'daily:2026-10-22',
        status: 'FAILED',
        retryCount: 0,
        timestamp: 1,
        lastErrorCategory: 'authorization',
        lastErrorCode: 'session_owner_logged_out',
      },
    ]);
    expect(operations).toEqual([
      expect.objectContaining({
        categoryLabel: 'Sesión cerrada',
        recovery: 'review_authorization',
        canRetire: true,
        retryGuidance:
          'Este envío quedó pendiente al cerrar sesión. Revisa que ingresaste con su cuenta original antes de reenviarlo.',
      }),
    ]);
  });

  describe('a census send refused after its editing window closed', () => {
    // Midnight of 01-11-2026 in Rapa Nui is 05:00 UTC; the nurse window closes 48 h later.
    const closesAt = Date.parse('2026-11-03T05:00:00Z');
    const refused = (overrides: Partial<SyncQueueOperation> = {}): SyncQueueOperation => ({
      id: 30,
      type: 'UPDATE_DAILY_RECORD',
      status: 'FAILED',
      retryCount: 0,
      timestamp: 1,
      key: 'daily:2026-11-01',
      lastErrorCategory: 'authorization',
      lastErrorCode: 'permission-denied',
      ...overrides,
    });
    const view = (operation: SyncQueueOperation, now: number, isAdmin = false) =>
      listQuarantinedOperations([operation], { now, isAdmin })[0];

    it('keeps the permission retry when the writer was an administrator', () => {
      expect(view(refused({ writerRole: 'admin' }), closesAt)).toMatchObject({
        recovery: 'review_authorization',
      });
      expect(
        view(refused({ writerRole: 'nurse_hospital', projectionReleased: true }), closesAt, true)
      ).toMatchObject({
        recovery: 'editing_window_closed',
      });
    });

    it.each(['permission-denied', 'functions/permission-denied'])(
      'names the closed window, not the account, for %s (rules and authority paths)',
      code => {
        expect(view(refused({ lastErrorCode: code }), closesAt + 60_000)).toEqual({
          id: 30,
          code,
          detail: undefined,
          targetLabel: 'Censo del 01-11-2026',
          categoryLabel: 'Plazo de edición cerrado',
          recovery: 'editing_window_closed',
          guidance:
            'El plazo de 48 h para editar este día cerró antes de que el cambio llegara al servidor. Quedó solo en este equipo y no se enviará; si hace falta ingresarlo, solicítalo a un administrador y descarta este envío.',
          canRetire: true,
        });
      }
    );

    it.each([
      ['a future day whose window has not opened', 'daily:2026-11-20'],
      ['a day that does not exist', 'daily:2026-02-30'],
      ['an unreadable day', 'daily:invalid'],
      ['no day at all', undefined],
    ])('keeps «Sin permisos» and its retry for %s: no closure is proven', (_label, key) => {
      expect(view(refused({ key }), Date.parse('2026-11-17T15:00:00Z'))).toMatchObject({
        categoryLabel: 'Sin permisos',
        recovery: 'review_authorization',
      });
    });

    it('keeps «Sin permisos» while the window is open and for the administrator', () => {
      expect(view(refused(), closesAt - 60_000)).toMatchObject({
        categoryLabel: 'Sin permisos',
        recovery: 'review_authorization',
      });
      expect(view(refused(), closesAt + 60_000, true)).toMatchObject({
        categoryLabel: 'Sin permisos',
        recovery: 'review_authorization',
      });
    });

    it.each<[string, Partial<SyncQueueOperation>, Partial<QuarantinedOperationView>]>([
      [
        'a conflict',
        {
          status: 'CONFLICT',
          lastErrorCategory: 'conflict',
          lastErrorCode: 'aborted',
        },
        { categoryLabel: 'El censo cambió antes del envío', recovery: 'retry' },
      ],
      [
        'a closed session',
        { lastErrorCode: 'session_owner_logged_out' },
        { categoryLabel: 'Sesión cerrada', recovery: 'review_authorization' },
      ],
      [
        'an unvalidated session',
        { lastErrorCode: 'functions/unauthenticated' },
        { categoryLabel: 'Sesión no validada', recovery: 'review_authorization' },
      ],
      [
        'a refused field outside the census day',
        { key: 'daily:2026-11-01:detached:30:[]' },
        { categoryLabel: 'Sin permisos', recovery: 'review_authorization', canRetire: false },
      ],
      [
        'a refused patient update',
        { type: 'UPDATE_PATIENT', key: 'patient:synthetic' },
        { categoryLabel: 'Sin permisos', recovery: 'review_authorization' },
      ],
    ])('leaves %s as it was, even after the window closed', (_label, overrides, expected) => {
      const operation = refused(overrides);
      expect(view(operation, closesAt + 60_000)).toEqual(view(operation, closesAt - 60_000));
      expect(view(operation, closesAt + 60_000)).toMatchObject(expected);
    });

    // W14-H1B: the queue releases the day of this refusal, so its copy left the stored day for the
    // closed window, and that stays its reason, also after a later logout. Inside the window a
    // released send (a logout) keeps its review.
    it('names the closed window for a released send too', () => {
      expect(view(refused({ projectionReleased: true }), closesAt + 60_000)).toMatchObject({
        categoryLabel: 'Plazo de edición cerrado',
        recovery: 'editing_window_closed',
      });
      expect(view(refused({ projectionReleased: true }), closesAt - 60_000)).toMatchObject({
        categoryLabel: 'Revisar antes de reenviar',
        recovery: 'review_base',
      });
    });
  });
});
