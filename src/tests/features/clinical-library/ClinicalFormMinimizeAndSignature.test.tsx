// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { ClinicalLibraryDrawer } from '@/features/clinical-library/components/ClinicalLibraryDrawer';
import { ClinicalFormSignatureField } from '@/features/clinical-library/components/tools/forms/SicSignatureField';
import type { DocumentSignatureSelection } from '@/hooks/useDocumentSignatureSelection';

vi.mock('@/context/DailyRecordContext', () => ({
  useDailyRecordBeds: () => null,
  useDailyRecordMeta: () => ({
    date: undefined,
    rayenCoverageCompletedAt: '',
    activeExtraBeds: [],
  }),
  useDailyRecordRecord: () => null,
}));

const createMockSlot = (kind: 'signature' | 'stamp', url: string) => ({
  kind,
  saved: { status: 'ready' as const, url },
  localUrl: null,
  url,
  include: true,
  setInclude: vi.fn(),
  attach: vi.fn(),
  useSaved: vi.fn(),
  retry: vi.fn(),
  busy: false,
  failed: false,
  error: '',
});

describe('Clinical form minimize dock and signature preview sizing', () => {
  it('minimizes MEDIF without losing edits, restores cleanly, and guards dirty close from dock', async () => {
    const onClose = vi.fn();
    render(<ClinicalLibraryDrawer onClose={onClose} initialToolId="medif" />);

    const editor = await screen.findByTestId('library-tool-medif', {}, { timeout: 5000 });
    const minimizeBtn = within(editor).getByTestId('clinical-library-minimize');
    const drawer = screen.getByTestId('clinical-library-drawer');
    expect(drawer).toBeVisible();
    expect(screen.getByTestId('clinical-library-overlay')).toBeInTheDocument();

    const nameInput = within(editor).getByLabelText('Nombre completo');
    fireEvent.change(nameInput, { target: { value: 'BORRADOR MINIMIZADO' } });
    expect(nameInput).toHaveValue('BORRADOR MINIMIZADO');

    // Minimize onto the floating dock pill and unlock screen interactions.
    fireEvent.click(minimizeBtn);
    expect(drawer).toHaveAttribute('hidden');
    expect(drawer).toHaveClass('hidden');
    expect(screen.queryByTestId('clinical-library-overlay')).not.toBeInTheDocument();

    const dock = screen.getByTestId('clinical-library-minimized-dock');
    expect(dock).toBeVisible();

    // Restore from dock and verify the unsaved input value is intact.
    fireEvent.click(within(dock).getByRole('button', { name: /Restaurar/i }));
    expect(drawer).not.toHaveAttribute('hidden');
    expect(screen.queryByTestId('clinical-library-minimized-dock')).not.toBeInTheDocument();
    expect(nameInput).toHaveValue('BORRADOR MINIMIZADO');
    expect(onClose).not.toHaveBeenCalled();

    // Minimize again and click close on the dock: dirty guard restores drawer and asks confirmation.
    fireEvent.click(within(editor).getByTestId('clinical-library-minimize'));
    const dockAgain = screen.getByTestId('clinical-library-minimized-dock');
    fireEvent.click(within(dockAgain).getByRole('button', { name: /Cerrar/i }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Salir y descartar' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('constrains signature and stamp preview images to compact thumbnail bounds', () => {
    const signature: DocumentSignatureSelection = {
      uid: 'user-1',
      signature: createMockSlot('signature', 'data:image/png;base64,AAAA'),
      stamp: createMockSlot('stamp', 'data:image/png;base64,BBBB'),
      contextKey: 'test',
      hasAnyAsset: true,
      hasLocalOverride: false,
      busy: false,
      failed: false,
      resolvePdfAssets: vi.fn().mockResolvedValue(undefined),
    };

    render(<ClinicalFormSignatureField signature={signature} />);

    const sigImg = screen.getByAltText('Firma seleccionada para el documento');
    const stampImg = screen.getByAltText('Timbre seleccionado para el documento');
    for (const img of [sigImg, stampImg]) {
      expect(img).toHaveClass('clinical-form-signature-preview');
      expect(img).toHaveClass('max-h-11');
      expect(img).toHaveClass('max-w-[148px]');
      expect(img).toHaveClass('object-contain');
    }
  });
});
