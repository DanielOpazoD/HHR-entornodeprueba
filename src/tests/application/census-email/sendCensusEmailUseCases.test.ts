import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  resolveSendCensusConfirmation,
  executeSendCensusEmail,
} from '@/features/census/email/use-cases/sendCensusEmailUseCases';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { DataFactory } from '@/tests/factories/DataFactory';
import { CensusMonthUnavailableError } from '@/services/storage/firestore/firestoreRecordQueries';

const buildCensusMasterBinaryMock = vi.fn().mockResolvedValue(new Uint8Array());

vi.mock('@/services/exporters/censusMasterWorkbook', () => ({
  buildCensusMasterBinary: (...args: unknown[]) => buildCensusMasterBinaryMock(...args),
}));

describe('sendCensusEmailUseCases', () => {
  const record: DailyRecord = {
    date: '2026-03-06',
    beds: {},
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '2026-03-06T10:00:00.000Z',
    activeExtraBeds: [],
    nursesDayShift: [],
    nursesNightShift: [],
  };

  const history = [1, 2, 3, 4, 5].map(d => ({ ...record, date: '2026-03-0' + d }));
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('builds the confirmation text using the resolved recipients', () => {
    const message = resolveSendCensusConfirmation({
      currentDateString: '2026-03-06',
      recipients: ['a@test.com'],
      testModeEnabled: false,
      testRecipient: '',
      isAdminUser: true,
    });

    expect(message).toEqual({ ok: true, message: expect.stringContaining('a@test.com') });
  });

  it('returns validation failure when trying to send without record', async () => {
    const result = await executeSendCensusEmail({
      record: null,
      currentDateString: '2026-03-06',
      nurseSignature: 'Nurse',
      selectedYear: 2026,
      selectedMonth: 2,
      selectedDay: 6,
      recipients: ['a@test.com'],
      message: 'test',
      testModeEnabled: false,
      testRecipient: '',
      isAdminUser: true,
    });

    expect(result.status).toBe('failed');
  });

  it('sends the census email as an Excel-only delivery', async () => {
    const initializeDay = vi.fn().mockResolvedValue(undefined);
    const getMonthRecords = vi.fn().mockResolvedValue([...history, record]);
    const sendEmailWithResult = vi.fn().mockResolvedValue({
      data: Date.parse('2026-03-06T19:42:00Z'),
      status: 'success',
      issues: [],
    });
    const uploadBackupWithResult = vi.fn().mockResolvedValue({
      status: 'success',
      issues: [],
    });

    const result = await executeSendCensusEmail(
      {
        record,
        currentDateString: '2026-03-06',
        nurseSignature: 'Nurse',
        selectedYear: 2026,
        selectedMonth: 2,
        selectedDay: 6,
        recipients: ['a@test.com'],
        message: 'test',
        testModeEnabled: false,
        testRecipient: '',
        isAdminUser: true,
      },
      {
        dailyRecordReadPort: {
          initializeDay,
          getMonthRecords,
        },
        censusEmailDeliveryPort: {
          sendEmailWithResult,
          uploadBackupWithResult,
        } as never,
      }
    );

    expect(result.status).toBe('success');
    expect(sendEmailWithResult).toHaveBeenCalledWith(
      expect.objectContaining({
        recipients: ['a@test.com'],
        body: 'test',
      })
    );
    expect(
      buildCensusMasterBinaryMock.mock.calls[0][1].sheetDescriptors.at(-1).snapshotLabel
    ).toMatch(/:42$/);
    expect(uploadBackupWithResult).toHaveBeenCalledTimes(1);
  });

  const upcRecord = (completed: boolean): DailyRecord => ({
    ...record,
    beds: {
      R1: DataFactory.createMockPatient('R1', {
        patientName: 'Paciente sintético',
        upcChecklist: completed
          ? {
              uciCriteria: [],
              utiCriteria: [],
              classification: null,
              evaluatedForDate: record.date,
              evaluatedBedId: 'R1',
              evaluatedAt: '2026-03-06T10:00:00Z',
              evaluatedBy: { uid: 'test', displayName: 'Cuenta de prueba' },
              responsibleNurse: { name: 'Enfermera de prueba', source: 'assigned' },
            }
          : undefined,
      }),
    },
  });
  const sendInput = (current: DailyRecord) => ({
    record: current,
    currentDateString: record.date,
    nurseSignature: 'Enfermera',
    selectedYear: 2026,
    selectedMonth: 2,
    selectedDay: 6,
    recipients: ['a@test.com'],
    message: 'test',
    testModeEnabled: false,
    testRecipient: 'test@test.com',
    isAdminUser: true,
  });
  const dependencies = (month: DailyRecord[] = []) => ({
    dailyRecordReadPort: {
      initializeDay: vi.fn().mockResolvedValue(undefined),
      getMonthRecords: vi.fn().mockResolvedValue(month),
    },
    censusEmailDeliveryPort: {
      sendEmail: vi.fn(),
      uploadBackup: vi.fn(),
      sendEmailWithResult: vi.fn().mockResolvedValue({ status: 'success', issues: [] }),
      uploadBackupWithResult: vi.fn().mockResolvedValue({ status: 'success', issues: [] }),
    },
  });

  it('does not send a partial census when the month cannot be read from the server', async () => {
    const ports = dependencies();
    ports.dailyRecordReadPort.getMonthRecords.mockRejectedValueOnce(
      new CensusMonthUnavailableError(2026, 2, new Error('offline'))
    );

    const result = await executeSendCensusEmail(sendInput(upcRecord(true)), ports);

    expect(result.status).toBe('failed');
    expect(result.issues[0].message).toContain('No se pudieron leer los registros de 03-2026');
    expect(buildCensusMasterBinaryMock).not.toHaveBeenCalled();
    expect(ports.censusEmailDeliveryPort.sendEmailWithResult).not.toHaveBeenCalled();
    expect(ports.censusEmailDeliveryPort.uploadBackupWithResult).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'blocks before side effects, including test mode %s',
    async testModeEnabled => {
      const ports = dependencies();
      const result = await executeSendCensusEmail(
        { ...sendInput(upcRecord(false)), testModeEnabled },
        ports
      );
      expect(result.status).toBe('failed');
      expect(result.issues[0].message).toContain('UPC');
      expect(ports.dailyRecordReadPort.initializeDay).not.toHaveBeenCalled();
      expect(ports.censusEmailDeliveryPort.sendEmailWithResult).not.toHaveBeenCalled();
      expect(buildCensusMasterBinaryMock).not.toHaveBeenCalled();
    }
  );
  it('also blocks when the actual attachment day has a pending review', async () => {
    const ports = dependencies([...history, upcRecord(false)]);
    const result = await executeSendCensusEmail(sendInput(upcRecord(true)), ports);
    expect(result.status).toBe('failed');
    expect(result.issues[0].message).toContain('R1');
    expect(ports.censusEmailDeliveryPort.sendEmailWithResult).not.toHaveBeenCalled();
    expect(ports.censusEmailDeliveryPort.uploadBackupWithResult).not.toHaveBeenCalled();
  });
  it('permits a reviewed No UPC day without retroactively blocking older monthly sheets', async () => {
    const ports = dependencies([
      ...history.slice(0, 4),
      { ...upcRecord(false), date: '2026-03-05' },
      upcRecord(true),
    ]);
    const result = await executeSendCensusEmail(sendInput(upcRecord(true)), ports);
    expect(result.status).toBe('success');
    expect(ports.censusEmailDeliveryPort.sendEmailWithResult).toHaveBeenCalledTimes(1);
  });

  describe('month preparation', () => {
    const input: Parameters<typeof executeSendCensusEmail>[0] = {
      record,
      currentDateString: '2026-03-06',
      nurseSignature: 'Nurse',
      selectedYear: 2026,
      selectedMonth: 2,
      selectedDay: 6,
      recipients: ['a@test.com'],
      message: 'test',
      testModeEnabled: false,
      testRecipient: '',
      isAdminUser: true,
    };
    const day = (date: string): DailyRecord => ({
      ...record,
      date,
      lastUpdated: `${date}T10:00:00Z`,
    });
    const delivery = () => ({
      sendEmailWithResult: vi.fn().mockResolvedValue({ status: 'success', issues: [] }),
      uploadBackupWithResult: vi.fn().mockResolvedValue({ status: 'success', issues: [] }),
    });
    const month = ['01', '02', '03', '04', '05', '06'].map(d => day(`2026-03-${d}`));

    it('does not replace missing official sheets with the UI copy after re-reading', async () => {
      const ports = dependencies(month.slice(0, 5));
      const result = await executeSendCensusEmail(input, ports);
      expect(result.status).toBe('failed');
      expect(result.issues[0].message).toContain('06-03-2026');
      expect(ports.censusEmailDeliveryPort.sendEmailWithResult).not.toHaveBeenCalled();
    });
    it.each(['read', 'accepted'])('stops after a session change during %s', async stage => {
      const ports = dependencies(month);
      const port = ports.censusEmailDeliveryPort;
      if (stage === 'read')
        ports.dailyRecordReadPort.getMonthRecords.mockImplementationOnce(async () => {
          setSessionGeneration('new', 'test');
          return month.slice(0, 4);
        });
      else
        port.sendEmailWithResult.mockImplementationOnce(async () => {
          setSessionGeneration('new', 'test');
          return { status: 'success', issues: [] };
        });
      try {
        const result = await executeSendCensusEmail(input, ports);
        expect(result.status).toBe(stage === 'read' ? 'failed' : 'partial');
        expect(ports.dailyRecordReadPort.initializeDay).not.toHaveBeenCalled();
        expect(port.sendEmailWithResult).toHaveBeenCalledTimes(stage === 'read' ? 0 : 1);
        expect(port.uploadBackupWithResult).not.toHaveBeenCalled();
      } finally {
        setSessionGeneration(null);
      }
    });
    it('reads seven records from a 31-day month to send the same seven days', async () => {
      const fullMonth = Array.from({ length: 31 }, (_, index) =>
        day('2026-03-' + String(index + 1).padStart(2, '0'))
      );
      const through = '2026-03-07';
      const initializeDay = vi.fn();
      const getMonthRecords = vi.fn(async (_year: number, _month: number, cutoff?: string) =>
        cutoff ? fullMonth.filter(record => record.date <= cutoff) : fullMonth
      );
      const port = delivery();

      const result = await executeSendCensusEmail(
        { ...input, selectedDay: 7, currentDateString: through, record: day(through) },
        {
          dailyRecordReadPort: { initializeDay, getMonthRecords },
          censusEmailDeliveryPort: port as never,
        }
      );

      expect(result.status).toBe('success');
      expect(initializeDay).not.toHaveBeenCalled();
      expect(getMonthRecords).toHaveBeenCalledExactlyOnceWith(2026, 2, through);
      expect(port.sendEmailWithResult).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          date: through,
          recipients: ['a@test.com'],
        })
      );
      expect(port.sendEmailWithResult.mock.calls[0]?.[0]).not.toHaveProperty('records');
      expect(port.sendEmailWithResult.mock.calls[0]?.[0]).not.toHaveProperty('sheetDescriptors');
      expect(buildCensusMasterBinaryMock).toHaveBeenCalledWith(
        fullMonth.slice(0, 7),
        expect.anything()
      );
    });

    it('initializes only the missing days, in order, then sends and backs up the re-read month', async () => {
      const initializeDay = vi.fn().mockResolvedValue(undefined);
      const withGaps = month.filter(r => r.date !== '2026-03-03' && r.date !== '2026-03-04');
      const getMonthRecords = vi.fn().mockResolvedValueOnce(withGaps).mockResolvedValueOnce(month);
      const port = delivery();

      await executeSendCensusEmail(input, {
        dailyRecordReadPort: { initializeDay, getMonthRecords },
        censusEmailDeliveryPort: port as never,
      });

      expect(initializeDay.mock.calls).toEqual([
        ['2026-03-03', '2026-03-02', { requireConfirmedAbsence: true }],
        ['2026-03-04', '2026-03-03', { requireConfirmedAbsence: true }],
      ]);
      expect(getMonthRecords.mock.calls).toEqual([
        [2026, 2, '2026-03-06'],
        [2026, 2, '2026-03-06'],
      ]);
      expect(port.sendEmailWithResult).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ date: '2026-03-06' })
      );
      const backedUpRecords = buildCensusMasterBinaryMock.mock.calls[0]?.[0] as DailyRecord[];
      expect(backedUpRecords.map(r => r.date)).toContain('2026-03-04');
    });

    it('creates no day and sends nothing when the month cannot be read', async () => {
      const initializeDay = vi.fn();
      const getMonthRecords = vi
        .fn()
        .mockRejectedValue(new CensusMonthUnavailableError(2026, 2, new Error('offline')));
      const port = delivery();

      const result = await executeSendCensusEmail(input, {
        dailyRecordReadPort: { initializeDay, getMonthRecords },
        censusEmailDeliveryPort: port as never,
      });

      expect(result.status).toBe('failed');
      expect(initializeDay).not.toHaveBeenCalled();
      expect(port.sendEmailWithResult).not.toHaveBeenCalled();
      expect(port.uploadBackupWithResult).not.toHaveBeenCalled();
    });
  });
});
