// @vitest-environment jsdom
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import NursingAccountsPanel from '@/features/admin/components/NursingAccountsPanel';
import { callAccount } from '@/services/auth/nursingAccountService';
import {
  createAuthRender,
  createTestAuthUser,
  createTestAuthValue,
} from '@/tests/support/authTestContext';
import type { UserRole } from '@/types/authRoleTypes';
import { createTestUIValue, createUIWrapper } from '@/tests/support/uiTestContext';
const mocks = vi.hoisted(() => ({ confirm: vi.fn(), reauth: vi.fn(), role: 'admin' as UserRole }));
vi.unmock('@/context/AuthContext');
vi.mock('@/features/admin/services/confirmAdminSession', () => ({
  confirmAdminSession: mocks.reauth,
}));
const render = createAuthRender(
  () =>
    createTestAuthValue({
      role: mocks.role,
      currentUser: createTestAuthUser({ uid: 'hhrn_admin' }),
    }),
  createUIWrapper(createTestUIValue({ confirm: mocks.confirm }))
);
vi.mock('@/services/auth/nursingAccountService', () => ({
  callAccount: vi.fn(),
  accountErrorMessage: () => 'Error de prueba',
}));
const account = {
  uid: 'synthetic-id',
  name: 'Persona Sintética',
  rut: '11111111-1',
  role: 'nurse_hospital',
  recoveryEmail: 'synthetic@example.invalid',
  status: 'active',
  recoveryRequired: false,
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.role = 'admin';
  mocks.confirm.mockResolvedValue(true);
  vi.mocked(callAccount).mockImplementation(async name =>
    name === 'listNursingAccounts'
      ? { accounts: [account], individualOnly: false, recentAudit: [] }
      : { success: true }
  );
});
describe('individual account administration UI', () => {
  it('shows recovery email, role and four clear actions with legacy transition collapsed', async () => {
    render(<NursingAccountsPanel />);
    expect(await screen.findByText('synthetic@example.invalid')).toBeVisible();
    expect(screen.getByText('Enfermería Hospitalaria')).toBeVisible();
    for (const name of ['Modificar', 'Resetear', 'Deshabilitar', 'Eliminar'])
      expect(screen.getByRole('button', { name })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Nueva activación' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cerrar sesiones' })).toBeNull();
    expect(
      screen.getByText('Opciones de transición de accesos').closest('details')
    ).not.toHaveAttribute('open');
  });
  it.each([
    ['Resetear', 'reset'],
    ['Deshabilitar', 'suspend'],
    ['Eliminar', 'delete'],
  ])('%s confirms and sends its actual operation', async (label, action) => {
    render(<NursingAccountsPanel />);
    fireEvent.click(await screen.findByRole('button', { name: label }));
    await waitFor(() =>
      expect(callAccount).toHaveBeenCalledWith('manageNursingAccount', {
        uid: 'synthetic-id',
        action,
      })
    );
    expect(mocks.confirm).toHaveBeenCalledOnce();
  });
  it('modifies only name and role, keeping the identifier bound to the selected row', async () => {
    render(<NursingAccountsPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Modificar' }));
    const form = screen.getByRole('form', { name: /Modificar usuario/ });
    fireEvent.change(within(form).getByLabelText('Nombre completo'), {
      target: { value: 'Nombre Corregido' },
    });
    fireEvent.change(within(form).getByLabelText('Rol'), { target: { value: 'viewer' } });
    fireEvent.submit(form);
    await waitFor(() =>
      expect(callAccount).toHaveBeenCalledWith('manageNursingAccount', {
        uid: 'synthetic-id',
        action: 'update',
        name: 'Nombre Corregido',
        role: 'viewer',
      })
    );
  });
  it('a cancelled confirmation makes no mutation', async () => {
    mocks.confirm.mockResolvedValue(false);
    render(<NursingAccountsPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Eliminar' }));
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledOnce());
    expect(
      vi.mocked(callAccount).mock.calls.every(([name]) => name === 'listNursingAccounts')
    ).toBe(true);
  });

  it('shows a retryable alert and hides the empty table when the list cannot be loaded', async () => {
    vi.mocked(callAccount).mockRejectedValueOnce(new Error('offline'));
    render(<NursingAccountsPanel />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Error de prueba');
    expect(screen.queryByRole('table')).toBeNull();

    fireEvent.click(within(alert).getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('synthetic@example.invalid')).toBeVisible();
  });

  it('explains initial RUT after a reset', async () => {
    vi.mocked(callAccount).mockImplementation(async name =>
      name === 'listNursingAccounts'
        ? { accounts: [account], individualOnly: false, recentAudit: [] }
        : { success: true }
    );
    render(<NursingAccountsPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Resetear' }));
    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent('RUT sin dígito verificador');
  });

  it('confirms the registered email and approves only the displayed account version', async () => {
    vi.mocked(callAccount).mockResolvedValueOnce({
      accounts: [
        {
          ...account,
          status: 'awaiting_approval',
          approvalVersion: 1,
        },
      ],
      individualOnly: false,
      recentAudit: [],
    });
    render(<NursingAccountsPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Aprobar' }));
    await waitFor(() =>
      expect(callAccount).toHaveBeenCalledWith('manageNursingAccount', {
        uid: account.uid,
        action: 'approve_setup',
        approvalVersion: 1,
      })
    );
    expect(mocks.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining(account.recoveryEmail) })
    );
  });

  it('distinguishes loading, an empty registry and a filtered list', async () => {
    vi.mocked(callAccount).mockResolvedValueOnce({
      accounts: [],
      individualOnly: false,
      recentAudit: [],
    });
    render(<NursingAccountsPanel />);
    expect(screen.getByText('Cargando usuarios…')).toBeVisible();
    expect(screen.queryByRole('table')).toBeNull();
    expect(await screen.findByText(/Aún no hay usuarios/)).toBeVisible();
  });
  it('filters by status, searches formatted RUT and isolates deleted and own accounts', async () => {
    vi.mocked(callAccount).mockResolvedValueOnce({
      accounts: [
        { ...account, uid: 'hhrn_admin', name: 'Mi usuario' },
        {
          ...account,
          uid: 'legacy',
          status: 'pending',
          name: 'Cuenta anterior',
          rut: '22222222-2',
        },
        {
          ...account,
          uid: 'approved',
          status: 'awaiting_approval',
          name: 'Cuenta en espera',
          approvalVersion: 2,
        },
        { ...account, uid: 'retired', status: 'retired', deletedAt: 1, name: 'Cuenta eliminada' },
      ],
      individualOnly: false,
      recentAudit: [],
    });
    render(<NursingAccountsPanel />);
    expect(await screen.findByText('Tu cuenta')).toBeVisible();
    expect(screen.queryByText('Cuenta eliminada')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Por aprobar 1' }));
    expect(screen.getByText('Cuenta en espera')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Aprobar' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Pendientes 1' }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '22.222.222-2' } });
    expect(screen.queryByRole('button', { name: 'Aprobar' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Reiniciar primer ingreso' })).toBeEnabled();
    expect(screen.queryByText('Cuenta en espera')).toBeNull();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });
    expect(screen.getByRole('button', { name: 'Todos 3' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Por aprobar 1' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Eliminados 1' }));
    expect(screen.getByText('Cuenta eliminada')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Eliminar' })).toBeNull();
  });
  it('keeps the list readable and reconfirms an expired write window without replaying any change', async () => {
    vi.mocked(callAccount).mockResolvedValueOnce({
      accounts: [account],
      individualOnly: false,
      recentAudit: [],
      writeUntil: 1,
    });
    render(<NursingAccountsPanel />);
    expect(await screen.findByText(account.name)).toBeVisible();
    const create = screen.getByRole('button', { name: 'Nuevo usuario' });
    expect(create).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Tu contraseña actual'), {
      target: { value: 'synthetic' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar identidad' }));
    await waitFor(() => expect(create).toBeEnabled());
    expect(mocks.reauth).toHaveBeenCalledWith('hhrn_admin', 'synthetic');
    expect(
      vi.mocked(callAccount).mock.calls.every(([name]) => name === 'listNursingAccounts')
    ).toBe(true);
  });
  it('preserves the reset instructions if the following list read fails', async () => {
    vi.mocked(callAccount)
      .mockResolvedValueOnce({ accounts: [account], individualOnly: false, recentAudit: [] })
      .mockResolvedValueOnce({ success: true })
      .mockRejectedValueOnce(new Error('offline'));
    render(<NursingAccountsPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Resetear' }));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('RUT sin dígito verificador');
    fireEvent.click(screen.getByRole('button', { name: 'Ocultar' }));
    expect(screen.queryByRole('status')).toBeNull();
  });
  it('prevents duplicate creation even with a different RUT format', async () => {
    render(<NursingAccountsPanel />);
    await screen.findByText(account.name);
    fireEvent.click(screen.getByRole('button', { name: 'Nuevo usuario' }));
    fireEvent.change(screen.getByLabelText('Nombre completo'), {
      target: { value: 'Ejemplo local' },
    });
    fireEvent.change(screen.getByLabelText('RUT con dígito verificador'), {
      target: { value: '11.111.111-1' },
    });
    fireEvent.click(screen.getByRole('checkbox', { name: /Confirmé/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Crear usuario' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('ya está registrado');
    expect(callAccount).toHaveBeenCalledTimes(1);
  });
});

it('hides legacy permissions if the account policy cannot be refreshed', async () => {
  const { default: RoleManagementPanel } =
    await import('@/features/admin/components/RoleManagementPanel');
  render(<RoleManagementPanel />);
  const legacy = 'Accesos Google y permisos anteriores';
  expect(await screen.findByText(legacy)).toBeInTheDocument();
  vi.mocked(callAccount).mockRejectedValueOnce(new Error('offline'));
  fireEvent.click(screen.getByRole('button', { name: 'Actualizar' }));
  expect(await screen.findByText('Error de prueba')).toBeVisible();
  expect(screen.queryByText(legacy)).toBeNull();
  vi.mocked(callAccount).mockResolvedValueOnce({
    accounts: [account],
    individualOnly: true,
    recentAudit: [],
  });
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(await screen.findByText(account.recoveryEmail)).toBeVisible();
  expect(screen.queryByText(legacy)).toBeNull();
});
