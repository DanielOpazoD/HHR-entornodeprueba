import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import * as patchUtils from '@/utils/patchUtils';
import * as recordInvariants from '@/utils/recordInvariants';
import * as clinicalDomainService from '@/services/repositories/dailyRecordClinicalDomainService';
import * as metadataDomainService from '@/services/repositories/dailyRecordMetadataDomainService';
import * as validationHelper from '@/services/repositories/helpers/validationHelper';
import * as admissionDateWritePolicy from '@/services/repositories/dailyRecordAdmissionDateWritePolicy';
import * as errorServiceModule from '@/services/utils/errorService';
import { preparePatchedRecordPersistence } from '@/services/repositories/dailyRecordPersistencePreparation';
import { asStoredDailyRecordShape } from '@/tests/factories/DataFactory';

const applyPatchesMock = vi.fn();
const normalizeDailyRecordInvariantsMock = vi.fn();
const ensureDailyRecordDateTimestampMock = vi.fn();
const isClinicalEventsOnlyDailyRecordPatchMock = vi.fn();
const touchDailyRecordLastUpdatedMock = vi.fn();
const validateAndSalvageRecordMock = vi.fn();
const assertAdmissionDatePersistencePolicyMock = vi.fn();
const logErrorMock = vi.fn();

describe('dailyRecordPatchPersistenceController', () => {
  const current = {
    date: '2026-04-19',
    lastUpdated: '2026-04-19T00:00:00.000Z',
    beds: {},
    discharges: [],
    transfers: [],
    cma: [],
    nurses: [],
    activeExtraBeds: [],
  } satisfies DailyRecord;

  beforeEach(() => {
    vi.clearAllMocks();
    const patched = { ...current, dateTimestamp: 123 } as DailyRecord;
    applyPatchesMock.mockReturnValue(patched);
    normalizeDailyRecordInvariantsMock.mockReturnValue({
      record: patched,
      patches: { 'beds.R2': { bedId: 'R2' } },
    });
    validateAndSalvageRecordMock.mockImplementation((record: DailyRecord) => record);
    isClinicalEventsOnlyDailyRecordPatchMock.mockReturnValue(false);
    vi.spyOn(patchUtils, 'applyPatches').mockImplementation(applyPatchesMock);
    vi.spyOn(recordInvariants, 'normalizeDailyRecordInvariants').mockImplementation(
      normalizeDailyRecordInvariantsMock
    );
    vi.spyOn(clinicalDomainService, 'isClinicalEventsOnlyDailyRecordPatch').mockImplementation(
      isClinicalEventsOnlyDailyRecordPatchMock
    );
    vi.spyOn(metadataDomainService, 'ensureDailyRecordDateTimestamp').mockImplementation(
      ensureDailyRecordDateTimestampMock
    );
    vi.spyOn(metadataDomainService, 'touchDailyRecordLastUpdated').mockImplementation(
      touchDailyRecordLastUpdatedMock
    );
    vi.spyOn(validationHelper, 'validateAndSalvageRecord').mockImplementation(
      validateAndSalvageRecordMock
    );
    vi.spyOn(admissionDateWritePolicy, 'assertAdmissionDatePersistencePolicy').mockImplementation(
      assertAdmissionDatePersistencePolicyMock
    );
    vi.spyOn(errorServiceModule, 'logError').mockImplementation(logErrorMock);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('applies ordinary edits once without skipping validation or metadata', () => {
    const patched = { ...current, nursesDayShift: ['Sintética'], dateTimestamp: 123 };
    applyPatchesMock.mockReturnValue(patched);
    normalizeDailyRecordInvariantsMock.mockReturnValue({ record: patched, patches: {} });

    const result = preparePatchedRecordPersistence(current, current.date, {
      nursesDayShift: patched.nursesDayShift,
    });

    expect(applyPatchesMock).toHaveBeenCalledTimes(1);
    expect(normalizeDailyRecordInvariantsMock).toHaveBeenCalledWith(patched);
    expect(touchDailyRecordLastUpdatedMock).toHaveBeenCalledWith(patched);
    expect(validateAndSalvageRecordMock).toHaveBeenCalledWith(patched, current.date);
    expect(result.mergedPatches).toEqual({ nursesDayShift: ['Sintética'], dateTimestamp: 123 });
  });

  it('merges invariant repairs into the outgoing patch for non-specialist updates', () => {
    const patch: DailyRecordPatch = { 'beds.R1.patientName': 'Paciente Demo' };

    const result = preparePatchedRecordPersistence(current, '2026-04-19', patch);

    expect(result.mergedPatches).toMatchObject({
      'beds.R1.patientName': 'Paciente Demo',
      dateTimestamp: 123,
      'beds.R2': { bedId: 'R2' },
    });
    expect(logErrorMock).toHaveBeenCalled();
  });

  it('persists repair diagnostics outside an outbox transaction that excludes errorLogs', async () => {
    const id = 'synthetic-outbox-repair-log';
    await hospitalDB.errorLogs.delete(id);
    let logWrite: Promise<unknown> | undefined;
    logErrorMock.mockImplementationOnce((message: string) => {
      logWrite = hospitalDB.errorLogs.add({
        id,
        message,
        timestamp: '2026-04-19T10:00:00.000Z',
        severity: 'low',
      });
      void logWrite.catch(() => undefined);
    });
    await hospitalDB.transaction('rw', hospitalDB.dailyRecords, hospitalDB.syncQueue, async () => {
      preparePatchedRecordPersistence(current, current.date, { nursesDayShift: ['SINTETICA'] });
    });
    await expect(logWrite).resolves.toBe(id);
    expect(await hospitalDB.errorLogs.get(id)).toMatchObject({
      message: 'Invariant repair applied on updatePartial',
    });
    await hospitalDB.errorLogs.delete(id);
  });

  it('merges movement-bed consistency repairs into the outgoing patch', () => {
    const patched = asStoredDailyRecordShape({
      ...current,
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente Egresado',
          rut: '33.333.333-3',
          pathology: 'Diagnostico cache antiguo',
          admissionDate: '2026-02-10',
          status: 'Estable',
          bedMode: 'Cama',
          hasCompanionCrib: false,
        },
      },
      discharges: [
        {
          id: 'discharge-1',
          bedId: 'R1',
          patientName: 'Paciente Egresado',
          rut: '33.333.333-3',
          admissionDate: '2026-02-10',
          status: 'Vivo',
          movementDate: '2026-02-18',
        },
      ],
    });
    applyPatchesMock.mockReturnValue(patched);
    normalizeDailyRecordInvariantsMock.mockReturnValue({
      record: patched,
      patches: {},
    });

    const result = preparePatchedRecordPersistence(current, '2026-04-19', {
      discharges: patched.discharges,
    } as DailyRecordPatch);

    expect(result.mergedPatches['beds.R1']).toMatchObject({
      bedId: 'R1',
      patientName: '',
      rut: '',
    });
    expect(logErrorMock).not.toHaveBeenCalledWith(
      'Invariant repair applied on updatePartial',
      undefined,
      expect.objectContaining({ repairPaths: expect.arrayContaining(['beds.R1']) })
    );
  });

  it('asks for review when a stored movement has to clear a bed again', () => {
    const discharge = {
      id: 'discharge-1',
      bedId: 'R1',
      patientName: 'Paciente Egresado',
      rut: '33.333.333-3',
      admissionDate: '2026-02-10',
      status: 'Vivo',
      movementDate: '2026-02-18',
    };
    const reoccupied = asStoredDailyRecordShape({
      ...current,
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente Egresado',
          rut: '33.333.333-3',
          pathology: 'Diagnostico',
          admissionDate: '2026-02-10',
          status: 'Estable',
          bedMode: 'Cama',
          hasCompanionCrib: false,
        },
      },
      discharges: [discharge],
    });
    applyPatchesMock.mockReturnValue(reoccupied);
    normalizeDailyRecordInvariantsMock.mockReturnValue({ record: reoccupied, patches: {} });

    preparePatchedRecordPersistence(
      asStoredDailyRecordShape({ ...current, discharges: [discharge] }),
      '2026-04-19',
      { 'beds.R1.patientName': 'Paciente Egresado' }
    );

    expect(logErrorMock).toHaveBeenCalledWith(
      'Invariant repair applied on updatePartial',
      undefined,
      expect.objectContaining({ repairPaths: ['beds.R1'] })
    );
  });

  it('logs clinically reviewable context when invariant repairs are merged', () => {
    const patch: DailyRecordPatch = { 'beds.R1.patientName': 'Paciente Demo' };

    preparePatchedRecordPersistence(current, '2026-04-19', patch);

    expect(logErrorMock).toHaveBeenCalledWith(
      'Invariant repair applied on updatePartial',
      undefined,
      expect.objectContaining({
        date: '2026-04-19',
        operation: 'updatePartial',
        patches: ['beds.R2'],
        repairPaths: ['beds.R2'],
        touchedPaths: ['beds.R1.patientName'],
        impactedContexts: ['clinical'],
        samplePaths: ['beds.R2'],
        assessment: expect.objectContaining({
          riskLevel: 'medium',
          reviewRecommended: true,
          reviewReasons: expect.arrayContaining([
            'clinical_invariant_repair',
            'clinical_patch_with_structural_repair',
          ]),
          runbookActions: expect.arrayContaining([
            'Validar que el merge preserve camas y pacientes antes de reintentar.',
          ]),
        }),
      })
    );
  });

  it('passes touched paths to admission-date policy so unrelated beds do not block patches', () => {
    const patch: DailyRecordPatch = {
      'beds.R3.pathology': 'Diagnostico actualizado',
      handoffNoteDayShift: 'Entrega actualizada',
    };

    preparePatchedRecordPersistence(current, '2026-04-19', patch);

    expect(assertAdmissionDatePersistencePolicyMock).toHaveBeenCalledWith(
      '2026-04-19',
      expect.any(Object),
      current,
      {
        changedPaths: ['beds.R3.pathology', 'handoffNoteDayShift'],
      }
    );
  });

  it('skips structural invariant repairs for a clinical-events-only patch', () => {
    isClinicalEventsOnlyDailyRecordPatchMock.mockReturnValue(true);
    const events = [{ id: 'event-1', type: 'Procedimiento', note: 'Evento sintético' }];
    const patch = { 'beds.R1.clinicalEvents': events } as unknown as DailyRecordPatch;

    const result = preparePatchedRecordPersistence(current, '2026-04-19', patch);

    expect(result.mergedPatches).toMatchObject({
      'beds.R1.clinicalEvents': events,
      dateTimestamp: 123,
    });
    expect(result.mergedPatches).not.toHaveProperty('beds.R2');
    expect(normalizeDailyRecordInvariantsMock).not.toHaveBeenCalled();
    expect(logErrorMock).not.toHaveBeenCalled();
  });

  it('merges Rayen history against the freshest persistence base', () => {
    const fresh = {
      ...current,
      rayenSyncHistory: [
        {
          id: 'remote-run',
          startedAt: '2026-04-19T09:00:00.000Z',
          by: 'Otra pestaña',
          status: 'complete',
        },
      ],
    } as DailyRecord;
    applyPatchesMock.mockImplementation((record: DailyRecord, patch: DailyRecordPatch) => ({
      ...record,
      ...patch,
      dateTimestamp: 123,
    }));
    normalizeDailyRecordInvariantsMock.mockImplementation((record: DailyRecord) => ({
      record,
      patches: {},
    }));

    const result = preparePatchedRecordPersistence(fresh, '2026-04-19', {
      rayenSyncHistory: [
        {
          id: 'local-run',
          startedAt: '2026-04-19T10:00:00.000Z',
          by: 'Esta pestaña',
          status: 'failed',
          failureReason: 'snapshot_timeout',
        },
      ],
    });

    expect(result.mergedPatches.rayenSyncHistory?.map(event => event.id)).toEqual([
      'local-run',
      'remote-run',
    ]);
  });
});
