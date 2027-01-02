// @vitest-environment jsdom
import { UIProvider } from '@/context/UIContext';
import {
  ClinicalDocumentFormattingToolbar,
  type ClinicalDocumentFormattingToolbarProps,
} from '@/features/clinical-documents/components/ClinicalDocumentFormattingToolbar';
import { ClinicalDocumentImageEditor } from '@/features/clinical-documents/components/ClinicalDocumentImageEditor';
import { ClinicalDocumentIndicationsItems } from '@/features/clinical-documents/components/ClinicalDocumentIndicationsItems';
import { ClinicalDocumentIndicationsPanelHeader } from '@/features/clinical-documents/components/ClinicalDocumentIndicationsPanel';
import { ClinicalDocumentIndicationsTabSettings } from '@/features/clinical-documents/components/ClinicalDocumentIndicationsTabSettings';
import { ClinicalDocumentRichTextEditor } from '@/features/clinical-documents/components/ClinicalDocumentRichTextEditor';
import { ClinicalDocumentLockBanner } from '@/features/clinical-documents/components/ClinicalDocumentSheet';
import { createClinicalDocumentDraft } from '@/features/clinical-documents/domain/factories';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('ClinicalDocumentFormattingToolbar', () => {
  const selectedDocument = createClinicalDocumentDraft({
    templateId: 'epicrisis',
    hospitalId: 'hhr',
    actor: { uid: 'u1', email: 'a@b.cl', displayName: 'Test', role: 'admin' },
    episode: {
      patientRut: '11.111.111-1',
      patientName: 'Test',
      episodeKey: '11.111.111-1__2026-03-06',
      admissionDate: '2026-03-06',
      sourceDailyRecordDate: '2026-03-06',
      sourceBedId: 'R1',
      specialty: 'Medicina',
    },
    patientFieldValues: {},
    medico: 'Test',
    especialidad: 'Medicina',
  });

  const buildProps = (
    overrides: Partial<ClinicalDocumentFormattingToolbarProps> = {}
  ): ClinicalDocumentFormattingToolbarProps => ({
    selectedDocument,
    canEdit: true,
    formattingDisabled: false,
    isFormattingOpen: false,
    canUndo: false,
    canRedo: false,
    onPrint: vi.fn(),
    onRestoreTemplate: vi.fn(),
    onToggleFormatting: vi.fn(),
    onApplyFormatting: vi.fn(),
    zoom: 100,
    onZoomIn: vi.fn(),
    onZoomOut: vi.fn(),
    ...overrides,
  });

  it('renders formatting actions and delegates commands when formatting is open', () => {
    const onPrint = vi.fn();
    const onRestoreTemplate = vi.fn();
    const onToggleFormatting = vi.fn();
    const onApplyFormatting = vi.fn();

    render(
      <ClinicalDocumentFormattingToolbar
        {...buildProps({
          isFormattingOpen: true,
          onPrint,
          onRestoreTemplate,
          onToggleFormatting,
          onApplyFormatting,
        })}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Formato' }));
    fireEvent.click(screen.getByRole('button', { name: 'Imprimir PDF' }));
    fireEvent.click(screen.getByRole('button', { name: 'Restablecer plantilla' }));
    fireEvent.click(screen.getByRole('button', { name: 'Negrita' }));
    fireEvent.click(screen.getByRole('button', { name: 'Quitar formato' }));

    expect(screen.getByText('Formato de texto')).toBeInTheDocument();
    expect(screen.getByText('Listas y sangría')).toBeInTheDocument();
    for (const groupName of ['Historial', 'Formato', 'Documento', 'Vista']) {
      expect(screen.getByRole('group', { name: groupName })).toHaveAttribute(
        'data-clinical-document-toolbar-cluster'
      );
    }
    expect(screen.getAllByText('Tablas y enlaces')).toHaveLength(1);
    expect(screen.queryByText('Imágenes y anexos')).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Formato' }).closest('[data-formatting-open]')
    ).toHaveAttribute('data-formatting-open', 'true');
    expect(onToggleFormatting).toHaveBeenCalledTimes(1);
    expect(onPrint).toHaveBeenCalledTimes(1);
    expect(onRestoreTemplate).toHaveBeenCalledTimes(1);
    expect(onApplyFormatting).toHaveBeenCalledWith('bold');
    expect(onApplyFormatting).toHaveBeenCalledWith('removeFormat');
  });

  it('dispatches undo/redo commands when buttons are clicked', () => {
    const onApplyFormatting = vi.fn();

    render(
      <ClinicalDocumentFormattingToolbar
        {...buildProps({ canUndo: true, canRedo: true, onApplyFormatting })}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Deshacer' }));
    fireEvent.click(screen.getByRole('button', { name: 'Rehacer' }));

    expect(onApplyFormatting).toHaveBeenCalledWith('undo');
    expect(onApplyFormatting).toHaveBeenCalledWith('redo');
  });

  it('disables undo when canUndo is false', () => {
    render(
      <ClinicalDocumentFormattingToolbar {...buildProps({ canUndo: false, canRedo: true })} />
    );

    expect(screen.getByRole('button', { name: 'Deshacer' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Rehacer' })).not.toBeDisabled();
  });

  it('disables redo when canRedo is false', () => {
    render(
      <ClinicalDocumentFormattingToolbar {...buildProps({ canUndo: true, canRedo: false })} />
    );

    expect(screen.getByRole('button', { name: 'Deshacer' })).not.toBeDisabled();
    expect(screen.getByRole('button', { name: 'Rehacer' })).toBeDisabled();
  });

  it('disables undo/redo when document is locked', () => {
    render(
      <ClinicalDocumentFormattingToolbar
        {...buildProps({
          selectedDocument: { ...selectedDocument, isLocked: true },
          canEdit: false,
          canUndo: true,
          canRedo: true,
        })}
      />
    );

    expect(screen.getByRole('button', { name: 'Deshacer' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Rehacer' })).toBeDisabled();
  });

  it('delegates zoom controls', () => {
    const onZoomIn = vi.fn();
    const onZoomOut = vi.fn();

    render(<ClinicalDocumentFormattingToolbar {...buildProps({ onZoomIn, onZoomOut })} />);

    fireEvent.click(screen.getByRole('button', { name: 'Aumentar zoom' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reducir zoom' }));

    expect(onZoomIn).toHaveBeenCalledTimes(1);
    expect(onZoomOut).toHaveBeenCalledTimes(1);
  });

  it('disables zoom out at minimum and zoom in at maximum', () => {
    const { rerender } = render(
      <ClinicalDocumentFormattingToolbar {...buildProps({ zoom: 60 })} />
    );

    expect(screen.getByRole('button', { name: 'Reducir zoom' })).toBeDisabled();

    rerender(<ClinicalDocumentFormattingToolbar {...buildProps({ zoom: 150 })} />);

    expect(screen.getByRole('button', { name: 'Aumentar zoom' })).toBeDisabled();
  });

  it('disables controls when editing is unavailable', () => {
    render(
      <ClinicalDocumentFormattingToolbar
        {...buildProps({
          selectedDocument: { ...selectedDocument, isLocked: true },
          canEdit: false,
          formattingDisabled: true,
        })}
      />
    );

    expect(screen.getByRole('button', { name: 'Restablecer plantilla' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Formato' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Deshacer' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Rehacer' })).toBeDisabled();
  });

  it('portals the formatting panel to <body> with fixed positioning so it cannot be clipped', () => {
    const { container } = render(
      <ClinicalDocumentFormattingToolbar {...buildProps({ isFormattingOpen: true })} />
    );

    const panel = document.body.querySelector<HTMLElement>(
      '.clinical-document-global-toolbar-modal'
    );

    expect(panel).not.toBeNull();
    expect(container.contains(panel)).toBe(false);
    expect(panel?.parentElement).toBe(document.body);
    expect(panel?.style.position).toBe('fixed');
  });

  it('does not render the formatting panel when closed', () => {
    render(<ClinicalDocumentFormattingToolbar {...buildProps({ isFormattingOpen: false })} />);

    expect(document.body.querySelector('.clinical-document-global-toolbar-modal')).toBeNull();
  });

  const mockButtonRect = (button: HTMLElement, rect: { bottom: number; right: number }) => {
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue({
      bottom: rect.bottom,
      right: rect.right,
      top: rect.bottom - 20,
      left: rect.right - 50,
      width: 50,
      height: 20,
      x: rect.right - 50,
      y: rect.bottom - 20,
      toJSON: () => ({}),
    } as DOMRect);
  };

  it('anchors the panel under the button, clamps both edges, and bounds the height', () => {
    render(<ClinicalDocumentFormattingToolbar {...buildProps({ isFormattingOpen: true })} />);

    const button = screen.getByRole('button', { name: 'Formato' });
    const panel = document.body.querySelector<HTMLElement>(
      '.clinical-document-global-toolbar-modal'
    )!;
    Object.defineProperty(panel, 'offsetWidth', { configurable: true, value: 220 });

    mockButtonRect(button, { bottom: 100, right: 300 });
    fireEvent(window, new Event('resize'));

    expect(panel.style.position).toBe('fixed');
    expect(panel.style.visibility).toBe('visible');
    expect(panel.style.top).toBe('108px');
    expect(panel.style.left).toBe('80px');
    expect(panel.style.right).toBe('auto');
    expect(panel.style.maxHeight).toBe(`${window.innerHeight - 116}px`);

    mockButtonRect(button, { bottom: 100, right: 100 });
    fireEvent(window, new Event('resize'));
    expect(panel.style.left).toBe('8px');
  });

  it('inserts a table through the toolbar dialog', async () => {
    const onInsertHtml = vi.fn();

    render(
      <ClinicalDocumentFormattingToolbar
        {...buildProps({ onInsertHtml, isFormattingOpen: true })}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Insertar tabla' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Insertar' }));

    await waitFor(() => {
      expect(onInsertHtml).toHaveBeenCalledTimes(1);
    });
    expect(onInsertHtml.mock.calls[0]?.[0]).toContain('<table');
  });

  it('inserts a link through the toolbar dialog', async () => {
    const onInsertHtml = vi.fn();

    render(
      <ClinicalDocumentFormattingToolbar
        {...buildProps({ onInsertHtml, isFormattingOpen: true })}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Insertar enlace' }));
    fireEvent.change(await screen.findByLabelText('URL'), {
      target: { value: 'https://hospital.test/protocolo' },
    });
    fireEvent.change(screen.getByLabelText(/Texto visible/i), {
      target: { value: 'Protocolo local' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Insertar' }));

    await waitFor(() => {
      expect(onInsertHtml).toHaveBeenCalledTimes(1);
    });
    expect(onInsertHtml.mock.calls[0]?.[0]).toContain('href="https://hospital.test/protocolo"');
    expect(onInsertHtml.mock.calls[0]?.[0]).toContain('Protocolo local');
  });
});

describe('ClinicalDocumentImageEditor', () => {
  const makeImage = (width = 200, height = 120) => {
    const img = document.createElement('img');
    img.src = 'data:image/png;base64,abc';
    Object.defineProperty(img, 'offsetWidth', { value: width, configurable: true });
    img.getBoundingClientRect = () =>
      ({
        left: 50,
        top: 80,
        right: 50 + width,
        bottom: 80 + height,
        width,
        height,
        x: 50,
        y: 80,
        toJSON: () => ({}),
      }) as DOMRect;
    document.body.appendChild(img);
    return img;
  };

  it('renders the alignment toolbar and delete button', () => {
    const img = makeImage();

    render(<ClinicalDocumentImageEditor imageElement={img} onUpdate={vi.fn()} onClose={vi.fn()} />);

    expect(screen.getByTitle('Alinear izquierda')).toBeInTheDocument();
    expect(screen.getByTitle('Centrar')).toBeInTheDocument();
    expect(screen.getByTitle('Alinear derecha')).toBeInTheDocument();
    expect(screen.getByTitle('Ancho completo')).toBeInTheDocument();
    expect(screen.getByTitle('Eliminar imagen')).toBeInTheDocument();
  });

  it('applies left alignment styles and calls onUpdate', () => {
    const img = makeImage();
    const onUpdate = vi.fn();

    render(
      <ClinicalDocumentImageEditor imageElement={img} onUpdate={onUpdate} onClose={vi.fn()} />
    );

    fireEvent.click(screen.getByTitle('Alinear izquierda'));
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(img.style.display).toBe('block');
    expect(img.style.marginLeft).toBe('0px');
    expect(img.style.marginRight).toBe('auto');
  });

  it('applies center alignment and full-width variants', () => {
    const img = makeImage();
    const onUpdate = vi.fn();

    render(
      <ClinicalDocumentImageEditor imageElement={img} onUpdate={onUpdate} onClose={vi.fn()} />
    );

    fireEvent.click(screen.getByTitle('Centrar'));
    fireEvent.click(screen.getByTitle('Ancho completo'));

    expect(onUpdate).toHaveBeenCalledTimes(2);
  });

  it('removes the image and closes on delete action', () => {
    const img = makeImage();
    const onUpdate = vi.fn();
    const onClose = vi.fn();

    render(
      <ClinicalDocumentImageEditor imageElement={img} onUpdate={onUpdate} onClose={onClose} />
    );

    fireEvent.click(screen.getByTitle('Eliminar imagen'));

    expect(img.isConnected).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onUpdate).toHaveBeenCalledTimes(1);
  });

  it('closes on Escape key and ignores other keys', () => {
    const img = makeImage();
    const onClose = vi.fn();

    render(<ClinicalDocumentImageEditor imageElement={img} onUpdate={vi.fn()} onClose={onClose} />);

    fireEvent.keyDown(document, { key: 'Enter' });
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('starts a resize drag on mousedown and commits on mouseup', () => {
    const img = makeImage(200);
    const onUpdate = vi.fn();

    const { container } = render(
      <ClinicalDocumentImageEditor imageElement={img} onUpdate={onUpdate} onClose={vi.fn()} />
    );

    const handle = container.ownerDocument.querySelector('div.cursor-se-resize') as HTMLDivElement;
    expect(handle).toBeTruthy();

    fireEvent.mouseDown(handle, { clientX: 250 });
    fireEvent(document, new MouseEvent('mousemove', { clientX: 330, bubbles: true }));
    fireEvent(document, new MouseEvent('mouseup', { bubbles: true }));

    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(img.style.width).toMatch(/\d+px/);
  });

  it('refreshes position when the window scrolls or resizes', () => {
    const img = makeImage();
    const spy = vi.spyOn(img, 'getBoundingClientRect');

    render(<ClinicalDocumentImageEditor imageElement={img} onUpdate={vi.fn()} onClose={vi.fn()} />);

    const initialCalls = spy.mock.calls.length;

    fireEvent.scroll(window);
    fireEvent(window, new Event('resize'));

    expect(spy.mock.calls.length).toBeGreaterThan(initialCalls);
  });
});

describe('ClinicalDocumentIndicationsItems', () => {
  it('lets the editor blur normally before inserting a saved indication', () => {
    const onInsertIndication = vi.fn();

    render(
      <ClinicalDocumentIndicationsItems
        items={[{ id: 'item-1', text: 'Reposo relativo', source: 'custom' }]}
        canEdit={true}
        isSavingCustomIndication={false}
        editingItemId={null}
        editingText=""
        onChangeEditingText={vi.fn()}
        onInsertIndication={onInsertIndication}
        onStartEditing={vi.fn()}
        onSaveEdit={vi.fn()}
        onCancelEdit={vi.fn()}
        onDeleteIndication={vi.fn()}
      />
    );

    const insertButton = screen.getByRole('button', { name: /^Reposo relativo$/i });
    const mouseDownEvent = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    insertButton.dispatchEvent(mouseDownEvent);

    expect(mouseDownEvent.defaultPrevented).toBe(false);

    fireEvent.click(insertButton);

    expect(onInsertIndication).toHaveBeenCalledWith('Reposo relativo');
  });
});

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

describe('ClinicalDocumentIndicationsTabSettings', () => {
  const tabs = [
    { id: 'general', label: 'General', items: [] },
    { id: 'farmacos', label: 'Fármacos', items: [] },
  ];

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

      expect(editor.innerHTML).toBe('<div>texto libre</div>');
    });
  });
});
