// @vitest-environment jsdom
import * as auditUtilsModule from '@/services/admin/utils/auditUtils';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, expect, it, vi, afterEach } from 'vitest';
import {
  defaultDailyRecordReadPort,
  defaultDailyRecordWritePort,
} from '@/application/ports/dailyRecordPort';
import { RepositoryProvider, createRepositoryContainer } from '@/context/RepositoryContext';
import { usePersistence } from '@/hooks/usePersistence';
import { buildMockDailyRecordRepository } from '@/tests/factories/dailyRecordRepositoryMock';
import { recordOperationalOutcome } from '@/services/observability/operationalTelemetryOutcomeRecorder';
import { recordOperationalTelemetry } from '@/services/observability/operationalTelemetryRecorder';
import { createTestUIValue, createUIWrapper } from '@/tests/support/uiTestContext';

const mocks = vi.hoisted(() => ({
  repository: {
    getForDateWithMeta: vi.fn(),
    initializeDay: vi.fn(),
    delete: vi.fn(),
  },
  audit: vi.fn(),
  notify: vi.fn(),
}));
let auditEmailSpy: ReturnType<typeof vi.spyOn> | undefined;
beforeEach(() => {
  auditEmailSpy = vi
    .spyOn(auditUtilsModule, 'getCurrentUserEmail')
    .mockImplementation(
      (() => 'reviewer@example.test') as typeof auditUtilsModule.getCurrentUserEmail
    );
});
afterEach(() => {
  auditEmailSpy?.mockRestore();
});

vi.mock('@/application/audit/writeAuditEventUseCaseLoader', () => ({
  loadExecuteWriteAuditEvent: async () => mocks.audit,
}));
vi.mock('@/services/observability/operationalTelemetryOutcomeRecorder', () => ({
  recordOperationalOutcome: vi.fn(),
}));
vi.mock('@/services/observability/operationalTelemetryRecorder', () => ({
  recordOperationalTelemetry: vi.fn(),
}));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.repository.getForDateWithMeta.mockResolvedValue({
    record: { date: '2026-07-16', beds: {} },
    compatibilityIntensity: 'none',
    migrationRulesApplied: [],
  });
  mocks.repository.initializeDay.mockResolvedValue({ date: '2026-07-17', beds: {} });
  mocks.audit.mockResolvedValue({ status: 'success', data: null, issues: [] });
});
const repositories = createRepositoryContainer({
  dailyRecord: { ...buildMockDailyRecordRepository(), ...mocks.repository },
});
const UIWrapper = createUIWrapper(
  createTestUIValue({ success: mocks.notify, warning: mocks.notify, error: mocks.notify })
);
const wrapper = ({ children }: { children: ReactNode }) => (
  <UIWrapper>
    <RepositoryProvider value={repositories}>{children}</RepositoryProvider>
  </UIWrapper>
);
const setup = () =>
  renderHook(
    () =>
      usePersistence({
        currentDateString: '2026-07-17',
        setRecord: vi.fn(),
      }),
    { wrapper }
  );

it.each(['2026-07-16', '2026-07-15'])(
  'uses only the injected repository when copying %s',
  async source => {
    const { result } = setup();
    let created = false;
    await act(async () => {
      created = await result.current.createDay(source);
    });
    expect(created).toBe(true);
    // One remote read of the source day: it admits the server's day and returns it.
    expect(mocks.repository.getForDateWithMeta).toHaveBeenCalledTimes(1);
    expect(mocks.repository.getForDateWithMeta).toHaveBeenCalledWith(source, true);
    expect(mocks.repository.initializeDay).toHaveBeenCalledWith('2026-07-17', source);
    expect(defaultDailyRecordReadPort.getForDateWithMeta).not.toHaveBeenCalled();
  }
);
it('deletes through the injected repository only after successful audit', async () => {
  const { result } = setup();
  await act(async () => {
    await result.current.resetDay();
  });
  expect(mocks.repository.delete).toHaveBeenCalledWith('2026-07-17');
  expect(mocks.audit.mock.invocationCallOrder[0]).toBeLessThan(
    mocks.repository.delete.mock.invocationCallOrder[0]
  );
  expect(defaultDailyRecordWritePort.delete).not.toHaveBeenCalled();
});
it('keeps the audit failure closed for the injected repository', async () => {
  mocks.audit.mockResolvedValue({ status: 'failed', issues: [] });
  const { result } = setup();
  await act(async () => {
    await result.current.resetDay();
  });
  expect(mocks.repository.delete).not.toHaveBeenCalled();
  expect(defaultDailyRecordWritePort.delete).not.toHaveBeenCalled();
});

it('emits only one failed operational telemetry event when day initialization fails', async () => {
  mocks.repository.initializeDay.mockRejectedValueOnce(
    Object.assign(new Error('disk full'), { name: 'QuotaExceededError' })
  );
  const { result } = setup();
  let created = true;
  await act(async () => {
    created = await result.current.createDay('2026-07-16');
  });

  expect(created).toBe(false);
  expect(recordOperationalOutcome).not.toHaveBeenCalled();
  expect(recordOperationalTelemetry).toHaveBeenCalledTimes(1);
  expect(recordOperationalTelemetry).toHaveBeenCalledWith(
    expect.objectContaining({
      category: 'create_day',
      status: 'failed',
      operation: 'initialize_daily_record',
      date: '2026-07-17',
    })
  );
});
