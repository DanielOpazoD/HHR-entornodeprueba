// @vitest-environment jsdom
import React, { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  fireEvent,
  render as rtlRender,
  screen,
  within,
  type RenderOptions,
} from '@testing-library/react';
import { DailyRecordProvider } from '@/context/DailyRecordContext';
import { ClinicalLibraryDrawer } from '@/features/clinical-library/components/ClinicalLibraryDrawer';
import {
  ClinicalLibraryDrawerHost,
  ClinicalLibraryQuickAction,
} from '@/features/clinical-library/components/ClinicalLibraryQuickAction';
import { MinimizedFormDock } from '@/components/shared/MinimizedFormDock';
import { ClinicalFormSignatureField } from '@/features/clinical-library/components/tools/forms/SicSignatureField';
import type { DocumentSignatureSelection } from '@/hooks/useDocumentSignatureSelection';
import { createCensusTestDailyRecordValue } from '@/tests/support/censusTestHarness';

const DailyRecordWrapper = ({ children }: { children: React.ReactNode }) => (
  <DailyRecordProvider value={createCensusTestDailyRecordValue({ record: null })}>
    {children}
  </DailyRecordProvider>
);

const render = (ui: React.ReactElement, options?: Omit<RenderOptions, 'wrapper' | 'queries'>) =>
  rtlRender(ui, { ...options, wrapper: DailyRecordWrapper });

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

  it('guards a dirty minimized TransferCoverTool before closing from the dock', async () => {
    const onClose = vi.fn();
    render(<ClinicalLibraryDrawer onClose={onClose} initialToolId="transfer-cover" />);

    const editor = await screen.findByTestId('library-tool-transfer-cover', {}, { timeout: 5000 });
    const textInput = editor.querySelector<HTMLInputElement>('input[type="text"]');
    expect(textInput).not.toBeNull();
    fireEvent.change(textInput!, { target: { value: 'Paciente Carátula' } });

    fireEvent.click(within(editor).getByTestId('clinical-library-minimize'));
    const dock = screen.getByTestId('clinical-library-minimized-dock');
    fireEvent.click(within(dock).getByRole('button', { name: /Cerrar/i }));

    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Salir y descartar' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('stacks multiple minimized form docks inside one shared tray without overlapping', () => {
    const { unmount } = render(
      <>
        <MinimizedFormDock
          title="MEDIF"
          dirty
          onRestore={vi.fn()}
          onClose={vi.fn()}
          testId="dock-one"
        />
        <MinimizedFormDock
          title="Formularios de traslado"
          subtitle="Paciente"
          onRestore={vi.fn()}
          onClose={vi.fn()}
          testId="dock-two"
        />
      </>
    );

    const tray = document.getElementById('hhr-minimized-forms-tray');
    expect(tray).not.toBeNull();
    const dockOne = screen.getByTestId('dock-one');
    const dockTwo = screen.getByTestId('dock-two');
    expect(tray!.contains(dockOne)).toBe(true);
    expect(tray!.contains(dockTwo)).toBe(true);
    expect(tray!.childElementCount).toBe(2);

    unmount();
    expect(document.getElementById('hhr-minimized-forms-tray')).toBeNull();
  });

  it('keeps a minimized draft alive across module switches when the census toolbar unmounts', async () => {
    const ShellHarness = () => {
      const [module, setModule] = useState<'CENSUS' | 'CUDYR'>('CENSUS');
      const [open, setOpen] = useState(false);
      const [minimized, setMinimized] = useState(false);
      const [restoreSignal, setRestoreSignal] = useState(0);
      return (
        <>
          <button
            type="button"
            onClick={() => setModule(m => (m === 'CENSUS' ? 'CUDYR' : 'CENSUS'))}
          >
            Cambiar módulo ({module})
          </button>
          {module === 'CENSUS' && (
            <ClinicalLibraryQuickAction
              isOpen={open}
              isMinimized={minimized}
              onOpenOrRestore={() => {
                if (open && minimized) setRestoreSignal(n => n + 1);
                else setOpen(true);
              }}
            />
          )}
          <ClinicalLibraryDrawerHost
            isOpen={open}
            restoreSignal={restoreSignal}
            onClose={() => {
              setOpen(false);
              setMinimized(false);
            }}
            onMinimizedChange={setMinimized}
          />
        </>
      );
    };

    render(<ShellHarness />);
    fireEvent.click(screen.getByTestId('clinical-library-quick-action'));
    fireEvent.click(
      within(await screen.findByTestId('library-document-medif-latam')).getByRole('button', {
        name: /Completar/i,
      })
    );

    const editor = await screen.findByTestId('library-tool-medif', {}, { timeout: 5000 });
    const nameInput = within(editor).getByLabelText('Nombre completo');
    fireEvent.change(nameInput, { target: { value: 'BORRADOR PERSISTENTE' } });
    fireEvent.click(within(editor).getByTestId('clinical-library-minimize'));

    // Switch from CENSUS to CUDYR: toolbar button unmounts, minimized dock survives.
    fireEvent.click(screen.getByRole('button', { name: /Cambiar módulo/i }));
    expect(screen.queryByTestId('clinical-library-quick-action')).not.toBeInTheDocument();
    const dock = screen.getByTestId('clinical-library-minimized-dock');
    expect(dock).toBeVisible();

    // Restore directly from CUDYR and verify draft text is untouched.
    fireEvent.click(within(dock).getByRole('button', { name: /Restaurar/i }));
    expect(screen.getByTestId('clinical-library-drawer')).not.toHaveAttribute('hidden');
    expect(nameInput).toHaveValue('BORRADOR PERSISTENTE');
  });

  it('preserves a minimized MEDIF draft when opening and closing Calculadoras y apoyo UCI', async () => {
    const DualDrawerHarness = () => {
      const [docsOpen, setDocsOpen] = useState(false);
      const [docsMinimized, setDocsMinimized] = useState(false);
      const [docsRestoreSignal, setDocsRestoreSignal] = useState(0);
      const [icuOpen, setIcuOpen] = useState(false);
      return (
        <>
          <button
            type="button"
            onClick={() => {
              setIcuOpen(false);
              if (docsOpen && docsMinimized) setDocsRestoreSignal(n => n + 1);
              else setDocsOpen(true);
            }}
          >
            Abrir Documentos
          </button>
          <button type="button" onClick={() => setIcuOpen(true)}>
            Abrir UCI
          </button>
          <ClinicalLibraryDrawerHost
            mode="documents"
            isOpen={docsOpen}
            restoreSignal={docsRestoreSignal}
            onClose={() => {
              setDocsOpen(false);
              setDocsMinimized(false);
            }}
            onMinimizedChange={minimized => {
              setDocsMinimized(minimized);
              if (!minimized) setIcuOpen(false);
            }}
          />
          <ClinicalLibraryDrawerHost
            mode="icu"
            isOpen={icuOpen}
            onClose={() => setIcuOpen(false)}
          />
        </>
      );
    };

    render(<DualDrawerHarness />);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir Documentos' }));
    fireEvent.click(
      within(await screen.findByTestId('library-document-medif-latam')).getByRole('button', {
        name: /Completar/i,
      })
    );
    const medifEditor = await screen.findByTestId('library-tool-medif', {}, { timeout: 5000 });
    const nameInput = within(medifEditor).getByLabelText('Nombre completo');
    fireEvent.change(nameInput, { target: { value: 'BORRADOR CON UCI' } });
    fireEvent.click(within(medifEditor).getByTestId('clinical-library-minimize'));

    // Open UCI while MEDIF stays minimized in the dock.
    fireEvent.click(screen.getByRole('button', { name: 'Abrir UCI' }));
    const icuDrawer = await screen.findByTestId('clinical-icu-drawer');
    expect(icuDrawer).toBeVisible();
    const dock = screen.getByTestId('clinical-library-minimized-dock');
    expect(dock).toBeVisible();
    const tray = document.getElementById('hhr-minimized-forms-tray');
    expect(tray).not.toBeNull();
    expect(Number(tray!.style.zIndex)).toBeGreaterThan(Number(icuDrawer.style.zIndex));

    // Restoring MEDIF from the dock closes UCI automatically and preserves the draft.
    fireEvent.click(
      within(dock).getByRole('button', {
        name: /Restaurar/i,
      })
    );
    expect(screen.queryByTestId('clinical-icu-drawer')).not.toBeInTheDocument();
    expect(screen.getByTestId('clinical-library-drawer')).not.toHaveAttribute('hidden');
    expect(nameInput).toHaveValue('BORRADOR CON UCI');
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
