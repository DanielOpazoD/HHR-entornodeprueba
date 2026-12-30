// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppUpdateBanner } from '@/components/shared/AppUpdateBanner';
import { useVersion } from '@/context/VersionContext';

vi.mock('@/context/VersionContext', () => ({
  useVersion: vi.fn(),
}));

const mockVersionState = (overrides: Partial<ReturnType<typeof useVersion>> = {}) => {
  vi.mocked(useVersion).mockReturnValue({
    isOutdated: false,
    appVersion: 1,
    remoteVersion: null,
    updateReason: 'current',
    runtimeContract: null,
    availableBuildUpdate: null,
    isApplyingBuildUpdate: false,
    checkVersion: vi.fn(),
    checkRuntimeContract: vi.fn().mockResolvedValue(undefined),
    dismissBuildUpdate: vi.fn(),
    applyBuildUpdate: vi.fn().mockResolvedValue(undefined),
    forceUpdate: vi.fn(),
    ...overrides,
  });
};

describe('AppUpdateBanner', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockVersionState();
  });

  afterEach(() => {
    cleanup();
  });

  it('renders nothing when no build update is available', () => {
    const { container } = render(<AppUpdateBanner />);
    expect(container).toBeEmptyDOMElement();
  });

  it('stays hidden when the blocking VersionMismatchOverlay is active', () => {
    mockVersionState({
      isOutdated: true,
      availableBuildUpdate: {
        localVersion: 'deploy-001',
        serverVersion: 'deploy-002',
        buildDate: '2026-12-30T00:00:00.000Z',
        reason: 'new-version',
      },
    });
    const { container } = render(<AppUpdateBanner />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders a compact non-blocking banner for new releases and triggers update or dismiss', () => {
    const applyBuildUpdate = vi.fn().mockResolvedValue(undefined);
    const dismissBuildUpdate = vi.fn();
    mockVersionState({
      availableBuildUpdate: {
        localVersion: 'deploy-001',
        serverVersion: 'deploy-002',
        buildDate: '2026-12-30T00:00:00.000Z',
        reason: 'new-version',
      },
      applyBuildUpdate,
      dismissBuildUpdate,
    });

    render(<AppUpdateBanner />);

    expect(screen.getByRole('status')).toHaveTextContent('Nueva versión disponible');
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar' }));
    expect(applyBuildUpdate).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Ocultar aviso de actualización' }));
    expect(dismissBuildUpdate).toHaveBeenCalledTimes(1);
  });

  it('shows recovery copy for chunk load errors and disables actions while applying', () => {
    mockVersionState({
      availableBuildUpdate: {
        localVersion: 'deploy-001',
        serverVersion: null,
        buildDate: '',
        reason: 'chunk-load-error',
      },
      isApplyingBuildUpdate: true,
    });

    render(<AppUpdateBanner />);

    expect(screen.getByRole('status')).toHaveTextContent('Actualiza para cargar la nueva versión');
    const button = screen.getByRole('button', { name: /Actualizando/i });
    expect(button).toBeDisabled();
    expect(
      screen.queryByRole('button', { name: 'Ocultar aviso de actualización' })
    ).not.toBeInTheDocument();
  });
});
