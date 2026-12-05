// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useAudit } from '@/hooks/useAudit';
import * as writeAuditUseCase from '@/application/audit/writeAuditEventUseCase';
import * as fetchAuditLogsUseCase from '@/application/audit/fetchAuditLogsUseCase';

vi.mock('@/application/audit/writeAuditEventUseCase', () => ({
  executeWriteAuditEvent: vi.fn().mockResolvedValue({
    status: 'success',
    data: null,
    issues: [],
  }),
}));

vi.mock('@/application/audit/fetchAuditLogsUseCase', () => ({
  executeFetchAuditLogs: vi.fn().mockResolvedValue({
    status: 'success',
    data: [],
    issues: [],
  }),
}));

describe('useAudit', () => {
  const testUserId = 'test-user-123';

  beforeEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    sessionStorage.clear();
  });

  it('logs generic audit events through the write use case', async () => {
    const { result } = renderHook(() => useAudit(testUserId));

    act(() => {
      result.current.logEvent(
        'PATIENT_MODIFIED',
        'patient',
        'R1',
        { field: 'status', value: 'ESTABLE' },
        '12345678-9',
        '2024-12-28',
        'Author 1'
      );
    });

    await waitFor(() => {
      expect(writeAuditUseCase.executeWriteAuditEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: testUserId,
          action: 'PATIENT_MODIFIED',
          entityType: 'patient',
          entityId: 'R1',
          details: { field: 'status', value: 'ESTABLE' },
          patientRut: '12345678-9',
          recordDate: '2024-12-28',
          authors: 'Author 1',
        })
      );
    });
  });

  it('coalesces handoff novedades edits by shift before writing through the use case', async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useAudit(testUserId));

    act(() => {
      result.current.logHandoffNovedadesModified(
        'day',
        'Sin incidentes',
        'Texto previo',
        '2024-12-28',
        'Nurse A'
      );
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    await vi.dynamicImportSettled();

    expect(writeAuditUseCase.executeWriteAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: testUserId,
        action: 'HANDOFF_NOVEDADES_MODIFIED',
        entityType: 'dailyRecord',
        entityId: '2024-12-28',
        details: {
          shift: 'day',
          changes: {
            handoffNovedadesDayShift: { old: 'Texto previo', new: 'Sin incidentes' },
          },
        },
        recordDate: '2024-12-28',
        authors: 'Nurse A',
      })
    );
  });

  it('should log patient admission via use case', async () => {
    const { result } = renderHook(() => useAudit(testUserId));

    act(() => {
      result.current.logPatientAdmission('R1', 'John Doe', '12345678-9', '2024-12-28');
    });

    await waitFor(() => {
      expect(writeAuditUseCase.executeWriteAuditEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: testUserId,
          action: 'PATIENT_ADMITTED',
          entityType: 'patient',
          entityId: 'R1',
          patientRut: '12345678-9',
          recordDate: '2024-12-28',
        })
      );
    });
  });

  it('logs patient cleared through the write use case with the legacy payload', async () => {
    const { result } = renderHook(() => useAudit(testUserId));

    act(() => {
      result.current.logPatientCleared('R1', 'John Doe', '12345678-9', '2024-12-28');
    });

    await waitFor(() => {
      expect(writeAuditUseCase.executeWriteAuditEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: testUserId,
          action: 'PATIENT_CLEARED',
          entityType: 'patient',
          entityId: 'R1',
          details: { patientName: 'John Doe', bedId: 'R1' },
          patientRut: '12345678-9',
          recordDate: '2024-12-28',
        })
      );
    });
  });

  it('logs patient discharge through the write use case with the legacy payload', async () => {
    const { result } = renderHook(() => useAudit(testUserId));

    act(() => {
      result.current.logPatientDischarge(
        'R1',
        'John Doe',
        '12345678-9',
        'ALTA_DOMICILIO',
        '2024-12-28'
      );
    });

    await waitFor(() => {
      expect(writeAuditUseCase.executeWriteAuditEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: testUserId,
          action: 'PATIENT_DISCHARGED',
          entityType: 'discharge',
          entityId: 'R1',
          details: {
            patientName: 'John Doe',
            status: 'ALTA_DOMICILIO',
            bedId: 'R1',
            rut: '12345678-9',
          },
          patientRut: '12345678-9',
          recordDate: '2024-12-28',
        })
      );
    });
  });

  it('logs patient transfer through the write use case with the legacy payload', async () => {
    const { result } = renderHook(() => useAudit(testUserId));

    act(() => {
      result.current.logPatientTransfer(
        'R1',
        'John Doe',
        '12345678-9',
        'OTRO_HOSPITAL',
        '2024-12-28'
      );
    });

    await waitFor(() => {
      expect(writeAuditUseCase.executeWriteAuditEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: testUserId,
          action: 'PATIENT_TRANSFERRED',
          entityType: 'transfer',
          entityId: 'R1',
          details: {
            patientName: 'John Doe',
            destination: 'OTRO_HOSPITAL',
            bedId: 'R1',
            rut: '12345678-9',
          },
          patientRut: '12345678-9',
          recordDate: '2024-12-28',
        })
      );
    });
  });

  it('should log daily record created via use case', async () => {
    const { result } = renderHook(() => useAudit(testUserId));

    act(() => {
      result.current.logDailyRecordCreated('2024-12-28', '2024-12-27');
    });

    await waitFor(() => {
      expect(writeAuditUseCase.executeWriteAuditEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: testUserId,
          action: 'DAILY_RECORD_CREATED',
          entityType: 'dailyRecord',
          entityId: '2024-12-28',
          details: { date: '2024-12-28', copiedFrom: '2024-12-27' },
          patientRut: undefined,
          recordDate: '2024-12-28',
        })
      );
    });
  });

  it('logs daily record deleted through the write use case with the legacy payload', async () => {
    const { result } = renderHook(() => useAudit(testUserId));

    act(() => {
      result.current.logDailyRecordDeleted('2024-12-28');
    });

    await waitFor(() => {
      expect(writeAuditUseCase.executeWriteAuditEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: testUserId,
          action: 'DAILY_RECORD_DELETED',
          entityType: 'dailyRecord',
          entityId: '2024-12-28',
          details: { date: '2024-12-28' },
          patientRut: undefined,
          recordDate: '2024-12-28',
        })
      );
    });
  });

  it('coalesces edits on one bed into a single before/after event', async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useAudit(testUserId));
    const edit = (field: string, value: string, oldValue: string) =>
      result.current.logDebouncedEvent(
        'PATIENT_MODIFIED',
        'patient',
        'R1',
        {
          patientName: 'John Doe',
          bedId: 'R1',
          changes: { [field]: { old: oldValue, new: value } },
        },
        '12.345.678-5',
        '2024-12-28',
        'Author 1',
        60_000
      );

    act(() => {
      edit('pathology', 'Neumonía grave', 'Neumonía');
      edit('pathology', 'Neumonía leve', 'Neumonía grave');
      edit('status', 'GRAVE', 'ESTABLE');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(59_000);
    });
    await vi.dynamicImportSettled();
    expect(writeAuditUseCase.executeWriteAuditEvent).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    await vi.dynamicImportSettled();

    expect(writeAuditUseCase.executeWriteAuditEvent).toHaveBeenCalledTimes(1);
    expect(writeAuditUseCase.executeWriteAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: testUserId,
        action: 'PATIENT_MODIFIED',
        entityType: 'patient',
        entityId: 'R1',
        details: {
          patientName: 'John Doe',
          bedId: 'R1',
          changes: {
            pathology: { old: 'Neumonía', new: 'Neumonía leve' },
            status: { old: 'ESTABLE', new: 'GRAVE' },
          },
        },
        patientRut: '12.345.678-5',
        recordDate: '2024-12-28',
        authors: 'Author 1',
      })
    );
  });

  it('writes pending edits right away when the tab is hidden', async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useAudit(testUserId));

    act(() => {
      result.current.logDebouncedEvent(
        'PATIENT_MODIFIED',
        'patient',
        'R2',
        { patientName: 'Jane Doe', changes: { pathology: { old: 'Neumonía', new: 'Asma' } } },
        '11.111.111-1',
        '2024-12-28'
      );
    });
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await vi.dynamicImportSettled();
    visibility.mockRestore();

    expect(writeAuditUseCase.executeWriteAuditEvent).toHaveBeenCalledTimes(1);
  });

  it('should fetch logs via use case', async () => {
    const { result } = renderHook(() => useAudit(testUserId));

    await act(async () => {
      await result.current.fetchLogs(50);
    });

    expect(fetchAuditLogsUseCase.executeFetchAuditLogs).toHaveBeenCalledWith({ limit: 50 });
  });

  it('logs clinical document creation through the write use case', async () => {
    const { result } = renderHook(() => useAudit(testUserId));

    act(() => {
      result.current.logClinicalDocumentCreated(
        'doc-1',
        'epicrisis',
        'Epicrisis',
        '11.111.111-1',
        '2026-05-01'
      );
    });

    await waitFor(() => {
      expect(writeAuditUseCase.executeWriteAuditEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: testUserId,
          action: 'CLINICAL_DOCUMENT_CREATED',
          entityType: 'clinicalDocument',
          entityId: 'doc-1',
          details: {
            documentId: 'doc-1',
            templateId: 'epicrisis',
            documentTitle: 'Epicrisis',
          },
          patientRut: '11.111.111-1',
          recordDate: '2026-05-01',
        })
      );
    });
  });

  it('logs clinical document deletion through the write use case', async () => {
    const { result } = renderHook(() => useAudit(testUserId));

    act(() => {
      result.current.logClinicalDocumentDeleted(
        'doc-1',
        'epicrisis',
        'Epicrisis',
        '11.111.111-1',
        '2026-05-01'
      );
    });

    await waitFor(() => {
      expect(writeAuditUseCase.executeWriteAuditEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: testUserId,
          action: 'CLINICAL_DOCUMENT_DELETED',
          entityType: 'clinicalDocument',
          entityId: 'doc-1',
          details: {
            documentId: 'doc-1',
            templateId: 'epicrisis',
            documentTitle: 'Epicrisis',
          },
          patientRut: '11.111.111-1',
          recordDate: '2026-05-01',
        })
      );
    });
  });

  it('logs clinical document edits immediately but throttles repeats for 15 minutes', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-01T10:00:00.000Z'));
    const { result } = renderHook(() => useAudit(testUserId));

    act(() => {
      result.current.logClinicalDocumentEdited(
        'doc-1',
        'epicrisis',
        'Epicrisis',
        '11.111.111-1',
        '2026-05-01'
      );
    });
    await vi.dynamicImportSettled();

    expect(writeAuditUseCase.executeWriteAuditEvent).toHaveBeenCalledTimes(1);
    expect(writeAuditUseCase.executeWriteAuditEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({
        userId: testUserId,
        action: 'CLINICAL_DOCUMENT_EDITED',
        entityType: 'clinicalDocument',
        entityId: 'doc-1',
        details: {
          documentId: 'doc-1',
          templateId: 'epicrisis',
          documentTitle: 'Epicrisis',
        },
        patientRut: '11.111.111-1',
        recordDate: '2026-05-01',
      })
    );

    act(() => {
      vi.setSystemTime(new Date('2026-05-01T10:14:59.000Z'));
      result.current.logClinicalDocumentEdited(
        'doc-1',
        'epicrisis',
        'Epicrisis actualizada',
        '11.111.111-1',
        '2026-05-01'
      );
    });
    await vi.dynamicImportSettled();

    expect(writeAuditUseCase.executeWriteAuditEvent).toHaveBeenCalledTimes(1);

    act(() => {
      vi.setSystemTime(new Date('2026-05-01T10:15:00.000Z'));
      result.current.logClinicalDocumentEdited(
        'doc-1',
        'epicrisis',
        'Epicrisis actualizada',
        '11.111.111-1',
        '2026-05-01'
      );
    });
    await vi.dynamicImportSettled();

    expect(writeAuditUseCase.executeWriteAuditEvent).toHaveBeenCalledTimes(2);
  });

  it('counts one read per patient and screen inside the throttle window', async () => {
    const { result } = renderHook(() => useAudit('doctor@hospital.cl'));
    const writes = () => vi.mocked(writeAuditUseCase.executeWriteAuditEvent).mock.calls;
    // One read at a time, so each write settles before the next one starts.
    const read = async (trigger: () => void, expectedWrites: number) => {
      act(trigger);
      await vi.dynamicImportSettled();
      await waitFor(() => expect(writes()).toHaveLength(expectedWrites));
    };
    const viewCudyr = () =>
      result.current.logViewEvent(
        'VIEW_CUDYR',
        'dailyRecord',
        '2026-05-01',
        { view: 'cudyr' },
        undefined,
        '2026-05-01'
      );
    const viewPatient = (bedId: string, patientName: string, rut: string) => () =>
      result.current.logPatientView(bedId, patientName, rut, '2026-05-01');

    await read(viewCudyr, 1);
    await read(viewCudyr, 1);
    await read(viewPatient('R1', 'Paciente Uno', '11.111.111-1'), 2);
    await read(viewPatient('R1', 'Paciente Uno', '11.111.111-1'), 2);
    await read(viewPatient('R2', 'Paciente Dos', '22.222.222-2'), 3);
    // The newborn shares the mother's document but is another patient.
    await read(viewPatient('R2-crib', 'RN Dos', '22.222.222-2'), 4);

    expect(writes().map(([input]) => [input.action, input.patientRut])).toEqual([
      ['VIEW_CUDYR', undefined],
      ['PATIENT_VIEWED', '11.111.111-1'],
      ['PATIENT_VIEWED', '22.222.222-2'],
      ['PATIENT_VIEWED', '22.222.222-2'],
    ]);
  });
});
