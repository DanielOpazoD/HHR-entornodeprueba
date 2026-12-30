// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FugaNotificationModal } from '@/features/census/components/FugaNotificationModal';
import { FugaNotificationModalHost } from '@/features/census/components/FugaNotificationModalHost';
import { openFugaNotificationModal } from '@/features/census/components/fugaNotificationHostStore';
import { hasMinimizedForms } from '@/components/shared/MinimizedFormDock';
import type { DischargeData } from '@/types/domain/movements';

const sendFugaNotificationMock = vi.fn();
const useAuthMock = vi.fn();
const confirmMock = vi.fn();
const useDailyRecordRecordMock = vi.fn();

vi.mock('@/features/census/services/fugaNotificationService', () => ({
  sendFugaNotification: (...args: unknown[]) => sendFugaNotificationMock(...args),
}));

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => useAuthMock(),
}));

vi.mock('@/context/UIContext', () => ({
  useUI: () => ({
    confirm: (...args: unknown[]) => confirmMock(...args),
  }),
}));

vi.mock('@/context/DailyRecordContext', () => ({
  useDailyRecordStaff: () => ({
    nursesNightShift: ['Enf Uno', 'Enf Dos'],
  }),
  useDailyRecordRecord: () => useDailyRecordRecordMock(),
}));

describe('FugaNotificationModal', () => {
  const baseDischarge = {
    id: '1',
    patientName: 'Paciente Test',
    rut: '11.111.111-1',
    diagnosis: 'Diagnóstico Test',
    bedName: 'Cama 1',
    bedId: 'R1',
    bedType: 'MEDIA',
    specialty: 'Cirugía',
    dischargeType: 'Fuga',
    movementDate: '2026-03-31',
    time: '14:30',
    status: 'Vivo',
  } satisfies DischargeData;

  beforeEach(() => {
    vi.clearAllMocks();
    useAuthMock.mockReturnValue({ role: 'nurse_hospital' });
    useDailyRecordRecordMock.mockReturnValue(null);
    sendFugaNotificationMock.mockResolvedValue({ success: true, message: 'ok', gmailId: '1' });
    confirmMock.mockResolvedValue(true);
  });

  it('valida correo inválido en destinatarios manuales', async () => {
    render(
      <FugaNotificationModal
        isOpen
        onClose={vi.fn()}
        dischargeItem={baseDischarge}
        recordDate="2026-03-31"
      />
    );

    const automaticMessageField = screen.getByRole('textbox', {
      name: /mensaje automático \(editable\)/i,
    }) as HTMLTextAreaElement;
    expect(screen.queryByLabelText(/modo prueba \(admin\)/i)).not.toBeInTheDocument();
    expect(automaticMessageField.value).toContain('(RUT: 11.111.111-1)');
    expect(automaticMessageField.value).toContain('Fecha de egreso: 31-03-2026');

    fireEvent.change(screen.getByPlaceholderText(/ejemplo1@hospital.cl/i), {
      target: { value: 'correo-invalido' },
    });

    fireEvent.click(screen.getByRole('button', { name: /enviar notificación/i }));

    expect(await screen.findByText(/no son válidos/i)).toBeInTheDocument();
    expect(sendFugaNotificationMock).not.toHaveBeenCalled();
  });

  it('permite editar mensaje automático y lo envía como obligatorio', async () => {
    render(
      <FugaNotificationModal
        isOpen
        onClose={vi.fn()}
        dischargeItem={baseDischarge}
        recordDate="2026-03-31"
      />
    );

    fireEvent.change(screen.getByPlaceholderText(/ejemplo1@hospital.cl/i), {
      target: { value: 'destino@hospital.cl' },
    });

    const automaticMessageField = screen.getByRole('textbox', {
      name: /mensaje automático \(editable\)/i,
    });
    fireEvent.change(automaticMessageField, {
      target: { value: 'Mensaje ajustado por enfermería' },
    });

    fireEvent.click(screen.getByRole('button', { name: /enviar notificación/i }));

    await waitFor(() => {
      expect(sendFugaNotificationMock).toHaveBeenCalledWith(
        expect.objectContaining({
          automaticMessage: 'Mensaje ajustado por enfermería',
          nursesSignature: 'Enf Uno / Enf Dos',
          note: undefined,
          recipients: ['destino@hospital.cl'],
        })
      );
    });
  });

  it('muestra modo automático para psiquiatría sin requerir destinatarios manuales', async () => {
    render(
      <FugaNotificationModal
        isOpen
        onClose={vi.fn()}
        dischargeItem={{
          ...baseDischarge,
          specialty: 'Psiquiatría',
        }}
        recordDate="2026-03-31"
      />
    );

    expect(screen.getByText(/destinatarios automáticos psiquiatría/i)).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/ejemplo1@hospital.cl/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /enviar notificación/i }));

    await waitFor(() => {
      expect(sendFugaNotificationMock).toHaveBeenCalledWith(
        expect.objectContaining({
          recipients: undefined,
          specialty: 'Psiquiatría',
        })
      );
    });
  });

  it('admin en modo prueba exige correo válido y envía solo al testRecipient', async () => {
    useAuthMock.mockReturnValue({ role: 'admin' });

    render(
      <FugaNotificationModal
        isOpen
        onClose={vi.fn()}
        dischargeItem={baseDischarge}
        recordDate="2026-03-31"
      />
    );

    fireEvent.click(screen.getByLabelText(/modo prueba \(admin\)/i));
    expect(screen.getByText(/estás enviando en modo prueba/i)).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText(/correo.prueba@hospital.cl/i), {
      target: { value: 'correo-invalido' },
    });

    fireEvent.click(screen.getByRole('button', { name: /enviar notificación/i }));

    expect(await screen.findByText(/no son válidos/i)).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText(/correo.prueba@hospital.cl/i), {
      target: { value: 'test@hospital.cl' },
    });

    fireEvent.click(screen.getByRole('button', { name: /enviar notificación/i }));

    await waitFor(() => {
      expect(sendFugaNotificationMock).toHaveBeenCalledWith(
        expect.objectContaining({
          testMode: true,
          testRecipient: 'test@hospital.cl',
          recipients: ['test@hospital.cl'],
        })
      );
    });
  });

  it('minimizes without losing edited draft across Firestore dischargeItem object refreshes', async () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <FugaNotificationModal
        isOpen
        onClose={onClose}
        dischargeItem={baseDischarge}
        recordDate="2026-03-31"
      />
    );

    const recipientsField = screen.getByPlaceholderText(/ejemplo1@hospital.cl/i);
    const automaticMessageField = screen.getByRole('textbox', {
      name: /mensaje automático \(editable\)/i,
    });
    const noteField = screen.getByPlaceholderText(/agregar antecedentes clínicos/i);

    fireEvent.change(recipientsField, { target: { value: 'jefe@hospital.cl' } });
    fireEvent.change(automaticMessageField, { target: { value: 'Borrador fuga editado' } });
    fireEvent.change(noteField, { target: { value: 'Nota en borrador' } });

    fireEvent.click(screen.getByTestId('fuga-notification-minimize'));
    const dock = screen.getByTestId('fuga-notification-minimized-dock');
    expect(dock).toBeVisible();
    expect(hasMinimizedForms()).toBe(true);

    // Simulate a live Firestore census refresh producing a brand-new dischargeItem object reference.
    rerender(
      <FugaNotificationModal
        isOpen
        onClose={onClose}
        dischargeItem={{ ...baseDischarge }}
        recordDate="2026-03-31"
      />
    );

    fireEvent.click(within(dock).getByRole('button', { name: /Restaurar Notificar fuga/i }));
    expect(screen.queryByTestId('fuga-notification-minimized-dock')).not.toBeInTheDocument();
    expect(hasMinimizedForms()).toBe(false);
    expect(recipientsField).toHaveValue('jefe@hospital.cl');
    expect(automaticMessageField).toHaveValue('Borrador fuga editado');
    expect(noteField).toHaveValue('Nota en borrador');

    // Dirty close from dock asks confirmation and keeps draft open when cancelled.
    fireEvent.click(screen.getByTestId('fuga-notification-minimize'));
    confirmMock.mockResolvedValueOnce(false);
    const dockAgain = screen.getByTestId('fuga-notification-minimized-dock');
    fireEvent.click(within(dockAgain).getByRole('button', { name: /Cerrar Notificar fuga/i }));
    await waitFor(() => expect(confirmMock).toHaveBeenCalledTimes(1));
    expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({ variant: 'danger' }));
    expect(onClose).not.toHaveBeenCalled();

    // Confirming closes cleanly.
    confirmMock.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });

  it('blocks duplicate send invocations when clicked twice while confirmation is open', async () => {
    let resolveConfirm!: (value: boolean) => void;
    confirmMock.mockImplementationOnce(
      () =>
        new Promise<boolean>(resolve => {
          resolveConfirm = resolve;
        })
    );
    render(
      <FugaNotificationModal
        isOpen
        onClose={vi.fn()}
        dischargeItem={{ ...baseDischarge, specialty: 'Psiquiatría' }}
        recordDate="2026-03-31"
      />
    );

    const sendButton = screen.getByRole('button', { name: /enviar notificación/i });
    fireEvent.click(sendButton);
    fireEvent.click(sendButton);

    expect(confirmMock).toHaveBeenCalledTimes(1);
    resolveConfirm(true);
    await waitFor(() => expect(sendFugaNotificationMock).toHaveBeenCalledTimes(1));
  });

  it('refreshes untouched automaticMessage on census corrections and warns without overwriting custom edits', () => {
    const { rerender } = render(
      <FugaNotificationModal
        isOpen
        onClose={vi.fn()}
        dischargeItem={baseDischarge}
        recordDate="2026-03-31"
      />
    );

    const recipientsField = screen.getByPlaceholderText(/ejemplo1@hospital.cl/i);
    const automaticMessageField = screen.getByRole('textbox', {
      name: /mensaje automático \(editable\)/i,
    }) as HTMLTextAreaElement;
    const noteField = screen.getByPlaceholderText(/agregar antecedentes clínicos/i);

    // Edit note & recipients while leaving automaticMessage untouched.
    fireEvent.change(recipientsField, { target: { value: 'jefe@hospital.cl' } });
    fireEvent.change(noteField, { target: { value: 'Nota vigente' } });
    expect(automaticMessageField.value).toContain('14:30');

    // Correcting discharge time on the census updates untouched automaticMessage while preserving note/recipients.
    rerender(
      <FugaNotificationModal
        isOpen
        onClose={vi.fn()}
        dischargeItem={{ ...baseDischarge, time: '16:15' }}
        recordDate="2026-03-31"
      />
    );

    expect(automaticMessageField.value).toContain('16:15');
    expect(automaticMessageField.value).not.toContain('14:30');
    expect(recipientsField).toHaveValue('jefe@hospital.cl');
    expect(noteField).toHaveValue('Nota vigente');
    expect(screen.queryByTestId('fuga-source-updated-warning')).not.toBeInTheDocument();

    // Now customize automaticMessage, then apply another census time correction: preserve custom text and warn.
    fireEvent.change(automaticMessageField, { target: { value: 'Texto redactado manualmente' } });
    rerender(
      <FugaNotificationModal
        isOpen
        onClose={vi.fn()}
        dischargeItem={{ ...baseDischarge, time: '18:00' }}
        recordDate="2026-03-31"
      />
    );

    expect(automaticMessageField).toHaveValue('Texto redactado manualmente');
    const warning = screen.getByTestId('fuga-source-updated-warning');
    expect(warning).toBeVisible();

    fireEvent.click(within(warning).getByRole('button', { name: 'Actualizar mensaje' }));
    expect(automaticMessageField.value).toContain('18:00');
    expect(screen.queryByTestId('fuga-source-updated-warning')).not.toBeInTheDocument();
  });

  it('keeps a minimized Fuga draft alive in FugaNotificationModalHost across census day switches', async () => {
    useDailyRecordRecordMock.mockReturnValue({
      date: '2026-03-31',
      discharges: [baseDischarge],
    });
    const { rerender } = render(<FugaNotificationModalHost />);

    let opened = false;
    act(() => {
      opened = openFugaNotificationModal(baseDischarge, '2026-03-31');
    });
    expect(opened).toBe(true);
    const noteField = await screen.findByPlaceholderText(/agregar antecedentes clínicos/i);
    fireEvent.change(noteField, { target: { value: 'Borrador entre días' } });

    fireEvent.click(screen.getByTestId('fuga-notification-minimize'));
    expect(screen.getByTestId('fuga-notification-minimized-dock')).toBeVisible();

    // Switch active census day to another date without that discharge row.
    useDailyRecordRecordMock.mockReturnValue({
      date: '2026-03-30',
      discharges: [],
    });
    rerender(<FugaNotificationModalHost />);

    const dock = screen.getByTestId('fuga-notification-minimized-dock');
    expect(dock).toBeVisible();
    fireEvent.click(within(dock).getByRole('button', { name: /Restaurar Notificar fuga/i }));
    expect(screen.getByPlaceholderText(/agregar antecedentes clínicos/i)).toHaveValue(
      'Borrador entre días'
    );

    // Return to original day with corrected time and verify live update reaches the hosted modal.
    useDailyRecordRecordMock.mockReturnValue({
      date: '2026-03-31',
      discharges: [{ ...baseDischarge, time: '19:45' }],
    });
    rerender(<FugaNotificationModalHost />);
    const autoField = screen.getByRole('textbox', {
      name: /mensaje automático \(editable\)/i,
    }) as HTMLTextAreaElement;
    expect(autoField.value).toContain('19:45');
  });
});
