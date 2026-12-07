// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GlobalErrorBoundary } from '@/components/shared/GlobalErrorBoundary';
import { restoreConsole, suppressConsole } from '@/tests/utils/consoleTestUtils';

const clipboardMocks = vi.hoisted(() => ({
  writeClipboardText: vi.fn(),
  getNavigatorUserAgent: vi.fn(() => 'TestAgent'),
}));

const browserRuntimeMocks = vi.hoisted(() => ({
  reload: vi.fn(),
  alert: vi.fn(),
  getLocationHref: vi.fn(() => 'https://hhr.test/'),
}));

vi.mock('@/shared/runtime/browserClipboardRuntime', () => clipboardMocks);
vi.mock('@/shared/runtime/browserWindowRuntimeCore', () => ({
  defaultBrowserWindowRuntime: browserRuntimeMocks,
}));

const CrashingChild = (): never => {
  throw new Error('Render crash');
};

describe('GlobalErrorBoundary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clipboardMocks.writeClipboardText.mockResolvedValue(undefined);
  });

  it('shows inline copy feedback without blocking native alert dialogs', async () => {
    const spies = suppressConsole(['error']);
    try {
      render(
        <GlobalErrorBoundary>
          <CrashingChild />
        </GlobalErrorBoundary>
      );
    } finally {
      restoreConsole(spies);
    }

    expect(screen.getByText(/cambios ya guardados permanecen respaldados/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /copiar error/i }));

    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(/copiada al portapapeles/i)
    );
    expect(browserRuntimeMocks.alert).not.toHaveBeenCalled();
  });
});
