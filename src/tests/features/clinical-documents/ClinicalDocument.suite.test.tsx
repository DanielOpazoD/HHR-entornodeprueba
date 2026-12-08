// @vitest-environment jsdom
import { ClinicalDocumentFormattingToolbar } from '@/features/clinical-documents/components/ClinicalDocumentFormattingToolbar';
import type { ClinicalDocumentFormattingToolbarProps } from '@/features/clinical-documents/components/ClinicalDocumentFormattingToolbar';
import { ClinicalDocumentIeehPanel } from '@/features/clinical-documents/components/ClinicalDocumentIeehPanel';
import { ClinicalDocumentImageEditor } from '@/features/clinical-documents/components/ClinicalDocumentImageEditor';
import { ClinicalDocumentIndicationsItems } from '@/features/clinical-documents/components/ClinicalDocumentIndicationsItems';
import { createEmptyIeehDraft } from '@/features/clinical-documents/controllers/clinicalDocumentIeehController';
import { createClinicalDocumentDraft } from '@/features/clinical-documents/domain/factories';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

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

  /** Builds default props for the toolbar, allowing partial overrides. */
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

  describe('ClinicalDocumentFormattingToolbar', () => {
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

    // -----------------------------------------------------------------------
    // Undo / Redo
    // -----------------------------------------------------------------------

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

    // -----------------------------------------------------------------------
    // Zoom
    // -----------------------------------------------------------------------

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

    // -----------------------------------------------------------------------
    // Disabled state
    // -----------------------------------------------------------------------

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

    // -----------------------------------------------------------------------
    // Floating panel placement (regression: panel was clipped by the modal
    // header's overflow scroll container and never appeared on screen)
    // -----------------------------------------------------------------------

    it('portals the formatting panel to <body> with fixed positioning so it cannot be clipped', () => {
      const { container } = render(
        <ClinicalDocumentFormattingToolbar {...buildProps({ isFormattingOpen: true })} />
      );

      const panel = document.body.querySelector<HTMLElement>(
        '.clinical-document-global-toolbar-modal'
      );

      expect(panel).not.toBeNull();
      // Rendered outside the toolbar's own subtree (the render container), as a
      // direct child of <body>, so an ancestor's overflow can never hide it.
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
      // jsdom has no layout; give the panel a real width so clamping is exercised.
      Object.defineProperty(panel, 'offsetWidth', { configurable: true, value: 220 });

      // Normal anchor: right edge aligned to the button (left = right - width).
      mockButtonRect(button, { bottom: 100, right: 300 });
      fireEvent(window, new Event('resize'));

      expect(panel.style.position).toBe('fixed');
      expect(panel.style.visibility).toBe('visible');
      expect(panel.style.top).toBe('108px');
      expect(panel.style.left).toBe('80px'); // 300 - 220
      expect(panel.style.right).toBe('auto');
      expect(panel.style.maxHeight).toBe(`${window.innerHeight - 116}px`); // viewport - top - margin

      // Button near the left edge: left is clamped to the viewport margin (not negative).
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
});

describe('ClinicalDocumentIeehPanel', () => {
  const buildDocument = () =>
    createClinicalDocumentDraft({
      templateId: 'epicrisis',
      hospitalId: 'hhr',
      actor: {
        uid: 'u1',
        email: 'doctor@test.com',
        displayName: 'Doctor Test',
        role: 'doctor_urgency',
      },
      episode: {
        patientRut: '11.111.111-1',
        patientName: 'Paciente Test',
        episodeKey: '11.111.111-1__2026-03-06',
        admissionDate: '2026-03-06',
        sourceDailyRecordDate: '2026-03-06',
        sourceBedId: 'R1',
        specialty: 'Cirugía',
      },
      patientFieldValues: {
        nombre: 'Paciente Test',
        rut: '11.111.111-1',
      },
      medico: 'Doctor Test',
      especialidad: 'Cirugía',
    });

  describe('ClinicalDocumentIeehPanel', () => {
    it('starts collapsed even when a saved draft already exists', () => {
      const draft = {
        ...createEmptyIeehDraft(),
        cie10Code: 'A00',
        cie10Description: 'Cólera',
        diagnosticoPrincipal: 'Cólera',
      };

      render(
        <ClinicalDocumentIeehPanel
          document={buildDocument()}
          draft={draft}
          canEdit={true}
          onPatchDraft={vi.fn()}
          onClearDraft={vi.fn()}
        />
      );

      expect(screen.getByRole('button', { name: /egreso estadístico/i })).toBeInTheDocument();
      expect(screen.queryByText(/diagnóstico principal \(cie-10\)/i)).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: /egreso estadístico/i }));

      expect(screen.getByText(/diagnóstico principal \(cie-10\)/i)).toBeInTheDocument();
    });

    it('configures IEEH-only doctor data without changing the epicrisis metadata', async () => {
      const user = userEvent.setup();
      const onPatchDraft = vi.fn();
      const document = buildDocument();

      render(
        <ClinicalDocumentIeehPanel
          document={document}
          draft={createEmptyIeehDraft()}
          canEdit={true}
          onPatchDraft={onPatchDraft}
          onClearDraft={vi.fn()}
        />
      );

      await user.click(screen.getByRole('button', { name: /egreso estadístico/i }));
      expect(screen.getByRole('button', { name: /imprimir ieeh/i })).toBeEnabled();
      await user.click(screen.getByRole('button', { name: /configurar médico ieeh/i }));
      await user.type(screen.getByLabelText(/nombre médico tratante/i), 'Ana María Pérez Soto');
      await user.type(screen.getByLabelText(/especialidad médico tratante/i), 'Cirugía Adulto');
      await user.type(screen.getByLabelText(/rut médico tratante/i), '12.345.678-9');

      expect(onPatchDraft).toHaveBeenLastCalledWith(
        expect.objectContaining({
          tratanteNombreCompleto: 'Ana María Pérez Soto',
          tratanteEspecialidad: 'Cirugía Adulto',
          tratanteRut: '12.345.678-9',
        })
      );
      expect(document.medico).toBe('Doctor Test');
      expect(document.especialidad).toBe('Cirugía');
    });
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

  describe('ClinicalDocumentImageEditor', () => {
    it('renders the alignment toolbar and delete button', () => {
      const img = makeImage();

      render(
        <ClinicalDocumentImageEditor imageElement={img} onUpdate={vi.fn()} onClose={vi.fn()} />
      );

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

      render(
        <ClinicalDocumentImageEditor imageElement={img} onUpdate={vi.fn()} onClose={onClose} />
      );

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

      const handle = container.ownerDocument.querySelector(
        'div.cursor-se-resize'
      ) as HTMLDivElement;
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

      render(
        <ClinicalDocumentImageEditor imageElement={img} onUpdate={vi.fn()} onClose={vi.fn()} />
      );

      const initialCalls = spy.mock.calls.length;

      fireEvent.scroll(window);
      fireEvent(window, new Event('resize'));

      expect(spy.mock.calls.length).toBeGreaterThan(initialCalls);
    });
  });
});

describe('ClinicalDocumentIndicationsItems', () => {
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
});
