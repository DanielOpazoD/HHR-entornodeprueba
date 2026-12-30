// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FugaNotificationModal } from '@/features/census/components/FugaNotificationModal';
import { hasMinimizedForms } from '@/components/shared/MinimizedFormDock';
import type { DischargeData } from '@/types/domain/movements';

const sendFugaNotificationMock = vi.fn();
const useAuthMock = vi.fn();
const confirmMock = vi.fn();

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
});
