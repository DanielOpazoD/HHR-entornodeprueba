// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { UIProvider } from '@/context/UIContext';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import { createDexieSyncQueueStore } from '@/services/storage/sync/dexieSyncQueueStore';
import { hasSameBedOccupant } from '@/services/storage/sync/bedOccupantIdentity';
import { stripStaleOccupantPaths } from '@/services/storage/sync/dayTaskReplayGuard';
import {
  SYNC_STALE_OCCUPANT_DISCARDED_EVENT,
  dispatchSyncStaleOccupantDiscarded,
} from '@/shared/storage/syncStaleOccupantEvent';
import { DataFactory } from '@/tests/factories/DataFactory';
import { recordOperationalTelemetry } from '@/services/observability/operationalTelemetryRecorder';

vi.mock('@/services/observability/operationalTelemetryRecorder', () => ({
  recordOperationalTelemetry: vi.fn(),
}));

describe('stale occupant discard visibility & telemetry', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await hospitalDB.dailyRecords.clear();
    await hospitalDB.syncQueue.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reports strippedPaths and strippedBedIds without PHI when occupant changed', () => {
    const date = '2026-08-29';
    const local = DataFactory.createMockDailyRecord(date, {
      beds: {
        R1: DataFactory.createMockPatient('R1', {
          clinicalEpisodeId: 'ep-old',
          patientName: 'Paciente Antiguo',
          pathology: 'Nota offline',
        }),
      },
    });
    const remote = DataFactory.createMockDailyRecord(date, {
      beds: {
        R1: DataFactory.createMockPatient('R1', {
          clinicalEpisodeId: 'ep-new',
          patientName: 'Paciente Nuevo',
          pathology: 'Diagnóstico vigente',
        }),
      },
    });

    const stripped = stripStaleOccupantPaths(
      {
        opId: 'op-1',
        type: 'UPDATE_DAILY_RECORD',
        payload: local,
        timestamp: 1,
        retryCount: 0,
        status: 'PENDING',
        key: `daily:${date}`,
        syncContract: { changedPaths: ['beds.R1.pathology'] },
      },
      local,
      remote
    );

    expect(stripped).not.toBeNull();
    expect(stripped?.strippedPaths).toEqual(['beds.R1.pathology']);
    expect(stripped?.strippedBedIds).toEqual(['R1']);
    expect(stripped?.task.syncContract?.changedPaths).toEqual([]);
    expect(stripped?.record.beds.R1.pathology).toBe('Diagnóstico vigente');
  });

  it('preserves queued crib edits when an accredited mother RUT typo is corrected or legacy RUT dots change, while failing closed on legacy RUT replacement or passport mismatch', () => {
    const date = '2026-08-29';
    const baseCrib = DataFactory.createMockPatient('R1', {
      patientName: 'RN Sintetico',
      rut: '',
      clinicalEpisodeId: undefined,
      firstSeenDate: date,
      admissionDate: date,
      admissionTime: '07:20',
      pathology: 'BORRADOR DIAGNOSTICO RN',
    });

    // 1. Accredited mother RUT typo fix: same accredited episode survives.
    const accreditedLocal = DataFactory.createMockDailyRecord(date, {
      beds: {
        R1: DataFactory.createMockPatient('R1', {
          clinicalEpisodeId: 'ep_madre_a',
          rut: '11.111.111-1',
          clinicalCrib: baseCrib,
        }),
      },
    });
    const accreditedRemote = DataFactory.createMockDailyRecord(date, {
      beds: {
        R1: DataFactory.createMockPatient('R1', {
          clinicalEpisodeId: 'ep_madre_a',
          rut: '12.345.678-5',
          clinicalCrib: { ...baseCrib, pathology: 'DX INICIAL RN' },
        }),
      },
    });
    const cribTask = {
      opId: 'op-crib',
      type: 'UPDATE_DAILY_RECORD' as const,
      payload: accreditedLocal,
      timestamp: 1,
      retryCount: 0,
      status: 'PENDING' as const,
      key: `daily:${date}`,
      syncContract: { changedPaths: ['beds.R1.clinicalCrib.pathology'] },
    };
    expect(stripStaleOccupantPaths(cribTask, accreditedLocal, accreditedRemote)).toBeNull();

    // 2. Legacy mother RUT dot-removal: normalized RUT matches.
    const legacyDotsLocal = DataFactory.createMockDailyRecord(date, {
      beds: {
        R1: DataFactory.createMockPatient('R1', {
          clinicalEpisodeId: undefined,
          firstSeenDate: date,
          admissionDate: date,
          admissionTime: '05:40',
          rut: '11.111.111-1',
          clinicalCrib: baseCrib,
        }),
      },
    });
    const legacyNoDotsRemote = DataFactory.createMockDailyRecord(date, {
      beds: {
        R1: DataFactory.createMockPatient('R1', {
          clinicalEpisodeId: undefined,
          firstSeenDate: date,
          admissionDate: date,
          admissionTime: '05:40',
          rut: '11111111-1',
          clinicalCrib: { ...baseCrib, pathology: 'DX INICIAL RN' },
        }),
      },
    });
    expect(
      stripStaleOccupantPaths(
        { ...cribTask, payload: legacyDotsLocal },
        legacyDotsLocal,
        legacyNoDotsRemote
      )
    ).toBeNull();

    // 3. Legacy mother replaced by different RUT: fails closed and strips crib edit.
    const legacyDifferentMother = DataFactory.createMockDailyRecord(date, {
      beds: {
        R1: DataFactory.createMockPatient('R1', {
          clinicalEpisodeId: undefined,
          firstSeenDate: date,
          admissionDate: date,
          admissionTime: '05:40',
          rut: '12.345.678-5',
          clinicalCrib: { ...baseCrib, pathology: 'DX INICIAL RN' },
        }),
      },
    });
    const stripped = stripStaleOccupantPaths(
      { ...cribTask, payload: legacyDotsLocal },
      legacyDotsLocal,
      legacyDifferentMother
    );
    expect(stripped?.strippedPaths).toEqual(['beds.R1.clinicalCrib.pathology']);

    // 4. RUT never matches Pasaporte (even with same accredited episode), and untyped passport strings never collide with RUTs.
    expect(
      hasSameBedOccupant(
        DataFactory.createMockPatient('R1', {
          clinicalEpisodeId: 'ep_1',
          documentType: 'RUT',
          rut: '12.345.678-5',
        }),
        DataFactory.createMockPatient('R1', {
          clinicalEpisodeId: 'ep_1',
          documentType: 'Pasaporte',
          rut: '12.345.678-5',
        })
      )
    ).toBe(false);
    expect(
      hasSameBedOccupant(
        DataFactory.createMockPatient('R1', {
          clinicalEpisodeId: undefined,
          firstSeenDate: date,
          admissionDate: date,
          rut: '12.345.678-5',
        }),
        DataFactory.createMockPatient('R1', {
          clinicalEpisodeId: undefined,
          firstSeenDate: date,
          admissionDate: date,
          rut: 'P123456785',
        })
      )
    ).toBe(false);
  });

  it('emits telemetry and browser notice when adoptAuthoritativeDailyRecord strips stale occupant paths', async () => {
    const date = '2026-08-29';
    const localRecord = DataFactory.createMockDailyRecord(date, {
      lastUpdated: '2026-08-29T10:00:00.000Z',
      beds: {
        R1: DataFactory.createMockPatient('R1', {
          clinicalEpisodeId: 'ep-old',
          patientName: 'Paciente Egresado',
          pathology: 'Evolución pendiente',
        }),
      },
    });
    const authoritativeRecord = DataFactory.createMockDailyRecord(date, {
      lastUpdated: '2026-08-29T10:05:00.000Z',
      beds: {
        R1: DataFactory.createMockPatient('R1', {
          clinicalEpisodeId: 'ep-new',
          patientName: 'Paciente Nuevo',
          pathology: 'Diagnóstico nuevo',
        }),
      },
    });

    await hospitalDB.dailyRecords.put(localRecord);
    await hospitalDB.syncQueue.add({
      opId: 'op-stale',
      type: 'UPDATE_DAILY_RECORD',
      payload: localRecord,
      timestamp: 1,
      retryCount: 0,
      status: 'PENDING',
      key: `daily:${date}`,
      syncContract: { changedPaths: ['beds.R1.pathology'] },
    });

    const events: CustomEvent[] = [];
    const listener = (event: Event) => events.push(event as CustomEvent);
    window.addEventListener(SYNC_STALE_OCCUPANT_DISCARDED_EVENT, listener);

    try {
      const result = await createDexieSyncQueueStore().adoptAuthoritativeDailyRecord!(
        authoritativeRecord,
        null,
        vi.fn()
      );
      expect(result).toEqual({ status: 'adopted', record: authoritativeRecord });
      expect(await hospitalDB.syncQueue.toArray()).toEqual([]);
    } finally {
      window.removeEventListener(SYNC_STALE_OCCUPANT_DISCARDED_EVENT, listener);
    }

    expect(recordOperationalTelemetry).toHaveBeenCalledWith(
      expect.objectContaining({
        category: 'sync',
        operation: 'sync_queue_stale_occupant_discarded',
        status: 'degraded',
        context: expect.objectContaining({
          phase: 'adopt',
          strippedCount: 1,
          strippedBedIds: ['R1'],
          strippedPaths: ['beds.R1.pathology'],
        }),
      })
    );
    expect(events).toHaveLength(1);
    expect(events[0].detail).toEqual({
      date,
      bedIds: ['R1'],
      strippedCount: 1,
      phase: 'adopt',
    });
    expect(JSON.stringify(events[0].detail)).not.toContain('Paciente Egresado');
  });

  it('displays a persistent warning toast in UIProvider when stale occupant edits are discarded', () => {
    vi.useFakeTimers();
    render(
      <UIProvider>
        <div>Turno activo</div>
      </UIProvider>
    );

    act(() => {
      dispatchSyncStaleOccupantDiscarded({
        date: '2026-08-29',
        bedIds: ['R1'],
        strippedCount: 1,
        phase: 'replay',
      });
    });

    expect(screen.getByText('Edición pendiente no aplicada')).toBeInTheDocument();
    expect(screen.getByText(/1 cambio pendiente no se aplicó en cama R1/i)).toBeInTheDocument();

    // Persistent toast (duration: 0) does not auto-dismiss after 10 seconds
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(screen.getByText('Edición pendiente no aplicada')).toBeInTheDocument();
  });
});
