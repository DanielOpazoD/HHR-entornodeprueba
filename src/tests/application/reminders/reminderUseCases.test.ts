import { afterEach, describe, expect, it, vi } from 'vitest';

describe('reminderUseCases module boundaries', () => {
  afterEach(() => {
    vi.doUnmock('@/features/reminders/services/ReminderImageService');
    vi.resetModules();
  });

  it('does not load Firebase Storage image support when importing non-image reminder use cases', async () => {
    let imageServiceLoaded = false;

    vi.doMock('@/features/reminders/services/ReminderImageService', () => {
      imageServiceLoaded = true;
      return {
        ReminderImageService: {
          uploadImage: vi.fn(),
          deleteImage: vi.fn(),
        },
      };
    });

    const { createReminderUseCases } =
      await import('@/features/reminders/application/reminderUseCases');

    type ReminderUseCasesOptions = NonNullable<Parameters<typeof createReminderUseCases>[0]>;

    createReminderUseCases({
      reminderRepository: {
        subscribe: vi.fn(),
        listWithResult: vi.fn(),
        createWithResult: vi.fn(),
        updateWithResult: vi.fn(),
        removeWithResult: vi.fn(),
      } as unknown as ReminderUseCasesOptions['reminderRepository'],
      reminderReadService: {
        getUserShiftReadState: vi.fn(),
        markAsReadWithResult: vi.fn(),
        buildReceipt: vi.fn(),
        getReadReceiptsWithResult: vi.fn(),
      } as unknown as ReminderUseCasesOptions['reminderReadService'],
    });

    expect(imageServiceLoaded).toBe(false);
  });

  it('propagates invalid_record from listReminders without collapsing it to unknown', async () => {
    const { createReminderUseCases } =
      await import('@/features/reminders/application/reminderUseCases');
    type ReminderUseCasesOptions = NonNullable<Parameters<typeof createReminderUseCases>[0]>;

    const useCases = createReminderUseCases({
      reminderRepository: {
        subscribe: vi.fn(),
        listWithResult: vi.fn().mockResolvedValue({
          status: 'invalid_record',
          error: new Error('formato inválido'),
          reminders: [],
        }),
        createWithResult: vi.fn(),
        updateWithResult: vi.fn(),
        removeWithResult: vi.fn(),
      } as unknown as ReminderUseCasesOptions['reminderRepository'],
      reminderReadService: {
        getUserShiftReadState: vi.fn(),
        markAsReadWithResult: vi.fn(),
        buildReceipt: vi.fn(),
        getReadReceiptsWithResult: vi.fn(),
      } as unknown as ReminderUseCasesOptions['reminderReadService'],
    });

    const outcome = await useCases.listReminders();
    expect(outcome.status).toBe('degraded');
    expect(outcome.reason).toBe('invalid_record');
  });
});
