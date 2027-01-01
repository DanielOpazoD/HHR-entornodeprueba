// @vitest-environment jsdom
import React from 'react';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuthRender, createTestAuthValue } from '@/tests/support/authTestContext';

const mockUseReminderAdmin = vi.fn();

vi.unmock('@/context/AuthContext');
let auth = createTestAuthValue();
const render = createAuthRender(() => auth);

vi.mock('@/components/shared/BaseModal', () => ({
  BaseModal: ({
    isOpen,
    title,
    children,
  }: {
    isOpen: boolean;
    title: string;
    children: React.ReactNode;
  }) =>
    isOpen ? (
      <section data-testid="base-modal">
        <h2>{title}</h2>
        {children}
      </section>
    ) : null,
}));

vi.mock('@/features/reminders/components/ReminderCard', () => ({
  ReminderCard: ({ reminder }: { reminder: { title: string } }) => <div>{reminder.title}</div>,
}));

vi.mock('@/features/reminders/hooks/useReminderAdmin', () => ({
  useReminderAdmin: () => mockUseReminderAdmin(),
}));

import { ReminderAdminView } from '@/features/reminders/public';
import { ReminderFormModal } from '@/features/reminders/components/admin/ReminderFormModal';
import { ReminderReadStatusTable } from '@/features/reminders/components/admin/ReminderReadStatusTable';
import type { Reminder } from '@/types/reminders';

describe('reminder admin ui', () => {
  const buildAdminState = () => ({
    reminders: [],
    loading: false,
    loadError: null,
    retryLoadReminders: vi.fn(),
    processing: false,
    isFormOpen: false,
    formReminder: null,
    openCreateForm: vi.fn(),
    openEditForm: vi.fn(),
    closeForm: vi.fn(),
    saveReminder: vi.fn(),
    deleteReminder: vi.fn(),
    receiptsReminder: null,
    readReceipts: [],
    receiptsLoading: false,
    receiptsError: null,
    openReadStatus: vi.fn(),
    retryReadStatus: vi.fn(),
    closeReadStatus: vi.fn(),
  });

  beforeEach(() => {
    vi.clearAllMocks();
    auth = createTestAuthValue({ role: 'admin' });
    mockUseReminderAdmin.mockReturnValue(buildAdminState());
  });

  it('shows restricted access copy for non-admin roles', () => {
    auth = createTestAuthValue({ role: 'nurse_hospital' });

    render(<ReminderAdminView />);

    expect(screen.getByText('Acceso restringido')).toBeInTheDocument();
    expect(screen.queryByText('Nuevo aviso')).not.toBeInTheDocument();
  });

  it('renders empty admin state and delegates create action', () => {
    const openCreateForm = vi.fn();
    mockUseReminderAdmin.mockReturnValue({
      ...buildAdminState(),
      openCreateForm,
    });

    render(<ReminderAdminView />);

    expect(screen.getByText(/No hay avisos creados/i)).toBeInTheDocument();
    fireEvent.click(screen.getByText('Nuevo aviso'));
    expect(openCreateForm).toHaveBeenCalledTimes(1);
  });

  it('renders reminder rows, load errors and delegates row actions', () => {
    const openEditForm = vi.fn();
    const openReadStatus = vi.fn();
    const deleteReminder = vi.fn();
    const reminder = {
      id: 'rem-2',
      title: 'Control de stock',
      message: 'Validar insumos del turno.',
      type: 'warning',
      targetRoles: ['nurse_hospital'],
      targetShifts: ['day'],
      startDate: '2026-03-22',
      endDate: '2026-03-23',
      priority: 2,
      isActive: true,
      createdBy: 'admin',
      createdByName: 'Admin',
      createdAt: '2026-03-22T10:00:00.000Z',
      updatedAt: '2026-03-22T10:00:00.000Z',
    };

    mockUseReminderAdmin.mockReturnValue({
      ...buildAdminState(),
      reminders: [reminder],
      loadError: 'No fue posible cargar avisos.',
      openEditForm,
      openReadStatus,
      deleteReminder,
    });

    render(<ReminderAdminView />);

    expect(screen.getByText('No fue posible cargar avisos.')).toBeInTheDocument();
    expect(screen.getByText('Control de stock')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Lecturas'));
    fireEvent.click(screen.getByText('Editar'));
    fireEvent.click(screen.getByText('Eliminar'));

    expect(openReadStatus).toHaveBeenCalledWith(reminder);
    expect(openEditForm).toHaveBeenCalledWith(reminder);
    expect(deleteReminder).toHaveBeenCalledWith(reminder);
  });

  it('submits reminder draft changes and image removal intent', async () => {
    const onSubmit = vi.fn().mockResolvedValue(true);

    render(
      <ReminderFormModal
        isOpen
        reminder={{
          id: 'rem-1',
          title: 'Aviso original',
          message: 'Mensaje',
          type: 'info',
          targetRoles: ['nurse_hospital'],
          targetShifts: ['day'],
          startDate: '2026-03-22',
          endDate: '2026-03-23',
          priority: 2,
          isActive: true,
          createdBy: 'admin',
          createdByName: 'Admin',
          createdAt: '2026-03-22T10:00:00.000Z',
          updatedAt: '2026-03-22T10:00:00.000Z',
          imageUrl: 'https://example.com/image.png',
          imagePath: 'reminders/rem-1.png',
        }}
        processing={false}
        onClose={vi.fn()}
        onSubmit={onSubmit}
      />
    );

    fireEvent.change(screen.getByDisplayValue('Aviso original'), {
      target: { value: 'Aviso actualizado' },
    });
    fireEvent.click(screen.getByText('Invitado lectura general'));
    fireEvent.click(screen.getByText('Turno Noche'));
    fireEvent.click(screen.getByLabelText('Quitar imagen actual'));
    fireEvent.submit(screen.getByRole('button', { name: /guardar cambios/i }).closest('form')!);

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          removeImage: true,
          imageFile: null,
          draft: expect.objectContaining({
            title: 'Aviso actualizado',
            targetRoles: expect.arrayContaining(['nurse_hospital', 'viewer']),
            targetShifts: expect.arrayContaining(['day', 'night']),
          }),
        })
      );
    });
  });

  it('supports create mode field changes, file selection and cancel', () => {
    const onClose = vi.fn();
    const onSubmit = vi.fn().mockResolvedValue(true);
    const { container } = render(
      <ReminderFormModal
        isOpen
        reminder={null}
        processing={false}
        onClose={onClose}
        onSubmit={onSubmit}
      />
    );

    const textboxes = screen.getAllByRole('textbox');
    fireEvent.change(textboxes[0], {
      target: { value: 'Nuevo aviso' },
    });
    fireEvent.change(textboxes[1], {
      target: { value: 'Mensaje actualizado' },
    });
    fireEvent.change(screen.getByDisplayValue('Informativo'), {
      target: { value: 'urgent' },
    });
    fireEvent.change(screen.getByDisplayValue('Alta'), {
      target: { value: '3' },
    });
    fireEvent.change(screen.getAllByDisplayValue(/\d{4}-\d{2}-\d{2}/)[0], {
      target: { value: '2026-03-24' },
    });
    fireEvent.change(screen.getAllByDisplayValue(/\d{4}-\d{2}-\d{2}/)[1], {
      target: { value: '2026-03-25' },
    });
    fireEvent.click(screen.getByText('Turno Día'));
    fireEvent.click(screen.getByLabelText('Aviso activo'));

    const fileInput = container.querySelector('input[type="file"]');
    expect(fileInput).not.toBeNull();
    fireEvent.change(fileInput!, {
      target: {
        files: [new File(['binary'], 'aviso.png', { type: 'image/png' })],
      },
    });

    expect(screen.getByText('aviso.png')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Cancelar'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('marca vigencia indefinida, deshabilita el término y envía el centinela', async () => {
    const onSubmit = vi.fn().mockResolvedValue(true);
    render(
      <ReminderFormModal
        isOpen
        reminder={null}
        processing={false}
        onClose={vi.fn()}
        onSubmit={onSubmit}
      />
    );

    const endDate = screen.getByLabelText('Vigencia hasta') as HTMLInputElement;
    const indefinite = screen.getByLabelText('Vigencia indefinida') as HTMLInputElement;
    expect(indefinite.checked).toBe(false);
    expect(endDate.disabled).toBe(false);

    fireEvent.click(indefinite);

    expect(indefinite.checked).toBe(true);
    expect(endDate.disabled).toBe(true);
    expect(endDate.value).toBe('');
    expect(screen.queryByDisplayValue('9999-12-31')).not.toBeInTheDocument();

    fireEvent.submit(screen.getByRole('button', { name: 'Crear aviso' }).closest('form')!);

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ draft: expect.objectContaining({ endDate: '9999-12-31' }) })
      );
    });
  });

  it('abre un aviso indefinido con la casilla marcada y al desmarcar vuelve a una fecha válida', () => {
    render(
      <ReminderFormModal
        isOpen
        reminder={{
          id: 'rem-indef',
          title: 'Aviso indefinido',
          message: 'Mensaje',
          type: 'info',
          targetRoles: ['nurse_hospital'],
          targetShifts: ['day'],
          startDate: '2099-01-15',
          endDate: '9999-12-31',
          priority: 2,
          isActive: true,
          createdBy: 'admin',
          createdByName: 'Admin',
          createdAt: '2026-03-22T10:00:00.000Z',
          updatedAt: '2026-03-22T10:00:00.000Z',
        }}
        processing={false}
        onClose={vi.fn()}
        onSubmit={vi.fn()}
      />
    );

    const endDate = screen.getByLabelText('Vigencia hasta') as HTMLInputElement;
    const indefinite = screen.getByLabelText('Vigencia indefinida') as HTMLInputElement;
    expect(indefinite.checked).toBe(true);
    expect(endDate.disabled).toBe(true);

    fireEvent.click(indefinite);

    expect(indefinite.checked).toBe(false);
    expect(endDate.disabled).toBe(false);
    // El inicio es posterior a hoy, así que el término vuelve a la fecha de inicio.
    expect(endDate.value).toBe('2099-01-15');
  });

  it('agrega, ordena y elimina pestañas adicionales y envía sus imágenes', async () => {
    const onSubmit = vi.fn().mockResolvedValue(true);
    render(
      <ReminderFormModal
        isOpen
        reminder={null}
        processing={false}
        onClose={vi.fn()}
        onSubmit={onSubmit}
      />
    );

    expect(screen.getByText('Pestañas adicionales (aviso avanzado)')).toBeInTheDocument();
    expect(screen.queryByLabelText('Nombre de la primera pestaña')).not.toBeInTheDocument();

    const addTab = screen.getByRole('button', { name: /Agregar pestaña/ });
    fireEvent.click(addTab);
    fireEvent.click(addTab);
    fireEvent.click(addTab);

    fireEvent.change(screen.getByLabelText('Nombre de la primera pestaña'), {
      target: { value: 'Resumen' },
    });
    fireEvent.change(screen.getByLabelText('Título de la pestaña 2'), {
      target: { value: 'Pasos' },
    });
    fireEvent.change(screen.getByLabelText('Mensaje de la pestaña 2'), {
      target: { value: 'Paso uno.' },
    });
    fireEvent.change(screen.getByLabelText('Título de la pestaña 3'), {
      target: { value: 'Afiche' },
    });
    const afiche = new File(['binary'], 'afiche.png', { type: 'image/png' });
    fireEvent.change(screen.getByLabelText('Imagen de la pestaña 3'), {
      target: { files: [afiche] },
    });
    expect(screen.getByText('afiche.png')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Título de la pestaña 4'), {
      target: { value: 'Sobrante' },
    });

    // La pestaña "Afiche" sube al primer lugar y la tercera se elimina.
    fireEvent.click(screen.getByRole('button', { name: 'Subir pestaña 3' }));
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar pestaña 4' }));

    expect((screen.getByLabelText('Título de la pestaña 2') as HTMLInputElement).value).toBe(
      'Afiche'
    );
    expect(screen.getByRole('button', { name: 'Subir pestaña 2' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Bajar pestaña 3' })).toBeDisabled();
    expect(screen.queryByLabelText('Título de la pestaña 4')).not.toBeInTheDocument();

    fireEvent.submit(screen.getByRole('button', { name: 'Crear aviso' }).closest('form')!);

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    const submission = onSubmit.mock.calls[0][0];
    expect(submission.draft.mainTabLabel).toBe('Resumen');
    expect(
      submission.draft.tabs.map((tab: { title: string; message: string }) => [
        tab.title,
        tab.message,
      ])
    ).toEqual([
      ['Afiche', ''],
      ['Pasos', 'Paso uno.'],
    ]);
    const [aficheTab, pasosTab] = submission.draft.tabs as Array<{ id: string }>;
    expect(aficheTab.id).not.toBe(pasosTab.id);
    expect(submission.tabImages[aficheTab.id]).toEqual({ imageFile: afiche, removeImage: false });
    expect(submission.tabImages[pasosTab.id]).toBeUndefined();
  });

  it('limita las pestañas adicionales a seis', () => {
    render(
      <ReminderFormModal
        isOpen
        reminder={null}
        processing={false}
        onClose={vi.fn()}
        onSubmit={vi.fn()}
      />
    );

    const addTab = screen.getByRole('button', { name: /Agregar pestaña/ });
    for (let index = 0; index < 6; index += 1) fireEvent.click(addTab);

    expect(screen.getByLabelText('Título de la pestaña 7')).toBeInTheDocument();
    expect(addTab).toBeDisabled();
  });

  it('edita un aviso avanzado: muestra sus pestañas, quita y restaura la imagen de una', async () => {
    const onSubmit = vi.fn().mockResolvedValue(true);
    render(
      <ReminderFormModal
        isOpen
        reminder={{
          id: 'rem-avanzado',
          title: 'Aviso avanzado',
          message: 'Mensaje',
          type: 'info',
          targetRoles: ['nurse_hospital'],
          targetShifts: ['day'],
          startDate: '2026-03-22',
          endDate: '2026-03-23',
          priority: 2,
          isActive: true,
          createdBy: 'admin',
          createdByName: 'Admin',
          createdAt: '2026-03-22T10:00:00.000Z',
          updatedAt: '2026-03-22T10:00:00.000Z',
          mainTabLabel: 'Resumen',
          tabs: [
            {
              id: 't-a',
              title: 'Afiche',
              message: 'Ver imagen',
              imageUrl: 'https://example.com/tab-t-a-afiche.png',
              imagePath: 'reminders/hhr/rem-avanzado/tab-t-a-afiche.png',
            },
          ],
        }}
        processing={false}
        onClose={vi.fn()}
        onSubmit={onSubmit}
      />
    );

    expect(screen.getByDisplayValue('Resumen')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Afiche')).toBeInTheDocument();
    const preview = screen.getByRole('img', { name: 'Vista previa de la pestaña 2' });
    expect(preview).toHaveAttribute('src', 'https://example.com/tab-t-a-afiche.png');
    expect(preview).toHaveClass('object-contain');

    fireEvent.click(screen.getByRole('button', { name: 'Quitar imagen de la pestaña 2' }));
    expect(
      screen.queryByRole('img', { name: 'Vista previa de la pestaña 2' })
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Restaurar imagen de la pestaña 2' }));
    expect(screen.getByRole('img', { name: 'Vista previa de la pestaña 2' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Quitar imagen de la pestaña 2' }));
    fireEvent.submit(screen.getByRole('button', { name: /guardar cambios/i }).closest('form')!);

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0].tabImages).toEqual({
      't-a': { imageFile: null, removeImage: true },
    });
  });

  it('muestra la vista previa de la imagen principal sin recortarla', () => {
    render(
      <ReminderFormModal
        isOpen
        reminder={{
          id: 'rem-img',
          title: 'Aviso con imagen',
          message: 'Mensaje',
          type: 'info',
          targetRoles: ['nurse_hospital'],
          targetShifts: ['day'],
          startDate: '2026-03-22',
          endDate: '2026-03-23',
          priority: 2,
          isActive: true,
          createdBy: 'admin',
          createdByName: 'Admin',
          createdAt: '2026-03-22T10:00:00.000Z',
          updatedAt: '2026-03-22T10:00:00.000Z',
          imageUrl: 'https://example.com/image.png',
          imagePath: 'reminders/rem-img.png',
        }}
        processing={false}
        onClose={vi.fn()}
        onSubmit={vi.fn()}
      />
    );

    const preview = screen.getByRole('img', { name: 'Vista previa del aviso' });
    expect(preview).toHaveClass('object-contain');
    expect(preview).not.toHaveClass('object-cover');
  });

  it('renders read receipts and loading states', () => {
    const reminder: Reminder = {
      id: 'rem-1',
      title: 'Aviso',
      message: 'Mensaje',
      type: 'info',
      targetRoles: ['nurse_hospital'],
      targetShifts: ['day'],
      startDate: '2026-03-22',
      endDate: '2026-03-23',
      priority: 2,
      isActive: true,
      createdBy: 'admin',
      createdByName: 'Admin',
      createdAt: '2026-03-22T10:00:00.000Z',
      updatedAt: '2026-03-22T10:00:00.000Z',
    };

    const { rerender } = render(
      <ReminderReadStatusTable reminder={reminder} receipts={[]} loading onClose={vi.fn()} />
    );
    expect(screen.getByText('Cargando...')).toBeInTheDocument();

    rerender(
      <ReminderReadStatusTable
        reminder={reminder}
        receipts={[
          {
            userId: 'user-1',
            userName: 'Enfermera Test',
            shift: 'day',
            dateKey: '2026-03-22',
            readAt: '2026-03-22T10:15:00.000Z',
          },
        ]}
        loading={false}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByText('Enfermera Test')).toBeInTheDocument();
    expect(screen.getByText('Dia')).toBeInTheDocument();
    // 2026-03-22T10:15:00.000Z -> Rapa Nui verano (UTC-5) = 22-03-2026 · 05:15
    expect(screen.getByText('22-03-2026 · 05:15')).toBeInTheDocument();
    expect(screen.queryByText('2026-03-22T10:15:00.000Z')).not.toBeInTheDocument();
  });

  it('permite insertar hipervínculos en el mensaje principal y valida URLs inválidas', async () => {
    const onSubmit = vi.fn().mockResolvedValue(true);
    render(
      <ReminderFormModal
        isOpen
        reminder={null}
        processing={false}
        onClose={vi.fn()}
        onSubmit={onSubmit}
      />
    );

    const textboxes = screen.getAllByRole('textbox');
    fireEvent.change(textboxes[0], { target: { value: 'Guía rápida' } });
    fireEvent.change(textboxes[1], { target: { value: 'Revisar:' } });

    fireEvent.click(screen.getByRole('button', { name: 'Agregar enlace' }));
    fireEvent.change(screen.getByLabelText('Texto del enlace'), {
      target: { value: 'Descargar ZIP' },
    });
    fireEvent.change(screen.getByLabelText('URL del enlace'), {
      target: { value: 'javascript:alert(1)' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Insertar enlace' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Ingrese una URL válida');

    fireEvent.change(screen.getByLabelText('URL del enlace'), {
      target: { value: 'https://example.com/eloisa.zip' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Insertar enlace' }));

    expect((textboxes[1] as HTMLTextAreaElement).value).toBe(
      'Revisar: [Descargar ZIP](https://example.com/eloisa.zip)'
    );
  });

  it('shows an error alert with retry instead of empty read receipts when loading fails', () => {
    const onRetry = vi.fn();
    const reminder: Reminder = {
      id: 'rem-err',
      title: 'Aviso con fallo',
      message: 'Mensaje',
      type: 'info',
      targetRoles: ['nurse_hospital'],
      targetShifts: ['day'],
      startDate: '2026-03-22',
      endDate: '2026-03-23',
      priority: 2,
      isActive: true,
      createdBy: 'admin',
      createdByName: 'Admin',
      createdAt: '2026-03-22T10:00:00.000Z',
      updatedAt: '2026-03-22T10:00:00.000Z',
    };

    render(
      <ReminderReadStatusTable
        reminder={reminder}
        receipts={[]}
        loading={false}
        error="No fue posible cargar el detalle de lecturas del aviso."
        onRetry={onRetry}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByRole('alert')).toHaveTextContent(
      'No fue posible cargar el detalle de lecturas del aviso.'
    );
    expect(
      screen.queryByText(/Todavia no hay lecturas registradas para este aviso/i)
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('does not show the empty reminders message when the feed failed to load and wires retry', () => {
    const retryLoadReminders = vi.fn();
    mockUseReminderAdmin.mockReturnValue({
      ...buildAdminState(),
      reminders: [],
      loadError: 'No fue posible suscribirse a los avisos.',
      retryLoadReminders,
    });

    render(<ReminderAdminView />);

    expect(screen.getByRole('alert')).toHaveTextContent('No fue posible suscribirse a los avisos.');
    expect(screen.queryByText(/No hay avisos creados/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(retryLoadReminders).toHaveBeenCalledTimes(1);
  });
});
