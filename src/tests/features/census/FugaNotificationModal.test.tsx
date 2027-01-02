// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { DailyRecordProvider } from '@/context/DailyRecordContext';
import { FugaNotificationModal } from '@/features/census/components/FugaNotificationModal';
import { FugaNotificationModalHost } from '@/features/census/components/FugaNotificationModalHost';
import { openFugaNotificationModal } from '@/features/census/components/fugaNotificationHostStore';
import { hasMinimizedForms } from '@/components/shared/MinimizedFormDock';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DischargeData } from '@/types/domain/movements';
import { createAuthRender, createTestAuthValue } from '@/tests/support/authTestContext';
import { createCensusTestDailyRecordValue } from '@/tests/support/censusTestHarness';
import { createTestUIValue, createUIWrapper } from '@/tests/support/uiTestContext';

const sendFugaNotificationMock = vi.fn();
const confirmMock = vi.fn();

vi.mock('@/features/census/services/fugaNotificationService', () => ({
  sendFugaNotification: (...args: unknown[]) => sendFugaNotificationMock(...args),
}));

vi.unmock('@/context/AuthContext');

let auth = createTestAuthValue();
let currentRecord: DailyRecord | null = null;
const UIWrapper = createUIWrapper(createTestUIValue({ confirm: confirmMock }));
const ProvidersWrapper = ({ children }: { children: React.ReactNode }) => (
  <UIWrapper>
    <DailyRecordProvider value={createCensusTestDailyRecordValue({ record: currentRecord })}>
      {children}
    </DailyRecordProvider>
  </UIWrapper>
);
const render = createAuthRender(() => auth, ProvidersWrapper);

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
    auth = createTestAuthValue({ role: 'nurse_hospital' });
    currentRecord = DataFactory.createMockDailyRecord('2026-03-31', {
      nursesNightShift: ['Enf Uno', 'Enf Dos'],
    });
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
    auth = createTestAuthValue({ role: 'admin' });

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

  it('keeps a minimized Fuga draft alive in FugaNotificationModalHost across census day switches, preserves corrections and owning-day nurses, supports multiple patients, and blocks invalidated discharges', async () => {
    const patientA = {
      ...baseDischarge,
      id: 'fuga-a',
      patientName: 'Paciente A',
      specialty: 'Psiquiatría',
    };
    const patientB = {
      ...baseDischarge,
      id: 'fuga-b',
      patientName: 'Paciente B',
      specialty: 'Psiquiatría',
    };

    currentRecord = DataFactory.createMockDailyRecord('2026-03-31', {
      nursesNightShift: ['Enf Día 31 A', 'Enf Día 31 B'],
      discharges: [patientA, patientB],
    });
    const { rerender } = render(<FugaNotificationModalHost />);

    let openedA = false;
    act(() => {
      openedA = openFugaNotificationModal(patientA, '2026-03-31');
    });
    expect(openedA).toBe(true);
    const noteFieldA = await screen.findByPlaceholderText(/agregar antecedentes clínicos/i);
    fireEvent.change(noteFieldA, { target: { value: 'Borrador Paciente A' } });

    // Apply a same-day time correction to Patient A, then navigate to another day with different nurses.
    currentRecord = DataFactory.createMockDailyRecord('2026-03-31', {
      nursesNightShift: ['Enf Día 31 A', 'Enf Día 31 B'],
      discharges: [{ ...patientA, time: '19:45' }, patientB],
    });
    rerender(<FugaNotificationModalHost />);
    await waitFor(() =>
      expect(
        (screen.getByRole('textbox', { name: /mensaje automático/i }) as HTMLTextAreaElement).value
      ).toContain('19:45')
    );

    fireEvent.click(screen.getByTestId('fuga-notification-minimize'));
    expect(screen.getByTestId('fuga-notification-minimized-dock')).toBeVisible();

    // Open Patient B without erasing Patient A's minimized draft.
    act(() => {
      openFugaNotificationModal(patientB, '2026-03-31');
    });
    expect(screen.getByText('Paciente B')).toBeVisible();

    // Restoring Patient A from its dock while Patient B is open automatically minimizes Patient B so A is never covered.
    const dockAWhileBOpen = screen.getByTestId('fuga-notification-minimized-dock');
    expect(dockAWhileBOpen).toHaveTextContent('Paciente A');
    fireEvent.click(
      within(dockAWhileBOpen).getByRole('button', { name: /Restaurar Notificar fuga/i })
    );
    const dockBAfterRestore = screen.getByTestId('fuga-notification-minimized-dock');
    expect(dockBAfterRestore).toHaveTextContent('Paciente B');

    // Minimize Patient A again so both docks coexist across day switch.
    const visibleModalABeforeSwitch = screen
      .getAllByTestId('fuga-notification-modal')
      .find(el => el.textContent?.includes('Paciente A'))!;
    fireEvent.click(within(visibleModalABeforeSwitch).getByTestId('fuga-notification-minimize'));
    expect(screen.getAllByTestId('fuga-notification-minimized-dock')).toHaveLength(2);

    // Switch to another day with completely different night nurses.
    currentRecord = DataFactory.createMockDailyRecord('2026-03-30', {
      nursesNightShift: ['Enf Otro Día'],
      discharges: [],
    });
    rerender(<FugaNotificationModalHost />);

    // Restore Patient A while viewing day 30: corrected time 19:45 did NOT revert and note is intact.
    const dockA = screen
      .getAllByTestId('fuga-notification-minimized-dock')
      .find(el => el.textContent?.includes('Paciente A'))!;
    fireEvent.click(within(dockA).getByRole('button', { name: /Restaurar Notificar fuga/i }));
    const visibleModalA = screen
      .getAllByTestId('fuga-notification-modal')
      .find(el => el.textContent?.includes('Paciente A'))!;
    expect(
      within(visibleModalA).getByPlaceholderText(/agregar antecedentes clínicos/i)
    ).toHaveValue('Borrador Paciente A');
    expect(
      (
        within(visibleModalA).getByRole('textbox', {
          name: /mensaje automático/i,
        }) as HTMLTextAreaElement
      ).value
    ).toContain('19:45');

    // Sending Patient A from day 30 still signs with day 31's owning nurses (NOT day 30's).
    fireEvent.click(within(visibleModalA).getByRole('button', { name: /enviar notificación/i }));
    await waitFor(() =>
      expect(sendFugaNotificationMock).toHaveBeenCalledWith(
        expect.objectContaining({
          patientName: 'Paciente A',
          time: '19:45',
          nursesSignature: 'Enf Día 31 A / Enf Día 31 B',
        })
      )
    );

    // Return to day 31 where Patient B's discharge was reclassified from Fuga to Domicilio: sending is blocked.
    currentRecord = DataFactory.createMockDailyRecord('2026-03-31', {
      nursesNightShift: ['Enf Día 31 A', 'Enf Día 31 B'],
      discharges: [{ ...patientB, dischargeType: 'Domicilio (Habitual)' }],
    });
    rerender(<FugaNotificationModalHost />);
    const dockB = screen.getByTestId('fuga-notification-minimized-dock');
    fireEvent.click(within(dockB).getByRole('button', { name: /Restaurar Notificar fuga/i }));

    expect(screen.getByTestId('fuga-invalidated-warning')).toHaveTextContent(
      /ya no está registrado como Fuga/i
    );
    expect(screen.getByRole('button', { name: /enviar notificación/i })).toBeDisabled();

    // Deleting the discharge altogether also blocks sending with the deletion warning.
    currentRecord = DataFactory.createMockDailyRecord('2026-03-31', {
      nursesNightShift: ['Enf Día 31 A', 'Enf Día 31 B'],
      discharges: [],
    });
    rerender(<FugaNotificationModalHost />);
    expect(screen.getByTestId('fuga-invalidated-warning')).toHaveTextContent(/fue eliminado/i);
    expect(screen.getByRole('button', { name: /enviar notificación/i })).toBeDisabled();
  });
});
