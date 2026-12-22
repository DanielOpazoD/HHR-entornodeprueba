// @vitest-environment jsdom
import { ClinicalDocumentIndicationsPanelHeader } from '@/features/clinical-documents/components/ClinicalDocumentIndicationsPanelHeader';
import { ClinicalDocumentIndicationsTabSettings } from '@/features/clinical-documents/components/ClinicalDocumentIndicationsTabSettings';
import { ClinicalDocumentLockBanner } from '@/features/clinical-documents/components/ClinicalDocumentLockBanner';
import { ClinicalDocumentRichTextEditor } from '@/features/clinical-documents/components/ClinicalDocumentRichTextEditor';
import { UIProvider } from '@/context/UIContext';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('ClinicalDocumentIndicationsPanelHeader', () => {
  describe('ClinicalDocumentIndicationsPanelHeader', () => {
    it('renders actions and delegates export, import and close events', () => {
      const onToggleTransferMenu = vi.fn();
      const onExportCatalog = vi.fn();
      const onImportFile = vi.fn();
      const onClose = vi.fn();
      const fileInputRef = {
        current: null,
      } as unknown as React.RefObject<HTMLInputElement>;

      const { container, rerender } = render(
        <ClinicalDocumentIndicationsPanelHeader
          canEdit={true}
          isSavingCustomIndication={false}
          isTransferMenuOpen={false}
          fileInputRef={fileInputRef}
          onToggleTransferMenu={onToggleTransferMenu}
          onExportCatalog={onExportCatalog}
          onImportFile={onImportFile}
          onClose={onClose}
        />
      );

      fireEvent.click(screen.getByLabelText('Importar o exportar mis indicaciones'));
      expect(onToggleTransferMenu).toHaveBeenCalledTimes(1);

      rerender(
        <ClinicalDocumentIndicationsPanelHeader
          canEdit={true}
          isSavingCustomIndication={false}
          isTransferMenuOpen={true}
          fileInputRef={fileInputRef}
          onToggleTransferMenu={onToggleTransferMenu}
          onExportCatalog={onExportCatalog}
          onImportFile={onImportFile}
          onClose={onClose}
        />
      );

      fireEvent.click(screen.getByText('Exportar archivo'));
      fireEvent.click(screen.getByText('Importar archivo'));
      fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, {
        target: { files: [new File(['{}'], 'catalog.json', { type: 'application/json' })] },
      });
      fireEvent.click(screen.getByLabelText('Cerrar panel de indicaciones'));

      expect(onExportCatalog).toHaveBeenCalledTimes(1);
      expect(onImportFile).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('disables import while editing is blocked', () => {
      const fileInputRef = {
        current: {
          click: vi.fn(),
        },
      } as unknown as React.RefObject<HTMLInputElement>;

      render(
        <ClinicalDocumentIndicationsPanelHeader
          canEdit={false}
          isSavingCustomIndication={true}
          isTransferMenuOpen={true}
          fileInputRef={fileInputRef}
          onToggleTransferMenu={vi.fn()}
          onExportCatalog={vi.fn()}
          onImportFile={vi.fn()}
          onClose={vi.fn()}
        />
      );

      expect(screen.getByText('Importar archivo')).toBeDisabled();
    });
  });
});

describe('ClinicalDocumentIndicationsTabSettings', () => {
  const tabs = [
    { id: 'general', label: 'General', items: [] },
    { id: 'farmacos', label: 'Fármacos', items: [] },
  ];

  describe('ClinicalDocumentIndicationsTabSettings', () => {
    it('asks for confirmation before deleting a personal indications tab', async () => {
      const onDeleteTab = vi.fn();

      render(
        <ClinicalDocumentIndicationsTabSettings
          tabs={tabs}
          canEdit={true}
          isSavingCustomIndication={false}
          newTabLabel=""
          editingTabId={null}
          editingTabLabel=""
          onChangeNewTabLabel={vi.fn()}
          onCreateTab={vi.fn()}
          onStartEditingTab={vi.fn()}
          onChangeEditingTabLabel={vi.fn()}
          onSaveTab={vi.fn()}
          onCancelEditingTab={vi.fn()}
          onDeleteTab={onDeleteTab}
        />,
        { wrapper: UIProvider }
      );

      fireEvent.click(screen.getByRole('button', { name: /eliminar pestaña fármacos/i }));

      expect(await screen.findByRole('dialog')).toHaveTextContent(
        '¿Eliminar la pestaña "Fármacos" y sus indicaciones guardadas? Esta acción no se puede deshacer.'
      );
      expect(onDeleteTab).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
      expect(onDeleteTab).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: /eliminar pestaña fármacos/i }));

      fireEvent.click(await screen.findByRole('button', { name: 'Eliminar' }));
      await waitFor(() => expect(onDeleteTab).toHaveBeenCalledExactlyOnceWith('farmacos'));
    });

    it('keeps create, rename and delete tab actions explicit and testable', async () => {
      const onCreateTab = vi.fn();
      const onStartEditingTab = vi.fn();
      const onSaveTab = vi.fn();
      const onCancelEditingTab = vi.fn();
      const onDeleteTab = vi.fn();

      const { rerender } = render(
        <ClinicalDocumentIndicationsTabSettings
          tabs={tabs}
          canEdit={true}
          isSavingCustomIndication={false}
          newTabLabel=""
          editingTabId={null}
          editingTabLabel=""
          onChangeNewTabLabel={vi.fn()}
          onCreateTab={onCreateTab}
          onStartEditingTab={onStartEditingTab}
          onChangeEditingTabLabel={vi.fn()}
          onSaveTab={onSaveTab}
          onCancelEditingTab={onCancelEditingTab}
          onDeleteTab={onDeleteTab}
        />,
        { wrapper: UIProvider }
      );

      expect(screen.getByRole('button', { name: /crear pestaña de indicaciones/i })).toBeDisabled();

      rerender(
        <ClinicalDocumentIndicationsTabSettings
          tabs={tabs}
          canEdit={true}
          isSavingCustomIndication={false}
          newTabLabel="Post operatorio"
          editingTabId={null}
          editingTabLabel=""
          onChangeNewTabLabel={vi.fn()}
          onCreateTab={onCreateTab}
          onStartEditingTab={onStartEditingTab}
          onChangeEditingTabLabel={vi.fn()}
          onSaveTab={onSaveTab}
          onCancelEditingTab={onCancelEditingTab}
          onDeleteTab={onDeleteTab}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /crear pestaña de indicaciones/i }));
      fireEvent.click(screen.getByRole('button', { name: /renombrar pestaña general/i }));
      fireEvent.click(screen.getByRole('button', { name: /eliminar pestaña fármacos/i }));

      expect(onCreateTab).toHaveBeenCalledTimes(1);
      expect(onStartEditingTab).toHaveBeenCalledWith(tabs[0]);
      fireEvent.click(await screen.findByRole('button', { name: 'Eliminar' }));
      await waitFor(() => expect(onDeleteTab).toHaveBeenCalledExactlyOnceWith('farmacos'));
    });

    it('renders save and cancel actions when a tab is being renamed', () => {
      const onSaveTab = vi.fn();
      const onCancelEditingTab = vi.fn();

      render(
        <ClinicalDocumentIndicationsTabSettings
          tabs={tabs}
          canEdit={true}
          isSavingCustomIndication={false}
          newTabLabel=""
          editingTabId="general"
          editingTabLabel="General alta"
          onChangeNewTabLabel={vi.fn()}
          onCreateTab={vi.fn()}
          onStartEditingTab={vi.fn()}
          onChangeEditingTabLabel={vi.fn()}
          onSaveTab={onSaveTab}
          onCancelEditingTab={onCancelEditingTab}
          onDeleteTab={vi.fn()}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /guardar nombre de pestaña general/i }));
      fireEvent.click(screen.getByRole('button', { name: /cancelar edición de pestaña general/i }));

      expect(onSaveTab).toHaveBeenCalledWith('general');
      expect(onCancelEditingTab).toHaveBeenCalledTimes(1);
    });
  });
});

describe('ClinicalDocumentLockBanner', () => {
  describe('ClinicalDocumentLockBanner', () => {
    it('renders nothing when the document is not locked', () => {
      const { container } = render(<ClinicalDocumentLockBanner isLocked={false} />);
      expect(container.firstChild).toBeNull();
    });

    it('explains the episode-close reason and references creating an addenda', () => {
      render(
        <ClinicalDocumentLockBanner
          isLocked
          lockedReason="episode_closed"
          lockedAt="2026-05-04T13:45:00.000Z"
        />
      );

      expect(screen.getByTestId('clinical-document-lock-banner')).toBeInTheDocument();
      expect(screen.getByText(/Documento bloqueado/i)).toBeInTheDocument();
      expect(
        screen.getByText(/quedó bloqueado al cerrarse la hospitalización del paciente/i)
      ).toBeInTheDocument();
      expect(screen.getByText(/crea una addenda en un documento aparte/i)).toBeInTheDocument();
    });

    it('falls back to a generic message when no lock reason is supplied', () => {
      render(<ClinicalDocumentLockBanner isLocked />);
      expect(screen.getByText(/Este documento está bloqueado para edición/i)).toBeInTheDocument();
    });

    it('omits the timestamp suffix when lockedAt is not provided', () => {
      render(<ClinicalDocumentLockBanner isLocked lockedReason="episode_closed" />);
      const message = screen.getByText(
        /quedó bloqueado al cerrarse la hospitalización del paciente/i
      );
      // No "el dd/mm/yyyy hh:mm" suffix
      expect(message.textContent).not.toMatch(/\d{2}\/\d{2}\/\d{4}/);
    });

    it('ignores invalid lockedAt strings instead of rendering NaN', () => {
      render(
        <ClinicalDocumentLockBanner isLocked lockedReason="episode_closed" lockedAt="not-a-date" />
      );
      const message = screen.getByText(
        /quedó bloqueado al cerrarse la hospitalización del paciente/i
      );
      expect(message.textContent).not.toMatch(/NaN/);
      expect(message.textContent).not.toMatch(/Invalid/i);
    });
  });
});

describe('clinicalDocumentRichTextEditorMandatoryList', () => {
  afterEach(() => {
    cleanup();
  });

  const renderEditor = (
    overrides: Partial<React.ComponentProps<typeof ClinicalDocumentRichTextEditor>> = {}
  ) => {
    const onChange = vi.fn();
    const utils = render(
      <ClinicalDocumentRichTextEditor
        sectionId="diagnosticos"
        sectionTitle="Diagnósticos"
        value=""
        emptyTemplate="<ol><li><br></li></ol>"
        mandatoryListType="ol"
        onChange={onChange}
        {...overrides}
      />
    );

    const editor = utils.container.querySelector('[data-section-editor]') as HTMLDivElement | null;
    if (!editor) throw new Error('Editor element not found');
    return { ...utils, editor, onChange };
  };

  const placeCaretAtStartOfFirstLi = (editor: HTMLDivElement): void => {
    const firstLi = editor.querySelector('li');
    if (!firstLi) throw new Error('First <li> not found');
    const range = document.createRange();
    range.selectNodeContents(firstLi);
    range.collapse(true);
    const selection = window.getSelection();
    if (!selection) throw new Error('window.getSelection() returned null');
    selection.removeAllRanges();
    selection.addRange(range);
  };

  describe('ClinicalDocumentRichTextEditor — mandatoryListType guard', () => {
    it('rebuilds the <ol> wrapper when an input event arrives without the mandatory shape', () => {
      const { editor } = renderEditor({ sectionId: 'diagnosticos', mandatoryListType: 'ol' });

      // Simulate the user having destroyed the list (e.g., via a paste, Cut+Replace,
      // or a Ctrl+A + retype that bypassed the keydown guard). The DOM no longer
      // contains an <ol> at all.
      editor.innerHTML = '<div>uno</div><div>dos</div>';
      fireEvent.input(editor);

      expect(editor.innerHTML).toBe('<ol><li>uno</li><li>dos</li></ol>');
    });

    it('rebuilds the <ul> wrapper for the indications section after destruction', () => {
      const { editor } = renderEditor({
        sectionId: 'plan',
        mandatoryListType: 'ul',
        emptyTemplate: '<ul><li><br></li></ul>',
      });

      editor.innerHTML = 'reposo<br>analgesia';
      fireEvent.input(editor);

      expect(editor.innerHTML).toBe('<ul><li>reposo</li><li>analgesia</li></ul>');
    });

    it('restores the empty scaffold when the editor is left blank by an input event', () => {
      const { editor } = renderEditor();

      editor.innerHTML = '';
      fireEvent.input(editor);

      expect(editor.innerHTML).toBe('<ol><li><br></li></ol>');
    });

    it('preventDefaults Backspace at the start of the only empty list item', () => {
      const { editor } = renderEditor();
      editor.innerHTML = '<ol><li><br></li></ol>';
      placeCaretAtStartOfFirstLi(editor);

      const wasNotPrevented = fireEvent.keyDown(editor, { key: 'Backspace' });

      // fireEvent returns `true` when the event was NOT canceled, `false` when it was.
      expect(wasNotPrevented).toBe(false);
      expect(editor.innerHTML).toBe('<ol><li><br></li></ol>');
    });

    it('preventDefaults Delete on the only empty list item', () => {
      const { editor } = renderEditor({ sectionId: 'plan', mandatoryListType: 'ul' });
      editor.innerHTML = '<ul><li><br></li></ul>';
      placeCaretAtStartOfFirstLi(editor);

      const wasNotPrevented = fireEvent.keyDown(editor, { key: 'Delete' });

      expect(wasNotPrevented).toBe(false);
      expect(editor.innerHTML).toBe('<ul><li><br></li></ul>');
    });

    it('lets non-destructive Backspace through (caret in middle of populated item)', () => {
      const { editor } = renderEditor();
      editor.innerHTML = '<ol><li>uno</li><li>dos</li></ol>';
      const secondLi = editor.querySelectorAll('li')[1];
      const range = document.createRange();
      range.selectNodeContents(secondLi);
      range.collapse(false);
      const selection = window.getSelection();
      if (!selection) throw new Error('selection unavailable');
      selection.removeAllRanges();
      selection.addRange(range);

      const wasNotPrevented = fireEvent.keyDown(editor, { key: 'Backspace' });

      // Caret is at end of second LI with content; the guard should not block.
      expect(wasNotPrevented).toBe(true);
    });

    it('does not interfere when no mandatoryListType is configured', () => {
      const { editor } = renderEditor({
        sectionId: 'antecedentes',
        mandatoryListType: null,
        emptyTemplate: null,
      });

      editor.innerHTML = '<div>texto libre</div>';
      fireEvent.input(editor);

      // Without a mandatory shape, the editor's content is left untouched
      // (the controller may normalize whitespace, but the wrapping <ol>/<ul>
      // is never injected here).
      expect(editor.innerHTML).toBe('<div>texto libre</div>');
    });
  });
});
