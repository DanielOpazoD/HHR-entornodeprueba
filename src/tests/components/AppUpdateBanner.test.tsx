// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppUpdateBanner } from '@/components/shared/AppUpdateBanner';
import { VersionMismatchOverlay } from '@/components/shared/VersionMismatchOverlay';
import type { VersionContextType } from '@/context/VersionContext';
import { createTestVersionValue, createVersionRender } from '@/tests/support/versionTestContext';

vi.unmock('@/context/VersionContext');

let versionState = createTestVersionValue({ appVersion: 1 });
const render = createVersionRender(() => versionState);

const mockVersionState = (overrides: Partial<VersionContextType> = {}) => {
  versionState = createTestVersionValue({ appVersion: 1, ...overrides });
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

describe('VersionMismatchOverlay', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockVersionState();
  });

  it('omits the remote version pill when runtime_contract_mismatch has no remoteVersion', () => {
    mockVersionState({
      isOutdated: true,
      appVersion: 42,
      remoteVersion: null,
      forceUpdate: vi.fn(),
      updateReason: 'runtime_contract_mismatch',
    });

    render(<VersionMismatchOverlay />);

    expect(screen.getByText('App: v42')).toBeInTheDocument();
    expect(screen.queryByText(/Nube:/)).not.toBeInTheDocument();
    expect(screen.getByText(/nueva versión del sistema disponible/i)).toBeInTheDocument();
  });

  it('shows both local and remote versions on schema mismatch', () => {
    mockVersionState({
      isOutdated: true,
      appVersion: 42,
      remoteVersion: 43,
      forceUpdate: vi.fn(),
      updateReason: 'schema_ahead_of_client',
    });

    render(<VersionMismatchOverlay />);

    const dialog = screen.getByRole('alertdialog', { name: /actualización obligatoria/i });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByText('App: v42')).toBeInTheDocument();
    expect(screen.getByText('Nube: v43')).toBeInTheDocument();
  });
});
