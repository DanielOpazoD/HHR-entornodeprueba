// @vitest-environment jsdom
import { fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Navbar } from '@/components/layout/Navbar';
import { UIProvider } from '@/context/UIContext';
import { defaultBrowserWindowRuntime } from '@/shared/runtime/browserWindowRuntimeCore';
import { createAuthRender, createTestAuthValue } from '@/tests/support/authTestContext';

vi.unmock('@/context/AuthContext');
const render = createAuthRender(createTestAuthValue({ role: 'admin' }));
vi.mock('@/components/layout/NavbarMenu', () => ({ NavbarMenu: () => null }));
vi.mock('@/components/layout/NavbarTabs', () => ({ NavbarTabs: () => null }));
vi.mock('@/components/layout/UserMenu', () => ({ UserMenu: () => null }));
vi.mock('@/hooks/useDeferredStartupReady', () => ({ useOnlineStartupReady: () => true }));
vi.mock('@/hooks/useDatabaseFallbackStatus', () => ({ useDatabaseFallbackStatus: () => false }));
vi.mock('@/hooks/useSyncQueueAlertCounts', () => ({
  useSyncQueueAlertCounts: () => ({ failed: 0, conflict: 0 }),
}));
vi.mock('@/context/DailyRecordContext', () => ({
  useDailyRecordStatus: () => ({ syncStatus: 'saved', lastSyncTime: new Date() }),
}));
const moa = vi.hoisted(() => vi.fn<() => null>(() => null));
vi.mock('@/components/layout/navbar/MoaHelpButton', () => ({ MoaHelpButton: moa }));

const props = {
  currentModule: 'CENSUS',
  setModule: vi.fn(),
  censusViewMode: 'REGISTER',
  setCensusViewMode: vi.fn(),
} as const;

afterEach(() => {
  vi.restoreAllMocks();
  moa.mockReset();
});

it('muestra Sin red una sola vez y recupera Guardado en el mismo espacio al reconectar', () => {
  const { rerender } = render(<Navbar {...props} isFirebaseConnected={false} />, {
    wrapper: UIProvider,
  });
  expect(screen.getAllByText('Sin red')).toHaveLength(1);
  expect(screen.queryByText('Guardado')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Sin red/ }));
  expect(screen.getByRole('region')).toBeVisible();
  rerender(<Navbar {...props} isFirebaseConnected />);
  expect(screen.queryByRole('region')).toBeNull();
  expect(screen.getByText('Guardado')).toBeVisible();
  expect(screen.queryByText('Sin red')).toBeNull();
});

it('recarga una vez desde la recuperación explícita de Moa sin confirmación nativa', () => {
  moa.mockImplementation(() => {
    throw new Error('Fallo sintético');
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const reload = vi.spyOn(defaultBrowserWindowRuntime, 'reload').mockImplementation(() => {});
  const confirm = vi.spyOn(defaultBrowserWindowRuntime, 'confirm').mockReturnValue(false);
  render(<Navbar {...props} isFirebaseConnected />, { wrapper: UIProvider });
  expect(reload).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /Recargar aplicación para recuperar Moa/ }));
  expect(reload).toHaveBeenCalledOnce();
  expect(confirm).not.toHaveBeenCalled();
});
