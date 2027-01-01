import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shouldAlertOperationalTelemetry } from '@/shared/observability/operationalTelemetryIngestPolicy';
import {
  clearOperationalTelemetryEvents,
  getOperationalTelemetryEvents,
} from '@/services/observability/operationalTelemetryRecorder';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';

const mocks = vi.hoisted(() => ({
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
  const event = getOperationalTelemetryEvents().find(
    entry => entry.operation === 'subscribe_reminders'
  );
  expect(event).toBeDefined();
  return { status: event!.status as 'failed' | 'degraded', onError };
};

describe('reminder listener alerts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setSessionGeneration('test-reminders', 'user:test');
    clearOperationalTelemetryEvents();
  });
  afterEach(() => {
    setSessionGeneration(null);
  });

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
