// @vitest-environment jsdom
import { act } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RepositoryProvider, createRepositoryContainer } from '@/context/RepositoryContext';
import { buildMockDailyRecordRepository } from '@/tests/factories/dailyRecordRepositoryMock';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { PatientStatus, Specialty } from '@/types/domain/patientClassification';
import type { CensusActionNotification } from '@/features/census/controllers/censusActionNotificationController';
import { useCensusTransferCommand } from '@/features/census/hooks/useCensusTransferCommand';
import {
  DEFAULT_EVACUATION_METHOD,
  DEFAULT_RECEIVING_CENTER,
  DEFAULT_TRANSFER_ESCORT,
  RECEIVING_CENTER_OTHER,
} from '@/constants/clinicalMovementConstants';
import * as criticalClinicalActionRecorder from '@/services/observability/criticalClinicalActionRecorder';
import {
  createAuthRenderHook,
  createTestAuthUser,
  createTestAuthValue,
} from '@/tests/support/authTestContext';

vi.unmock('@/context/AuthContext');

let repositories = createRepositoryContainer({ dailyRecord: buildMockDailyRecordRepository() });
// Read on every render, so a test can swap the repository before it renders the hook.
const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(RepositoryProvider, { value: repositories }, children);
const renderHook = createAuthRenderHook(
  createTestAuthValue({ currentUser: createTestAuthUser({ email: 'doctor@example.com' }) }),
  wrapper
);

const createRecord = (): DailyRecord => ({
  date: '2026-03-03',
  beds: {
    R1: {
      bedId: 'R1',
      isBlocked: false,
      bedMode: 'Cama',
      hasCompanionCrib: false,
      patientName: 'Paciente Traslado',
      rut: '12.345.678-9',
      age: '50',
      pathology: 'Diagnóstico',
      specialty: Specialty.MEDICINA,
      status: PatientStatus.ESTABLE,
      admissionDate: '2026-03-01',
      hasWristband: true,
      devices: [],
      surgicalComplication: false,
      isUPC: false,
      location: 'R1',
    },
  },
  discharges: [],
  transfers: [],
  cma: [],
  lastUpdated: '2026-03-03T10:00:00.000Z',
  nurses: [],
  activeExtraBeds: [],
});

describe('useCensusTransferCommand', () => {
  let mockRecordCriticalClinicalAction: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockRecordCriticalClinicalAction = vi
      .spyOn(criticalClinicalActionRecorder, 'recordCriticalClinicalAction')
      .mockImplementation(() => {});
    repositories = createRepositoryContainer({ dailyRecord: buildMockDailyRecordRepository() });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  const createHook = (
    transferStateOverride?: Record<string, unknown>,
    recordRef = { current: createRecord() }
  ) => {
    const addTransfer = vi.fn();
    const updateTransfer = vi.fn();
    const setTransferState = vi.fn();
    const notifyError = vi.fn<(notification: CensusActionNotification) => void>();

    const hook = renderHook(() =>
      useCensusTransferCommand({
        transferStateRef: {
          current: {
            bedId: 'R1',
            isOpen: true,
            evacuationMethod: DEFAULT_EVACUATION_METHOD,
            evacuationMethodOther: '',
            receivingCenter: DEFAULT_RECEIVING_CENTER,
            receivingCenterOther: '',
            transferEscort: DEFAULT_TRANSFER_ESCORT,
            ...transferStateOverride,
          },
        },
        stabilityRulesRef: {
          current: {
            canPerformActions: true,
            canEditField: () => true,
            isDateLocked: false,
            isDayShiftLocked: false,
            isNightShiftLocked: false,
            lockReason: undefined,
          },
        },
        addTransferRef: { current: addTransfer },
        updateTransferRef: { current: updateTransfer },
        recordRef,
        setTransferState,
        getCurrentTime: () => '10:15',
        notifyError,
      })
    );

    return { ...hook, addTransfer, updateTransfer, setTransferState, notifyError };
  };

  it('closes a stale Resolver review without recording a movement', async () => {
    const { result, addTransfer, updateTransfer, setTransferState, notifyError } = createHook({
      reviewGuard: () => false,
    });
    await act(async () => result.current({ time: '11:00' }));
    expect(addTransfer).not.toHaveBeenCalled();
    expect(updateTransfer).not.toHaveBeenCalled();
    expect(setTransferState).toHaveBeenCalledOnce();
    expect(notifyError).toHaveBeenCalledWith(expect.objectContaining({ title: 'El censo cambió' }));
    expect(mockRecordCriticalClinicalAction).not.toHaveBeenCalled();
  });

  it('executes transfer directly in census and records telemetry with destination hospital', async () => {
    const { result, addTransfer, updateTransfer, setTransferState, notifyError } = createHook({
      receivingCenter: RECEIVING_CENTER_OTHER,
      receivingCenterOther: 'Hospital Clínico',
    });

    await act(async () => {
      result.current({ time: '11:00' });
    });

    expect(addTransfer).toHaveBeenCalledTimes(1);
    expect(updateTransfer).not.toHaveBeenCalled();
    expect(setTransferState).toHaveBeenCalledTimes(1);
    expect(notifyError).not.toHaveBeenCalled();
    expect(mockRecordCriticalClinicalAction).toHaveBeenCalledWith(
      expect.objectContaining({
        category: 'daily_record',
        action: 'census_transfer_created',
        outcome: 'success',
        clinicalDate: '2026-03-03',
        bedId: 'R1',
        patientRut: '12.345.678-9',
        userId: 'doctor@example.com',
        context: expect.objectContaining({ destinationHospital: 'Hospital Clínico' }),
      })
    );
  });

  it('updates an existing transfer record when editing', async () => {
    const { result, addTransfer, updateTransfer } = createHook({
      recordId: 'TR-EXISTING',
      diagnosis: 'Diagnóstico previo',
    });

    await act(async () => {
      result.current({ time: '11:00', diagnosis: 'Diagnóstico actualizado' });
    });

    expect(addTransfer).not.toHaveBeenCalled();
    expect(updateTransfer).toHaveBeenCalledTimes(1);
    expect(updateTransfer).toHaveBeenCalledWith(
      'TR-EXISTING',
      expect.objectContaining({
        time: '11:00',
        diagnosis: 'Diagnóstico actualizado',
      })
    );
  });

  it('persists evacuationMethodOther when editing an Otro transfer', async () => {
    const { result, updateTransfer } = createHook({
      recordId: 'TR-OTHER',
      evacuationMethod: 'Otro',
      evacuationMethodOther: 'Lancha institucional',
      transferEscort: 'TENS',
    });

    await act(async () => {
      result.current({ time: '11:30' });
    });

    expect(updateTransfer).toHaveBeenCalledWith(
      'TR-OTHER',
      expect.objectContaining({
        evacuationMethod: 'Otro',
        evacuationMethodOther: 'Lancha institucional',
        transferEscort: 'TENS',
      })
    );
  });

  it('keeps the transfer modal open and logs failure when persistence returns false', async () => {
    const { result, addTransfer, setTransferState, notifyError } = createHook();
    addTransfer.mockResolvedValueOnce(false);

    await act(async () => {
      await result.current({ time: '11:00' });
    });

    expect(addTransfer).toHaveBeenCalledTimes(1);
    expect(setTransferState).not.toHaveBeenCalled();
    expect(notifyError).toHaveBeenCalledTimes(1);
    expect(mockRecordCriticalClinicalAction).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'census_transfer_created',
        outcome: 'failed',
        context: { errorCode: 'PERSISTENCE_FAILED' },
      })
    );
  });

  it('notifies error and records failed telemetry when transfer validation fails', async () => {
    const { result, addTransfer, notifyError } = createHook({ bedId: null });

    await act(async () => {
      result.current({ time: '11:00' });
    });

    expect(addTransfer).not.toHaveBeenCalled();
    expect(notifyError).toHaveBeenCalledTimes(1);
    expect(mockRecordCriticalClinicalAction).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'census_transfer_created',
        outcome: 'failed',
      })
    );
  });

  it('attaches a previously committed draft from another bed on a day already created', async () => {
    vi.stubEnv('VITE_TRANSFER_PAPERWORK_PILOT', 'true');
    const live = createRecord();
    live.beds.R1.clinicalEpisodeId = 'ep-synthetic-transfer';
    const draft = {
      version: 1,
      updatedAt: '2026-03-02T23:07:00.000Z',
      templateVersions: { 'salvador-iaas': '1' },
      values: { assessmentNote: 'Preparación de prueba' },
    };
    const earlierRecord = {
      ...live,
      date: '2026-03-02',
      beds: {
        R2: {
          ...live.beds.R1,
          bedId: 'R2',
          transferPaperwork: {
            'hospital-salvador': {
              subject: JSON.stringify(['episode', 'ep-synthetic-transfer']),
              draft,
            },
          },
        },
      },
    };
    const getPreviousDayWithMeta = vi.fn().mockResolvedValue({
      record: earlierRecord,
      sourceOfTruth: 'remote',
    });
    repositories = createRepositoryContainer({
      dailyRecord: { ...buildMockDailyRecordRepository(), getPreviousDayWithMeta },
    });
    const { result, addTransfer } = createHook(
      { receivingCenter: 'Hospital Salvador' },
      { current: live }
    );

    await act(async () => result.current({ time: '11:00' }));

    expect(getPreviousDayWithMeta).toHaveBeenCalledWith(live.date);
    expect(addTransfer).toHaveBeenCalledWith(
      'R1',
      expect.objectContaining({ paperwork: { 'hospital-salvador': draft } })
    );
  });
});
