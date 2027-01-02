// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RayenSyncSessionReportButton } from '@/features/rayen-import/components/RayenSyncHistoryModal';
import * as browserClipboardRuntime from '@/shared/runtime/browserClipboardRuntime';

describe('sync performance summary copy', () => {
  let writeClipboardTextSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    writeClipboardTextSpy = vi.spyOn(browserClipboardRuntime, 'writeClipboardText');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('copies a diagnostic report through the existing clipboard boundary', async () => {
    writeClipboardTextSpy.mockResolvedValue();
    render(<RayenSyncSessionReportButton history={[]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copiar informe de sincronización' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Resumen copiado'));
    expect(JSON.parse(writeClipboardTextSpy.mock.calls[0][0])).toMatchObject({
      format: 'hhr.sync-diagnostic-report.v1',
      attempts: [],
    });
  });
  it('keeps copy failures recoverable without claiming success', async () => {
    writeClipboardTextSpy.mockRejectedValueOnce(new Error('denied')).mockResolvedValueOnce();
    render(<RayenSyncSessionReportButton history={[]} />);
    const button = screen.getByRole('button', { name: 'Copiar informe de sincronización' });
    fireEvent.click(button);
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('El resumen todavía no se copió')
    );
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Resumen copiado'));
  });
});
