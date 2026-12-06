import { beforeEach, describe, expect, it, vi } from 'vitest';
import { shouldAlertOperationalTelemetry } from '@/shared/observability/operationalTelemetryIngestPolicy';

const mocks = vi.hoisted(() => ({
  recordEvent: vi.fn(),
  onSnapshot: vi.fn(),
}));

vi.mock('firebase/firestore', async importOriginal => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  onSnapshot: mocks.onSnapshot,
  orderBy: vi.fn(),
  query: vi.fn(),
}));
vi.mock('@/features/reminders/services/reminderShared', async importOriginal => ({
  ...(await importOriginal<typeof import('@/features/reminders/services/reminderShared')>()),
  getRemindersCollectionRef: vi.fn(),
}));
vi.mock('@/features/reminders/services/reminderObservability', () => ({
  reminderObservability: {
    logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
    recordEvent: mocks.recordEvent,
  },
}));

const failSubscription = async (error: unknown) => {
  const { ReminderRepository } = await import('@/features/reminders/services/ReminderRepository');
  mocks.onSnapshot.mockImplementation((_query, optionsOrNext, nextOrFail, maybeFail) => {
    const onError = typeof optionsOrNext === 'function' ? nextOrFail : maybeFail;
    onError(error);
    return vi.fn();
  });
  const callback = vi.fn();
  const onError = vi.fn();
  ReminderRepository.subscribe(callback, { onError });
  return { status: mocks.recordEvent.mock.calls[0][1] as 'failed' | 'degraded', onError };
};

describe('reminder listener alerts', () => {
  beforeEach(() => vi.clearAllMocks());

  it('mails nobody when the listener ends because the session lost its permission', async () => {
    const { status, onError } = await failSubscription({ code: 'permission-denied' });
    expect(shouldAlertOperationalTelemetry({ status, operation: 'subscribe_reminders' })).toBe(
      false
    );
    expect(onError).toHaveBeenCalledWith(expect.anything(), 'permission_denied');
  });

  it('keeps an unavailable read silent while exposing the error to its consumer', async () => {
    const { status, onError } = await failSubscription(new Error('sintético'));
    expect(shouldAlertOperationalTelemetry({ status, operation: 'subscribe_reminders' })).toBe(
      false
    );
    expect(onError).toHaveBeenCalledWith(expect.anything(), 'unknown');
  });
});
