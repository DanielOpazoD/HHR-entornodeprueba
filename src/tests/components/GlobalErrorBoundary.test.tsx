// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GlobalErrorBoundary } from '@/components/shared/GlobalErrorBoundary';
import * as browserClipboardRuntime from '@/shared/runtime/browserClipboardRuntime';
import { defaultBrowserWindowRuntime } from '@/shared/runtime/browserWindowRuntimeCore';
import { restoreConsole, suppressConsole } from '@/tests/utils/consoleTestUtils';

const CrashingChild = (): never => {
  throw new Error('Render crash');
};

describe('GlobalErrorBoundary', () => {
  let alertSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(browserClipboardRuntime, 'writeClipboardText').mockResolvedValue(undefined);
    vi.spyOn(browserClipboardRuntime, 'getNavigatorUserAgent').mockReturnValue('TestAgent');
    vi.spyOn(defaultBrowserWindowRuntime, 'reload').mockImplementation(() => {});
    alertSpy = vi.spyOn(defaultBrowserWindowRuntime, 'alert').mockImplementation(() => {});
    vi.spyOn(defaultBrowserWindowRuntime, 'getLocationHref').mockReturnValue('https://hhr.test/');
  });

  afterEach(() => {
    vi.restoreAllMocks();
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
    expect(alertSpy).not.toHaveBeenCalled();
  });
});
