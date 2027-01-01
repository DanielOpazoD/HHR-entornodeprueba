import * as operationalTelemetryRecorderModule from '@/services/observability/operationalTelemetryRecorder';
import { beforeEach, describe, expect, it, vi, afterEach } from 'vitest';
import type { DailyRecord } from '@/types/domain/dailyRecord';

const recordOperationalTelemetryMock = vi.hoisted(() => vi.fn());
let telemetryRecorderSpy: ReturnType<typeof vi.spyOn> | undefined;
beforeEach(() => {
  telemetryRecorderSpy = vi
    .spyOn(operationalTelemetryRecorderModule, 'recordOperationalTelemetry')
    .mockImplementation(
      recordOperationalTelemetryMock as typeof operationalTelemetryRecorderModule.recordOperationalTelemetry
    );
});
afterEach(() => {
  telemetryRecorderSpy?.mockRestore();
});

import {
  applyDailyRecordClinicalConsistencyCheck,
  recordClinicalConsistencyTelemetry,
} from '@/services/repositories/dailyRecordClinicalConsistencyCheck';
import { asStoredDailyRecordShape } from '@/tests/factories/DataFactory';

const makeRecord = (): DailyRecord =>
  asStoredDailyRecordShape({
    date: '2026-02-18',
    beds: {
      R1: {
        bedId: 'R1',
        patientName: 'Paciente Egresado',
        rut: '33.333.333-3',
        pathology: 'Diagnostico',
        admissionDate: '2026-02-10',
        status: 'Estable',
      },
    },
    discharges: [
      {
        id: 'discharge-1',
        bedId: 'R1',
        patientName: 'Paciente Egresado',
        rut: '33.333.333-3',
        admissionDate: '2026-02-10',
        movementDate: '2026-02-18',
      },
    ],
    transfers: [],
    cma: [],
    nurses: [],
    activeExtraBeds: [],
    lastUpdated: '2026-02-18T10:00:00.000Z',
  });

describe('dailyRecordClinicalConsistencyCheck', () => {
  beforeEach(() => {
    recordOperationalTelemetryMock.mockClear();
  });

  it('repairs movement/bed contradictions before a record is published', () => {
    const result = applyDailyRecordClinicalConsistencyCheck(makeRecord(), {
      date: '2026-02-18',
      phase: 'read_publish',
    });

    expect(result.status).toBe('repaired');
    expect(result.record.beds.R1.patientName).toBe('');
    expect(result.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'bed_discharge_violation',
          path: 'beds.R1',
        }),
      ])
    );
  });

  it('records semantic consistency telemetry for repaired clinical records', () => {
    const result = applyDailyRecordClinicalConsistencyCheck(makeRecord(), {
      date: '2026-02-18',
      phase: 'read_publish',
    });

    recordClinicalConsistencyTelemetry(result);

    expect(recordOperationalTelemetryMock).toHaveBeenCalledWith(
      expect.objectContaining({
        category: 'sync',
        operation: 'daily_record_clinical_consistency',
        status: 'degraded',
        runtimeState: 'recoverable',
        context: expect.objectContaining({
          date: '2026-02-18',
          phase: 'read_publish',
          violationTypes: ['bed_discharge_violation'],
          repairedPaths: ['beds.R1'],
        }),
      })
    );
  });

  it('allows homonyms without document or episode id in separate beds (ID-01)', () => {
    const record = asStoredDailyRecordShape({
      date: '2026-02-18',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Juan Sintetico',
          rut: '',
          pathology: 'Obs',
          admissionDate: '2026-02-18',
          status: 'Estable',
        },
        R2: {
          bedId: 'R2',
          patientName: 'Juan Sintetico',
          rut: '',
          pathology: 'Obs',
          admissionDate: '2026-02-18',
          status: 'Estable',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
      nurses: [],
      activeExtraBeds: [],
      lastUpdated: '2026-02-18T10:00:00.000Z',
    });

    const result = applyDailyRecordClinicalConsistencyCheck(record, {
      date: '2026-02-18',
      phase: 'sync_publish',
    });

    expect(result.status).toBe('ok');
    expect(result.violations).toEqual([]);
  });
});
