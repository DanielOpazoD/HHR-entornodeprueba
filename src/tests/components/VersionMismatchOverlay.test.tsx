// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { VersionMismatchOverlay } from '@/components/shared/VersionMismatchOverlay';
import { useVersion } from '@/context/VersionContext';

vi.mock('@/context/VersionContext', () => ({
  useVersion: vi.fn(),
}));

describe('VersionMismatchOverlay', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('omits the remote version pill when runtime_contract_mismatch has no remoteVersion', () => {
    vi.mocked(useVersion).mockReturnValue({
      isOutdated: true,
      appVersion: 42,
      remoteVersion: null,
      forceUpdate: vi.fn(),
      updateReason: 'runtime_contract_mismatch',
    } as unknown as ReturnType<typeof useVersion>);

    render(<VersionMismatchOverlay />);

    expect(screen.getByText('App: v42')).toBeInTheDocument();
    expect(screen.queryByText(/Nube:/)).not.toBeInTheDocument();
    expect(screen.getByText(/nueva versión del sistema disponible/i)).toBeInTheDocument();
  });

  it('shows both local and remote versions on schema mismatch', () => {
    vi.mocked(useVersion).mockReturnValue({
      isOutdated: true,
      appVersion: 42,
      remoteVersion: 43,
      forceUpdate: vi.fn(),
      updateReason: 'schema_ahead',
    } as unknown as ReturnType<typeof useVersion>);

    render(<VersionMismatchOverlay />);

    const dialog = screen.getByRole('alertdialog', { name: /actualización obligatoria/i });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByText('App: v42')).toBeInTheDocument();
    expect(screen.getByText('Nube: v43')).toBeInTheDocument();
  });
});
