import { describe, expect, it, vi } from 'vitest';
import {
  executeReminderAdminSave,
  type ReminderAdminSaveContext,
  type ReminderAdminSaveSubmission,
} from '@/features/reminders/controllers/reminderAdminSaveController';
import type { Reminder } from '@/types/reminders';

const NOW = '2026-05-03T12:00:00.000Z';

const validDraft: ReminderAdminSaveSubmission['draft'] = {
  title: 'Capacitación obligatoria',
  message: 'Cumplir antes del viernes.',
  type: 'info',
  targetRoles: ['nurse_hospital'],
  targetShifts: ['day'],
  startDate: '2026-05-03',
  endDate: '2026-05-10',
  priority: 2,
  isActive: true,
};

const successOutcome = <T>(data: T) => ({
  status: 'success' as const,
  data,
  issues: [] as never[],
});

const successVoid = () => successOutcome(null);

const failedOutcome = (userSafeMessage: string, kind: 'permission' | 'unknown' = 'unknown') => ({
  status: 'failed' as const,
  data: null,
  issues: [{ kind, message: userSafeMessage }],
  userSafeMessage,
});

const buildContext = (
  overrides: Partial<ReminderAdminSaveContext> = {}
): ReminderAdminSaveContext => ({
  reminderId: 'reminder-1',
  formReminder: null,
  currentUser: { uid: 'uid-1', displayName: 'Jefa de Servicio', email: 'jefatura@hospital.cl' },
  useCases: {
    createReminder: vi.fn(async () => successVoid()),
    deleteReminderImage: vi.fn(async () => successVoid()),
    uploadReminderImage: vi.fn(async () =>
      successOutcome({ imageUrl: 'https://cdn/img.png', imagePath: 'reminders/reminder-1.png' })
    ),
    updateReminder: vi.fn(async () => successVoid()),
  },
  now: NOW,
  ...overrides,
});

const buildSubmission = (
  overrides: Partial<ReminderAdminSaveSubmission> = {}
): ReminderAdminSaveSubmission => ({
  draft: validDraft,
  imageFile: null,
  removeImage: false,
  ...overrides,
});

const fakeImageFile = () => new File(['data'], 'img.png', { type: 'image/png' });

describe('executeReminderAdminSave', () => {
  it('rejects with kind=invalid when the draft fails domain validation', async () => {
    const context = buildContext();
    const outcome = await executeReminderAdminSave(
      buildSubmission({ draft: { ...validDraft, title: '' } }),
      context
    );

    expect(outcome).toMatchObject({ kind: 'invalid' });
    expect(context.useCases.createReminder).not.toHaveBeenCalled();
  });

  it('returns saved_without_image on the happy path with no image', async () => {
    const context = buildContext();
    const outcome = await executeReminderAdminSave(buildSubmission(), context);

    expect(outcome).toEqual({ kind: 'saved', imageOutcome: 'saved_without_image', warnings: [] });
    expect(context.useCases.createReminder).toHaveBeenCalledTimes(1);
    expect(context.useCases.uploadReminderImage).not.toHaveBeenCalled();
  });

  it('returns failed_with_message when createReminder rejects, never touching image use cases', async () => {
    const context = buildContext({
      useCases: {
        createReminder: vi.fn(async () => failedOutcome('Sin permisos para crear avisos.')),
        deleteReminderImage: vi.fn(async () => successVoid()),
        uploadReminderImage: vi.fn(async () => successOutcome({ imageUrl: '', imagePath: '' })),
        updateReminder: vi.fn(async () => successVoid()),
      },
    });

    const outcome = await executeReminderAdminSave(
      buildSubmission({ imageFile: fakeImageFile() }),
      context
    );

    expect(outcome).toEqual({
      kind: 'failed_with_message',
      message: 'Sin permisos para crear avisos.',
    });
    expect(context.useCases.deleteReminderImage).not.toHaveBeenCalled();
    expect(context.useCases.uploadReminderImage).not.toHaveBeenCalled();
    expect(context.useCases.updateReminder).not.toHaveBeenCalled();
  });

  it('uploads the new image and updates the reminder with the resolved imageUrl/imagePath', async () => {
    const context = buildContext();
    const outcome = await executeReminderAdminSave(
      buildSubmission({ imageFile: fakeImageFile() }),
      context
    );

    expect(outcome).toEqual({ kind: 'saved', imageOutcome: 'saved_with_image', warnings: [] });
    expect(context.useCases.uploadReminderImage).toHaveBeenCalledWith({
      reminderId: 'reminder-1',
      file: expect.any(File),
    });
    expect(context.useCases.updateReminder).toHaveBeenCalledWith(
      'reminder-1',
      expect.objectContaining({
        imageUrl: 'https://cdn/img.png',
        imagePath: 'reminders/reminder-1.png',
      })
    );
  });

  it('returns permission_denied_image_upload with a warning when uploadReminderImage fails', async () => {
    const context = buildContext({
      useCases: {
        createReminder: vi.fn(async () => successVoid()),
        deleteReminderImage: vi.fn(async () => successVoid()),
        uploadReminderImage: vi.fn(async () => failedOutcome('Sin permiso para subir imágenes.')),
        updateReminder: vi.fn(async () => successVoid()),
      },
    });

    const outcome = await executeReminderAdminSave(
      buildSubmission({ imageFile: fakeImageFile() }),
      context
    );

    expect(outcome).toEqual({
      kind: 'saved',
      imageOutcome: 'permission_denied_image_upload',
      warnings: ['Sin permiso para subir imágenes.'],
    });
    expect(context.useCases.updateReminder).not.toHaveBeenCalled();
  });

  it('deletes the previous image when removeImage is true and an image existed', async () => {
    const previous: Reminder = {
      id: 'reminder-1',
      title: 'Previo',
      message: 'previo',
      type: 'info',
      targetRoles: ['nurse_hospital'],
      targetShifts: ['day'],
      startDate: '2026-05-01',
      endDate: '2026-05-10',
      priority: 1,
      isActive: true,
      createdBy: 'uid-1',
      createdByName: 'Jefatura',
      createdAt: NOW,
      updatedAt: NOW,
      imageUrl: 'https://cdn/old.png',
      imagePath: 'reminders/old.png',
    };

    const context = buildContext({ formReminder: previous });
    const outcome = await executeReminderAdminSave(buildSubmission({ removeImage: true }), context);

    expect(outcome).toEqual({ kind: 'saved', imageOutcome: 'saved_without_image', warnings: [] });
    expect(context.useCases.deleteReminderImage).toHaveBeenCalledWith('reminders/old.png');
  });

  it('collects a warning (does not fail) when previous image deletion is rejected', async () => {
    const previous: Reminder = {
      id: 'reminder-1',
      title: 'Previo',
      message: 'previo',
      type: 'info',
      targetRoles: ['nurse_hospital'],
      targetShifts: ['day'],
      startDate: '2026-05-01',
      endDate: '2026-05-10',
      priority: 1,
      isActive: true,
      createdBy: 'uid-1',
      createdByName: 'Jefatura',
      createdAt: NOW,
      updatedAt: NOW,
      imageUrl: 'https://cdn/old.png',
      imagePath: 'reminders/old.png',
    };

    const context = buildContext({
      formReminder: previous,
      useCases: {
        createReminder: vi.fn(async () => successVoid()),
        deleteReminderImage: vi.fn(async () =>
          failedOutcome('Sin permiso para borrar la imagen antigua.', 'permission')
        ),
        uploadReminderImage: vi.fn(async () =>
          successOutcome({ imageUrl: 'https://cdn/new.png', imagePath: 'reminders/new.png' })
        ),
        updateReminder: vi.fn(async () => successVoid()),
      },
    });

    const outcome = await executeReminderAdminSave(
      buildSubmission({ removeImage: true, imageFile: fakeImageFile() }),
      context
    );

    expect(outcome.kind).toBe('saved');
    if (outcome.kind === 'saved') {
      expect(outcome.imageOutcome).toBe('saved_with_image');
      expect(outcome.warnings).toContain('Sin permiso para borrar la imagen antigua.');
    }
  });

  it('returns failed_with_message when updateReminder rejects after a successful upload', async () => {
    const context = buildContext({
      useCases: {
        createReminder: vi.fn(async () => successVoid()),
        deleteReminderImage: vi.fn(async () => successVoid()),
        uploadReminderImage: vi.fn(async () =>
          successOutcome({ imageUrl: 'https://cdn/new.png', imagePath: 'reminders/new.png' })
        ),
        updateReminder: vi.fn(async () => failedOutcome('Update rechazado')),
      },
    });

    const outcome = await executeReminderAdminSave(
      buildSubmission({ imageFile: fakeImageFile() }),
      context
    );

    expect(outcome).toEqual({
      kind: 'failed_with_message',
      message: 'Update rechazado',
    });
  });

  it('falls back to "system" / "Jefatura" for the createdBy identity when no current user is available', async () => {
    const createReminder = vi.fn(async (_input: Reminder) => successVoid());
    const context = buildContext({
      currentUser: null,
      useCases: {
        createReminder,
        deleteReminderImage: vi.fn(async () => successVoid()),
        uploadReminderImage: vi.fn(async () => successOutcome({ imageUrl: '', imagePath: '' })),
        updateReminder: vi.fn(async () => successVoid()),
      },
    });

    await executeReminderAdminSave(buildSubmission(), context);

    expect(createReminder).toHaveBeenCalledTimes(1);
    const persisted = createReminder.mock.calls[0][0];
    expect(persisted.createdBy).toBe('system');
    expect(persisted.createdByName).toBe('Jefatura');
  });
});

describe('executeReminderAdminSave con pestañas adicionales', () => {
  const tabFile = (name = 'afiche.png') => new File(['data'], name, { type: 'image/png' });

  const previousWithTabs: Reminder = {
    id: 'reminder-1',
    title: 'Protocolo sintético',
    message: 'Contenido principal',
    type: 'info',
    targetRoles: ['nurse_hospital'],
    targetShifts: ['day'],
    startDate: '2026-05-01',
    endDate: '9999-12-31',
    priority: 1,
    isActive: true,
    createdBy: 'uid-1',
    createdByName: 'Jefatura',
    createdAt: NOW,
    updatedAt: NOW,
    mainTabLabel: 'Resumen',
    tabs: [
      {
        id: 't-a',
        title: 'Afiche',
        message: '',
        imageUrl: 'https://cdn/tab-a-old.png',
        imagePath: 'reminders/hhr/reminder-1/tab-t-a-old.png',
      },
      {
        id: 't-b',
        title: 'Flujograma',
        message: 'Ver imagen',
        imageUrl: 'https://cdn/tab-b-old.png',
        imagePath: 'reminders/hhr/reminder-1/tab-t-b-old.png',
      },
    ],
  };

  const buildTabUploadContext = (overrides: Partial<ReminderAdminSaveContext> = {}) => {
    const createReminder = vi.fn(async (_input: Reminder) => successVoid());
    const updateReminder = vi.fn(async (_id: string, _patch: Partial<Reminder>) => successVoid());
    const deleteReminderImage = vi.fn(async (_path?: string) => successVoid());
    const uploadReminderImage = vi.fn(async ({ file }: { reminderId: string; file: File }) =>
      successOutcome({
        imageUrl: `https://cdn/${file.name}`,
        imagePath: `reminders/hhr/reminder-1/${file.name}`,
      })
    );
    const context = buildContext({
      useCases: { createReminder, deleteReminderImage, uploadReminderImage, updateReminder },
      ...overrides,
    });
    return { context, createReminder, updateReminder, deleteReminderImage, uploadReminderImage };
  };

  it('no escribe claves de pestañas cuando el aviso es simple', async () => {
    const { context, createReminder } = buildTabUploadContext();

    await executeReminderAdminSave(
      buildSubmission({ draft: { ...validDraft, tabs: [] } }),
      context
    );

    const persisted = createReminder.mock.calls[0][0];
    expect('tabs' in persisted).toBe(false);
    expect('mainTabLabel' in persisted).toBe(false);
  });

  it('rechaza una pestaña sin mensaje ni imagen antes de guardar', async () => {
    const { context, createReminder } = buildTabUploadContext();

    const outcome = await executeReminderAdminSave(
      buildSubmission({
        draft: { ...validDraft, tabs: [{ id: 't-a', title: 'Vacía', message: '' }] },
      }),
      context
    );

    expect(outcome).toEqual({
      kind: 'invalid',
      message: 'La pestaña 2 necesita un mensaje o una imagen.',
    });
    expect(createReminder).not.toHaveBeenCalled();
  });

  it('sube la imagen de cada pestaña con nombre propio y actualiza tabs', async () => {
    const { context, createReminder, updateReminder, uploadReminderImage, deleteReminderImage } =
      buildTabUploadContext();

    const outcome = await executeReminderAdminSave(
      buildSubmission({
        draft: {
          ...validDraft,
          mainTabLabel: 'Resumen',
          tabs: [
            { id: 't-a', title: 'Afiche', message: '' },
            { id: 't-b', title: 'Flujograma', message: 'Ver imagen' },
            { id: 't-c', title: 'Sólo texto', message: 'Sin imagen' },
          ],
        },
        // Mismo nombre de archivo que la imagen principal y entre pestañas.
        imageFile: tabFile('afiche.png'),
        tabImages: {
          't-a': { imageFile: tabFile('afiche.png') },
          't-b': { imageFile: tabFile('afiche.png') },
        },
      }),
      context
    );

    expect(outcome).toEqual({ kind: 'saved', imageOutcome: 'saved_with_image', warnings: [] });

    const persisted = createReminder.mock.calls[0][0];
    expect(persisted.mainTabLabel).toBe('Resumen');
    expect(persisted.tabs).toEqual([
      { id: 't-a', title: 'Afiche', message: '' },
      { id: 't-b', title: 'Flujograma', message: 'Ver imagen' },
      { id: 't-c', title: 'Sólo texto', message: 'Sin imagen' },
    ]);

    const uploadedNames = uploadReminderImage.mock.calls.map(([input]) => input.file.name);
    expect(uploadedNames).toEqual(['afiche.png', 'tab-t-a-afiche.png', 'tab-t-b-afiche.png']);
    expect(new Set(uploadedNames).size).toBe(3);

    expect(updateReminder).toHaveBeenCalledTimes(1);
    expect(updateReminder).toHaveBeenCalledWith(
      'reminder-1',
      expect.objectContaining({
        imageUrl: 'https://cdn/afiche.png',
        imagePath: 'reminders/hhr/reminder-1/afiche.png',
        tabs: [
          {
            id: 't-a',
            title: 'Afiche',
            message: '',
            imageUrl: 'https://cdn/tab-t-a-afiche.png',
            imagePath: 'reminders/hhr/reminder-1/tab-t-a-afiche.png',
          },
          {
            id: 't-b',
            title: 'Flujograma',
            message: 'Ver imagen',
            imageUrl: 'https://cdn/tab-t-b-afiche.png',
            imagePath: 'reminders/hhr/reminder-1/tab-t-b-afiche.png',
          },
          { id: 't-c', title: 'Sólo texto', message: 'Sin imagen' },
        ],
      })
    );
    expect(deleteReminderImage).not.toHaveBeenCalled();
  });

  it('conserva las imágenes guardadas cuando sólo cambia el texto', async () => {
    const { context, createReminder, updateReminder, uploadReminderImage, deleteReminderImage } =
      buildTabUploadContext({ formReminder: previousWithTabs });

    const outcome = await executeReminderAdminSave(
      buildSubmission({
        draft: {
          ...validDraft,
          tabs: [
            // Orden invertido y sin URL en el borrador: la imagen viene del aviso guardado.
            { id: 't-b', title: 'Flujograma v2', message: 'Ver imagen' },
            { id: 't-a', title: 'Afiche', message: '' },
          ],
        },
      }),
      context
    );

    expect(outcome).toEqual({ kind: 'saved', imageOutcome: 'saved_without_image', warnings: [] });
    expect(createReminder.mock.calls[0][0].tabs).toEqual([
      { ...previousWithTabs.tabs![1], title: 'Flujograma v2' },
      previousWithTabs.tabs![0],
    ]);
    expect(uploadReminderImage).not.toHaveBeenCalled();
    expect(updateReminder).not.toHaveBeenCalled();
    expect(deleteReminderImage).not.toHaveBeenCalled();
  });

  it('reemplaza la imagen de una pestaña y borra la anterior sólo tras actualizar', async () => {
    const { context, createReminder, updateReminder, deleteReminderImage } = buildTabUploadContext({
      formReminder: previousWithTabs,
    });

    const outcome = await executeReminderAdminSave(
      buildSubmission({
        draft: {
          ...validDraft,
          tabs: [
            { id: 't-a', title: 'Afiche', message: '' },
            { id: 't-b', title: 'Flujograma', message: 'Ver imagen' },
          ],
        },
        tabImages: { 't-a': { imageFile: tabFile('nuevo.png') } },
      }),
      context
    );

    expect(outcome).toEqual({ kind: 'saved', imageOutcome: 'saved_with_image', warnings: [] });
    // El aviso se guarda primero con la imagen anterior: si la subida falla, no se pierde.
    expect(createReminder.mock.calls[0][0].tabs?.[0].imagePath).toBe(
      'reminders/hhr/reminder-1/tab-t-a-old.png'
    );
    expect(updateReminder.mock.calls[0][1].tabs).toEqual([
      {
        id: 't-a',
        title: 'Afiche',
        message: '',
        imageUrl: 'https://cdn/tab-t-a-nuevo.png',
        imagePath: 'reminders/hhr/reminder-1/tab-t-a-nuevo.png',
      },
      previousWithTabs.tabs![1],
    ]);
    expect(deleteReminderImage).toHaveBeenCalledTimes(1);
    expect(deleteReminderImage).toHaveBeenCalledWith('reminders/hhr/reminder-1/tab-t-a-old.png');
    expect(updateReminder.mock.invocationCallOrder[0]).toBeLessThan(
      deleteReminderImage.mock.invocationCallOrder[0]
    );
  });

  it('borra de Storage las imágenes de pestañas eliminadas o con imagen quitada', async () => {
    const { context, createReminder, updateReminder, deleteReminderImage } = buildTabUploadContext({
      formReminder: previousWithTabs,
    });

    const outcome = await executeReminderAdminSave(
      buildSubmission({
        draft: {
          ...validDraft,
          // t-a se elimina; a t-b se le quita la imagen y conserva su mensaje.
          tabs: [{ id: 't-b', title: 'Flujograma', message: 'Ver imagen' }],
        },
        tabImages: { 't-b': { removeImage: true } },
      }),
      context
    );

    expect(outcome).toEqual({ kind: 'saved', imageOutcome: 'saved_without_image', warnings: [] });
    expect(createReminder.mock.calls[0][0].tabs).toEqual([
      { id: 't-b', title: 'Flujograma', message: 'Ver imagen' },
    ]);
    expect(deleteReminderImage.mock.calls.map(([path]) => path)).toEqual([
      'reminders/hhr/reminder-1/tab-t-a-old.png',
      'reminders/hhr/reminder-1/tab-t-b-old.png',
    ]);
    expect(updateReminder).not.toHaveBeenCalled();
  });

  it('elimina todas las pestañas: el aviso vuelve a ser simple y se borran sus imágenes', async () => {
    const { context, createReminder, deleteReminderImage } = buildTabUploadContext({
      formReminder: previousWithTabs,
    });

    await executeReminderAdminSave(
      buildSubmission({ draft: { ...validDraft, mainTabLabel: 'Resumen', tabs: [] } }),
      context
    );

    const persisted = createReminder.mock.calls[0][0];
    expect('tabs' in persisted).toBe(false);
    expect('mainTabLabel' in persisted).toBe(false);
    expect(deleteReminderImage).toHaveBeenCalledTimes(2);
  });

  it('una pestaña sin mensaje no puede quedarse sin imagen al quitarla', async () => {
    const { context, createReminder } = buildTabUploadContext({ formReminder: previousWithTabs });

    const outcome = await executeReminderAdminSave(
      buildSubmission({
        draft: {
          ...validDraft,
          tabs: [
            { id: 't-a', title: 'Afiche', message: '' },
            { id: 't-b', title: 'Flujograma', message: 'Ver imagen' },
          ],
        },
        tabImages: { 't-a': { removeImage: true } },
      }),
      context
    );

    expect(outcome).toEqual({
      kind: 'invalid',
      message: 'La pestaña 2 necesita un mensaje o una imagen.',
    });
    expect(createReminder).not.toHaveBeenCalled();
  });

  it('deja el aviso guardado y advierte cuando falla la subida de una pestaña', async () => {
    const uploadReminderImage = vi.fn(async ({ file }: { reminderId: string; file: File }) =>
      file.name.startsWith('tab-t-a-')
        ? failedOutcome('No fue posible subir la imagen del aviso.')
        : successOutcome({
            imageUrl: `https://cdn/${file.name}`,
            imagePath: `reminders/hhr/reminder-1/${file.name}`,
          })
    );
    const updateReminder = vi.fn(async (_id: string, _patch: Partial<Reminder>) => successVoid());
    const deleteReminderImage = vi.fn(async (_path?: string) => successVoid());
    const context = buildContext({
      formReminder: previousWithTabs,
      useCases: {
        createReminder: vi.fn(async () => successVoid()),
        deleteReminderImage,
        uploadReminderImage,
        updateReminder,
      },
    });

    const outcome = await executeReminderAdminSave(
      buildSubmission({
        draft: {
          ...validDraft,
          tabs: [
            { id: 't-a', title: 'Afiche', message: '' },
            { id: 't-b', title: 'Flujograma', message: 'Ver imagen' },
          ],
        },
        tabImages: {
          't-a': { imageFile: tabFile('nuevo-a.png') },
          't-b': { imageFile: tabFile('nuevo-b.png') },
        },
      }),
      context
    );

    expect(outcome).toEqual({
      kind: 'saved',
      imageOutcome: 'permission_denied_image_upload',
      warnings: ['Pestaña "Afiche": No fue posible subir la imagen del aviso.'],
    });
    // La pestaña cuya subida falló conserva su imagen anterior; la otra queda reemplazada.
    expect(updateReminder.mock.calls[0][1].tabs).toEqual([
      previousWithTabs.tabs![0],
      {
        id: 't-b',
        title: 'Flujograma',
        message: 'Ver imagen',
        imageUrl: 'https://cdn/tab-t-b-nuevo-b.png',
        imagePath: 'reminders/hhr/reminder-1/tab-t-b-nuevo-b.png',
      },
    ]);
    expect(deleteReminderImage.mock.calls.map(([path]) => path)).toEqual([
      'reminders/hhr/reminder-1/tab-t-b-old.png',
    ]);
  });

  it('trata el fallo al borrar imágenes de pestañas como advertencia no fatal', async () => {
    const context = buildContext({
      formReminder: previousWithTabs,
      useCases: {
        createReminder: vi.fn(async () => successVoid()),
        deleteReminderImage: vi.fn(async () =>
          failedOutcome('No fue posible eliminar la imagen del aviso.', 'permission')
        ),
        uploadReminderImage: vi.fn(async () => successOutcome({ imageUrl: '', imagePath: '' })),
        updateReminder: vi.fn(async () => successVoid()),
      },
    });

    const outcome = await executeReminderAdminSave(
      buildSubmission({
        draft: { ...validDraft, tabs: [{ id: 't-b', title: 'Flujograma', message: 'Ver imagen' }] },
      }),
      context
    );

    expect(outcome).toEqual({
      kind: 'saved',
      imageOutcome: 'saved_without_image',
      warnings: ['No fue posible eliminar la imagen del aviso.'],
    });
  });

  it('devuelve failed_with_message si falla la actualización tras subir imágenes de pestañas', async () => {
    const { context } = buildTabUploadContext();
    context.useCases.updateReminder = vi.fn(async () => failedOutcome('Update rechazado'));

    const outcome = await executeReminderAdminSave(
      buildSubmission({
        draft: { ...validDraft, tabs: [{ id: 't-a', title: 'Afiche', message: '' }] },
        tabImages: { 't-a': { imageFile: tabFile() } },
      }),
      context
    );

    expect(outcome).toEqual({ kind: 'failed_with_message', message: 'Update rechazado' });
  });

  it('borra las imágenes recién subidas si la actualización final falla, sin tocar las guardadas', async () => {
    const { context, deleteReminderImage } = buildTabUploadContext({
      formReminder: previousWithTabs,
    });
    context.useCases.updateReminder = vi.fn(async () => failedOutcome('Update rechazado'));

    const outcome = await executeReminderAdminSave(
      buildSubmission({
        draft: {
          ...validDraft,
          tabs: [
            { id: 't-a', title: 'Afiche', message: '' },
            { id: 't-b', title: 'Flujograma', message: 'Ver imagen' },
          ],
        },
        imageFile: new File(['x'], 'principal.png', { type: 'image/png' }),
        // t-a recibe un archivo nuevo; t-b vuelve a subir el mismo nombre que ya tenía guardado.
        tabImages: {
          't-a': { imageFile: new File(['x'], 'nueva.png', { type: 'image/png' }) },
          't-b': { imageFile: new File(['x'], 'old.png', { type: 'image/png' }) },
        },
      }),
      context
    );

    expect(outcome).toEqual({ kind: 'failed_with_message', message: 'Update rechazado' });
    expect(deleteReminderImage.mock.calls.map(([path]) => path)).toEqual([
      'reminders/hhr/reminder-1/principal.png',
      'reminders/hhr/reminder-1/tab-t-a-nueva.png',
    ]);
  });
});
