// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mocks, resetRayenButton, createRayenImportState } from './rayenImportButtonTestFixtures';
import { RayenImportButton } from '@/features/rayen-import/components/RayenImportButton';

const importState = (policyStatus: 'ready' | 'loading' | 'unauthorized') =>
  createRayenImportState({ policyStatus });

describe('RayenImportButton policy readiness', () => {
  beforeEach(() => resetRayenButton());

  it('blocks synchronization when policy access is unauthorized', () => {
    mocks.useRayenImport.mockReturnValue({
      ...importState('unauthorized'),
      policyBlockReason:
        'Tu sesión perdió permisos para leer la política global. Vuelve a iniciar sesión para sincronizar.',
    });

    render(<RayenImportButton />);

    const syncButton = screen.getByTestId('rayen-import-button');
    expect(syncButton).toBeDisabled();
    expect(syncButton).toHaveAttribute('title', expect.stringContaining('Vuelve a iniciar sesión'));
    fireEvent.click(syncButton);
    expect(mocks.triggerImport).not.toHaveBeenCalled();
  });

  it('waits for the global policy instead of spending capture while it loads', async () => {
    const preloadEngine = vi.fn();
    mocks.useRayenImport.mockReturnValue({ ...importState('loading'), preloadEngine });
    const { rerender } = render(<RayenImportButton />);

    const loadingButton = screen.getByTestId('rayen-import-button');
    expect(loadingButton).toBeDisabled();
    expect(screen.queryByText('Listo para sincronizar')).not.toBeInTheDocument();
    expect(loadingButton).toHaveAttribute('title', expect.stringContaining('aún se está cargando'));
    fireEvent.pointerEnter(loadingButton);
    fireEvent.focus(loadingButton);
    expect(preloadEngine).not.toHaveBeenCalled();
    fireEvent.click(loadingButton);
    expect(mocks.refreshHealth).not.toHaveBeenCalled();
    expect(mocks.triggerImport).not.toHaveBeenCalled();

    mocks.useRayenImport.mockReturnValue({ ...importState('ready'), preloadEngine });
    rerender(<RayenImportButton />);

    const readyButton = screen.getByTestId('rayen-import-button');
    expect(readyButton).toBeEnabled();
    expect(screen.getByText('Listo para sincronizar')).toBeVisible();
    fireEvent.pointerEnter(readyButton);
    fireEvent.focus(readyButton);
    expect(preloadEngine).toHaveBeenCalledTimes(2);
    expect(mocks.refreshHealth).not.toHaveBeenCalled();
    expect(mocks.triggerImport).not.toHaveBeenCalled();
    fireEvent.click(readyButton);
    await waitFor(() => expect(mocks.triggerImport).toHaveBeenCalledTimes(1));
  });
});
