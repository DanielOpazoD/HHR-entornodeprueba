// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useRoleManagement } from '@/features/admin/hooks/useRoleManagement';
import { roleService } from '@/features/admin/services/roleService';
import { restoreConsole, suppressConsole } from '@/tests/utils/consoleTestUtils';

// Mock roleService
vi.mock('@/features/admin/services/roleService', () => ({
  roleService: {
    getRoles: vi.fn(),
    setRole: vi.fn(),
    removeRole: vi.fn(),
    forceSyncUser: vi.fn(),
  },
}));

// Mock window.scrollTo
vi.stubGlobal('scrollTo', vi.fn());

describe('useRoleManagement', () => {
  let consoleSpies: Array<{ mockRestore: () => void }> = [];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(roleService.getRoles).mockResolvedValue({});
    vi.mocked(roleService.forceSyncUser).mockResolvedValue({ success: true });
    consoleSpies = suppressConsole(['error']);
  });

  afterEach(() => {
    restoreConsole(consoleSpies);
  });

  it('should initialize with loading state and load roles', async () => {
    vi.mocked(roleService.getRoles).mockResolvedValue({ 'test@email.com': 'admin' });

    const { result } = renderHook(() => useRoleManagement());

    expect(result.current.table.loading).toBe(true);

    await waitFor(() => {
      expect(result.current.table.loading).toBe(false);
    });

    expect(result.current.table.roles).toEqual({ 'test@email.com': 'admin' });
  });

  it('should validate email format', async () => {
    const { result } = renderHook(() => useRoleManagement());

    await waitFor(() => expect(result.current.table.loading).toBe(false));

    expect(result.current.form.isValidEmail).toBe(false);

    act(() => {
      result.current.form.setEmail('invalid-email');
    });
    expect(result.current.form.isValidEmail).toBe(false);

    act(() => {
      result.current.form.setEmail('valid@email.com');
    });
    expect(result.current.form.isValidEmail).toBe(true);
  });

  it('should reset form correctly', async () => {
    const { result } = renderHook(() => useRoleManagement());

    await waitFor(() => expect(result.current.table.loading).toBe(false));

    act(() => {
      result.current.form.setEmail('test@email.com');
      result.current.form.setSelectedRole('admin');
    });

    act(() => {
      result.current.form.onReset();
    });

    expect(result.current.form.email).toBe('');
    expect(result.current.form.selectedRole).toBe('viewer');
  });

  it('should handle edit mode', async () => {
    const { result } = renderHook(() => useRoleManagement());

    await waitFor(() => expect(result.current.table.loading).toBe(false));

    act(() => {
      result.current.table.onEdit('user@email.com', 'admin');
    });

    expect(result.current.form.email).toBe('user@email.com');
    expect(result.current.form.selectedRole).toBe('admin');
    expect(result.current.form.editingEmail).toBe('user@email.com');
  });

  it('should block editing for legacy roles that are no longer assignable', async () => {
    const { result } = renderHook(() => useRoleManagement());

    await waitFor(() => expect(result.current.table.loading).toBe(false));

    act(() => {
      result.current.table.onEdit('legacy@email.com', 'editor');
    });

    expect(result.current.form.editingEmail).toBeNull();
    expect(result.current.message).toEqual({
      type: 'error',
      text: 'Este rol legacy ya no es editable. Quita el acceso y reasigna un rol canónico.',
    });
  });

  it('removes only the confirmed role after a cancellation', async () => {
    const { result } = renderHook(() => useRoleManagement());

    await waitFor(() => expect(result.current.table.loading).toBe(false));

    act(() => {
      result.current.table.onDelete('delete@email.com');
    });

    expect(result.current.deletion.email).toBe('delete@email.com');
    act(() => result.current.deletion.onClose());
    expect(result.current.deletion.email).toBeNull();
    expect(roleService.removeRole).not.toHaveBeenCalled();
    act(() => result.current.table.onDelete('second@example.test'));
    await act(() => result.current.deletion.onConfirm());
    expect(roleService.removeRole).toHaveBeenCalledTimes(1);
    expect(roleService.removeRole).toHaveBeenCalledWith('second@example.test');
    expect(result.current.deletion.email).toBeNull();
  });

  it('should handle role service error gracefully', async () => {
    vi.mocked(roleService.getRoles).mockRejectedValue(new Error('Connection error'));

    const { result } = renderHook(() => useRoleManagement());

    await waitFor(() => {
      expect(result.current.table.loading).toBe(false);
    });

    expect(result.current.message?.type).toBe('error');
  });

  it('should sync custom claims after saving a role', async () => {
    const { result } = renderHook(() => useRoleManagement());

    await waitFor(() => expect(result.current.table.loading).toBe(false));

    act(() => {
      result.current.form.setEmail('admin@hospital.cl');
      result.current.form.setSelectedRole('admin');
    });

    await act(async () => {
      await result.current.form.onSubmit({
        preventDefault: vi.fn(),
      } as unknown as React.FormEvent);
    });

    expect(roleService.setRole).toHaveBeenCalledWith('admin@hospital.cl', 'admin');
    expect(roleService.forceSyncUser).toHaveBeenCalledWith('admin@hospital.cl', 'admin');
    expect(result.current.message?.type).toBe('success');
  });

  it('should keep success message with warning when claim sync fails', async () => {
    vi.mocked(roleService.forceSyncUser).mockRejectedValue(new Error('sync failed'));
    const { result } = renderHook(() => useRoleManagement());

    await waitFor(() => expect(result.current.table.loading).toBe(false));

    act(() => {
      result.current.form.setEmail('doctor@hospital.cl');
      result.current.form.setSelectedRole('doctor_urgency');
    });

    await act(async () => {
      await result.current.form.onSubmit({
        preventDefault: vi.fn(),
      } as unknown as React.FormEvent);
    });

    expect(result.current.message?.type).toBe('success');
    expect(result.current.message?.text).toContain('no se pudo sincronizar el claim');
  });
});
