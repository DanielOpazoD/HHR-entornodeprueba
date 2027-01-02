// @vitest-environment jsdom
import { UIProvider } from '@/context/UIContext';
import { ClinicalUpdateDateTimeHeader } from '@/features/clinical-documents/components/ClinicalDocumentSectionList';
import { ClinicalDocumentSheet } from '@/features/clinical-documents/components/ClinicalDocumentSheet';
import { ClinicalDocumentStatusBar } from '@/features/clinical-documents/components/ClinicalDocumentStatusBar';
import { ClinicalDocumentsSidebar } from '@/features/clinical-documents/components/ClinicalDocumentsSidebar';
import { InlineEditableTitle } from '@/features/clinical-documents/components/InlineEditableTitle';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildDocument as buildSheetDocument,
  buildPersonalIndicationsCatalog,
  buildSheetProps,
  defaultHandlers,
  resetDefaultHandlers,
} from './ClinicalDocumentSheet.testSupport';
import { buildDocument as buildBootstrapDocument } from './useClinicalDocumentWorkspaceBootstrap.fixtures';

describe('ClinicalDocumentSheet personal indications', () => {
  beforeEach(() => {
    resetDefaultHandlers();
  });

  it('shows personal default indications without specialty tabs', async () => {
    const document = buildSheetDocument();
    const personalCatalog = buildPersonalIndicationsCatalog([
      {
        id: 'general',
        label: 'General',
        items: [{ id: 'item-1', text: 'Reposo relativo personalizado', source: 'custom' as const }],
      },
      {
        id: 'farmacos',
        label: 'Fármacos',
        items: [],
      },
    ]);

    render(
      <ClinicalDocumentSheet
        {...buildSheetProps({
          selectedDocument: document,
          indicationsCatalog: personalCatalog,
          isIndicationsPanelOpen: true,
        })}
      />
    );

    expect(screen.getByRole('heading', { name: /mis indicaciones/i })).toBeInTheDocument();
    expect(screen.queryByRole('tablist', { name: /especialidades/i })).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /general/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /fármacos/i })).toBeInTheDocument();
    expect(screen.getByText('Reposo relativo personalizado')).toBeInTheDocument();
    expect(screen.queryByText('Propia')).not.toBeInTheDocument();
  });

  it('allows managing personal indication tabs', async () => {
    const document = buildSheetDocument();
    const personalCatalog = buildPersonalIndicationsCatalog([
      {
        id: 'general',
        label: 'General',
        items: [],
      },
      {
        id: 'farmacos',
        label: 'Fármacos',
        items: [],
      },
    ]);

    render(
      <ClinicalDocumentSheet
        {...buildSheetProps({
          selectedDocument: document,
          indicationsCatalog: personalCatalog,
          isIndicationsPanelOpen: true,
        })}
      />,
      { wrapper: UIProvider }
    );

    expect(screen.queryByLabelText(/nueva pestaña de indicaciones/i)).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /renombrar pestaña general/i })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /eliminar pestaña fármacos/i })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /mover pestaña fármacos a la izquierda/i })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /mover pestaña general a la derecha/i })
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /agregar nueva indicación/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /configurar pestañas/i }));
    fireEvent.change(screen.getByLabelText(/nueva pestaña de indicaciones/i), {
      target: { value: 'Post operatorio' },
    });
    fireEvent.click(screen.getByRole('button', { name: /crear pestaña de indicaciones/i }));
    await waitFor(() => {
      expect(defaultHandlers.createIndicationsTab).toHaveBeenCalledWith('Post operatorio');
    });

    fireEvent.click(screen.getByRole('button', { name: /renombrar pestaña general/i }));
    fireEvent.change(screen.getByDisplayValue('General'), {
      target: { value: 'Generales alta' },
    });
    fireEvent.click(screen.getByRole('button', { name: /guardar nombre de pestaña general/i }));
    await waitFor(() => {
      expect(defaultHandlers.renameIndicationsTab).toHaveBeenCalledWith(
        'general',
        'Generales alta'
      );
    });

    fireEvent.click(screen.getByRole('button', { name: /eliminar pestaña fármacos/i }));
    expect(defaultHandlers.deleteIndicationsTab).not.toHaveBeenCalled();
    expect(await screen.findByRole('dialog')).toHaveTextContent(
      '¿Eliminar la pestaña "Fármacos" y sus indicaciones guardadas? Esta acción no se puede deshacer.'
    );

    fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));
    await waitFor(() =>
      expect(defaultHandlers.deleteIndicationsTab).toHaveBeenCalledWith('farmacos')
    );
  });

  it('allows adding a custom personal indication into the active tab', async () => {
    const document = buildSheetDocument();
    const personalCatalog = buildPersonalIndicationsCatalog(
      [
        {
          id: 'farmacos',
          label: 'Fármacos',
          items: [],
        },
      ],
      'farmacos'
    );

    render(
      <ClinicalDocumentSheet
        {...buildSheetProps({
          selectedDocument: document,
          indicationsCatalog: personalCatalog,
          isIndicationsPanelOpen: true,
        })}
      />
    );

    expect(screen.queryByLabelText(/agregar propia/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /agregar nueva indicación/i }));
    fireEvent.change(screen.getByLabelText(/agregar propia/i), {
      target: { value: 'Curación diaria de herida' },
    });
    fireEvent.click(screen.getByRole('button', { name: /agregar\+/i }));

    await waitFor(() => {
      expect(defaultHandlers.addCustomIndication).toHaveBeenCalledWith(
        'farmacos',
        'Curación diaria de herida'
      );
    });
  });

  it('allows editing and deleting personal indications', async () => {
    const document = buildSheetDocument();
    const personalCatalog = buildPersonalIndicationsCatalog(
      [
        {
          id: 'postop',
          label: 'Post operatorio',
          items: [
            { id: 'personal-1', text: 'Reposo personalizado', source: 'custom' as const },
            { id: 'personal-2', text: 'Control personalizado', source: 'custom' as const },
          ],
        },
      ],
      'postop'
    );

    render(
      <ClinicalDocumentSheet
        {...buildSheetProps({
          selectedDocument: document,
          indicationsCatalog: personalCatalog,
          isIndicationsPanelOpen: true,
        })}
      />
    );

    fireEvent.click(
      screen.getByRole('button', { name: /editar indicación reposo personalizado/i })
    );
    fireEvent.change(screen.getByDisplayValue('Reposo personalizado'), {
      target: { value: 'Reposo en domicilio' },
    });
    fireEvent.click(
      screen.getByRole('button', { name: /guardar indicación reposo personalizado/i })
    );

    await waitFor(() => {
      expect(defaultHandlers.updateIndication).toHaveBeenCalledWith(
        'postop',
        'personal-1',
        'Reposo en domicilio'
      );
    });

    fireEvent.click(
      screen.getByRole('button', { name: /^Eliminar indicación Control personalizado$/i })
    );

    await waitFor(() => {
      expect(defaultHandlers.deleteIndication).toHaveBeenCalledWith('postop', 'personal-2');
    });
  });

  it('inserts a personal indication without changing unified plan into structured sections', () => {
    const document = buildSheetDocument();
    const unifiedDocument = {
      ...document,
      sections: document.sections.map(section =>
        section.id === 'plan'
          ? { ...section, layout: 'unified' as const, content: '<div>Indicaciones previas</div>' }
          : section
      ),
    };
    const personalCatalog = buildPersonalIndicationsCatalog([
      {
        id: 'general',
        label: 'General',
        items: [{ id: 'item-reposo', text: 'Reposo Absoluto', source: 'custom' as const }],
      },
    ]);

    render(
      <ClinicalDocumentSheet
        {...buildSheetProps({
          selectedDocument: unifiedDocument,
          indicationsCatalog: personalCatalog,
          isIndicationsPanelOpen: true,
        })}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /^Reposo Absoluto$/i }));

    expect(defaultHandlers.patchSection).toHaveBeenCalledWith(
      'plan',
      expect.stringContaining('- Reposo Absoluto')
    );
    expect(defaultHandlers.patchSection).toHaveBeenCalledWith(
      'plan',
      expect.not.stringContaining('Indicaciones farmacológicas')
    );
  });
});

describe('ClinicalDocumentStatusBar', () => {
  const defaultStatusProps = {
    hasLocalDraftChanges: false,
  };

  it('always renders the autosave indicator in a reserved slot, idle when there are no changes', () => {
    render(
      <ClinicalDocumentStatusBar
        {...defaultStatusProps}
        hasLocalDraftChanges={false}
        isSaving={false}
      />
    );

    const indicator = screen.getByRole('status');
    expect(indicator).toHaveAttribute('data-autosave-phase', 'idle');
    expect(indicator).toHaveAccessibleName(/sin cambios pendientes/i);
    expect(screen.queryByText(/actualización remota pendiente/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /recargar remoto/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /descartar local/i })).not.toBeInTheDocument();
  });

  it('switches the autosave indicator to a dirty state when there are local changes', () => {
    render(
      <ClinicalDocumentStatusBar
        {...defaultStatusProps}
        hasLocalDraftChanges={true}
        isSaving={false}
      />
    );

    const indicator = screen.getByRole('status');
    expect(indicator).toHaveAttribute('data-autosave-phase', 'dirty');
    expect(indicator).toHaveAccessibleName(/cambios locales sin guardar/i);
    expect(screen.queryByText(/actualización remota pendiente/i)).not.toBeInTheDocument();
  });

  it('switches the autosave indicator to a saving state while a write is in flight', () => {
    render(
      <ClinicalDocumentStatusBar
        {...defaultStatusProps}
        hasLocalDraftChanges={true}
        isSaving={true}
      />
    );

    const indicator = screen.getByRole('status');
    expect(indicator).toHaveAttribute('data-autosave-phase', 'saving');
    expect(indicator).toHaveAccessibleName(/guardando cambios/i);
  });

  it('exposes the saved timestamp in the autosave indicator once persistence completes', () => {
    render(
      <ClinicalDocumentStatusBar
        {...defaultStatusProps}
        hasLocalDraftChanges={false}
        isSaving={false}
        lastSavedAt="2026-03-06T10:30:00.000Z"
      />
    );

    const indicator = screen.getByRole('status');
    expect(indicator).toHaveAttribute('data-autosave-phase', 'saved');
    expect(indicator).toHaveAccessibleName(/cambios guardados a las \d{2}:\d{2}/i);
  });

  it('shows an alert state with a retry button when autosave fails', () => {
    const onRetryAutosave = vi.fn();
    render(
      <ClinicalDocumentStatusBar
        {...defaultStatusProps}
        hasLocalDraftChanges={true}
        isSaving={false}
        autosaveError="Sin conexión a internet"
        onRetryAutosave={onRetryAutosave}
      />
    );

    const alert = screen.getByRole('alert');
    expect(alert).toHaveAttribute('data-autosave-phase', 'error');
    fireEvent.click(screen.getByRole('button', { name: /reintentar/i }));
    expect(onRetryAutosave).toHaveBeenCalledTimes(1);
  });
});

describe('ClinicalDocumentsSidebar version history', () => {
  it('restores one section from a version history snapshot', () => {
    const document = {
      ...buildBootstrapDocument(),
      currentVersion: 2,
      versionHistory: [
        {
          version: 2,
          savedAt: '2026-04-24T10:00:00.000Z',
          savedBy: {
            uid: 'u1',
            email: 'doctor@test.com',
            displayName: 'Doctor Test',
            role: 'doctor_urgency',
          },
          reason: 'manual' as const,
          changedSectionIds: ['evolucion'],
          sectionSnapshots: [
            {
              sectionId: 'evolucion',
              title: 'Evolución clínica',
              content: 'Texto anterior de evolución.',
              order: 1,
            },
          ],
        },
        {
          version: 1,
          savedAt: '2026-04-24T09:00:00.000Z',
          savedBy: {
            uid: 'u1',
            email: 'doctor@test.com',
            displayName: 'Doctor Test',
            role: 'doctor_urgency',
          },
          reason: 'manual' as const,
          sectionSnapshots: [
            {
              sectionId: 'evolucion',
              title: 'Evolución clínica',
              content: 'Texto base de evolución.',
              order: 1,
            },
          ],
        },
      ],
    };
    const onRestoreVersionSection = vi.fn();

    render(
      <ClinicalDocumentsSidebar
        canEdit={true}
        canDelete={false}
        readOnlyMessage={null}
        patientName="Paciente Test"
        templates={[{ id: 'epicrisis', name: 'Epicrisis' }]}
        selectedTemplateId="epicrisis"
        onSelectTemplate={() => {}}
        onCreateDocument={() => {}}
        documents={[document]}
        selectedDocumentId={document.id}
        onSelectDocument={() => {}}
        onDuplicateDocument={() => {}}
        onDeleteDocument={() => {}}
        onRestoreVersionSection={onRestoreVersionSection}
      />
    );

    fireEvent.click(screen.getByTitle(/ver historial de versiones/i));
    fireEvent.click(screen.getByRole('button', { name: /restaurar evolución clínica/i }));

    expect(onRestoreVersionSection).toHaveBeenCalledWith({
      sectionId: 'evolucion',
      title: 'Evolución clínica',
      content: 'Texto anterior de evolución.',
    });
  });

  it('does not show section-level changes when the latest version has no comparable snapshot', () => {
    const document = {
      ...buildBootstrapDocument(),
      currentVersion: 2,
      sections: [
        {
          id: 'evolucion',
          title: 'Evolución clínica',
          content: 'Contenido actual recuperable.',
          order: 1,
        },
      ],
      versionHistory: [
        {
          version: 2,
          savedAt: '2026-04-25T09:40:00.000Z',
          savedBy: {
            uid: 'u1',
            email: 'doctor@test.com',
            displayName: 'Doctor Test',
            role: 'doctor_urgency',
          },
          reason: 'autosave' as const,
        },
      ],
    };

    render(
      <ClinicalDocumentsSidebar
        canEdit={true}
        canDelete={false}
        readOnlyMessage={null}
        patientName="Paciente Test"
        templates={[{ id: 'epicrisis', name: 'Epicrisis' }]}
        selectedTemplateId="epicrisis"
        onSelectTemplate={() => {}}
        onCreateDocument={() => {}}
        documents={[document]}
        selectedDocumentId={document.id}
        onSelectDocument={() => {}}
        onDuplicateDocument={() => {}}
        onDeleteDocument={() => {}}
      />
    );

    fireEvent.click(screen.getByTitle(/ver historial de versiones/i));

    expect(screen.queryByText('Cambios')).not.toBeInTheDocument();
    expect(screen.queryByText('Evolución clínica')).not.toBeInTheDocument();
    expect(screen.queryByText(/versión sin detalle por sección/i)).not.toBeInTheDocument();
  });
});

describe('ClinicalUpdateDateTimeHeader', () => {
  it('renders date in DD/MM/YYYY display format with time', () => {
    render(
      <ClinicalUpdateDateTimeHeader
        sectionId="s-1"
        date="2026-04-17"
        time="08:30"
        canEdit={false}
      />
    );

    expect(screen.getByText(/17\/04\/2026, 08:30/)).toBeInTheDocument();
  });

  it('passes through malformed dates unchanged and omits the comma separator when time is missing', () => {
    render(<ClinicalUpdateDateTimeHeader sectionId="s-1" date="not-iso" canEdit={false} />);

    expect(screen.getByText('not-iso')).toBeInTheDocument();
  });

  it('renders an empty span when neither date nor time are provided', () => {
    const { container } = render(<ClinicalUpdateDateTimeHeader sectionId="s-1" canEdit={false} />);

    const span = container.querySelector('span');
    expect(span?.textContent).toBe('');
  });

  it('does not switch to edit mode when canEdit is false', () => {
    render(
      <ClinicalUpdateDateTimeHeader
        sectionId="s-1"
        date="2026-04-17"
        time="08:30"
        canEdit={false}
      />
    );

    fireEvent.click(screen.getByText(/17\/04\/2026/));
    expect(screen.queryByDisplayValue('2026-04-17')).not.toBeInTheDocument();
  });

  it('switches to edit mode on click when canEdit, and fires onPatchDate and onPatchTime', () => {
    const onPatchDate = vi.fn();
    const onPatchTime = vi.fn();

    render(
      <ClinicalUpdateDateTimeHeader
        sectionId="s-42"
        date="2026-04-17"
        time="08:30"
        canEdit
        onPatchDate={onPatchDate}
        onPatchTime={onPatchTime}
      />
    );

    fireEvent.click(screen.getByText(/17\/04\/2026/));

    const dateInput = screen.getByDisplayValue('2026-04-17') as HTMLInputElement;
    fireEvent.change(dateInput, { target: { value: '2026-04-18' } });
    expect(onPatchDate).toHaveBeenCalledWith('s-42', '2026-04-18');

    const timeInput = screen.getByDisplayValue('08:30') as HTMLInputElement;
    fireEvent.change(timeInput, { target: { value: '09:15' } });
    expect(onPatchTime).toHaveBeenCalledWith('s-42', '09:15');
  });

  it('returns to display mode on blur', () => {
    render(<ClinicalUpdateDateTimeHeader sectionId="s-1" date="2026-04-17" time="08:30" canEdit />);

    fireEvent.click(screen.getByText(/17\/04\/2026/));
    const dateInput = screen.getByDisplayValue('2026-04-17');

    fireEvent.blur(dateInput);

    expect(screen.queryByDisplayValue('2026-04-17')).not.toBeInTheDocument();
    expect(screen.getByText(/17\/04\/2026/)).toBeInTheDocument();
  });

  it.each(['{Enter}', ' '])('opens date/time editing with %s after tabbing', async key => {
    const user = userEvent.setup();
    render(
      <ClinicalUpdateDateTimeHeader
        sectionId="synthetic-section"
        date="2026-04-17"
        time="08:30"
        canEdit
      />
    );
    await user.tab();
    expect(screen.getByRole('button', { name: /Editar fecha y hora/ })).toHaveFocus();
    await user.keyboard(key);
    expect(screen.getByLabelText('Fecha')).toHaveFocus();
    await user.tab();
    expect(screen.getByLabelText('Hora')).toHaveFocus();
  });

  it('labels both date and time fields and preserves their section when editing', async () => {
    const user = userEvent.setup();
    const onPatchDate = vi.fn();
    const onPatchTime = vi.fn();
    render(
      <ClinicalUpdateDateTimeHeader
        sectionId="synthetic-section"
        date="2026-04-17"
        time="08:30"
        canEdit
        onPatchDate={onPatchDate}
        onPatchTime={onPatchTime}
      />
    );
    await user.click(screen.getByText('17/04/2026, 08:30'));
    fireEvent.change(screen.getByLabelText('Fecha'), { target: { value: '2026-04-18' } });
    fireEvent.change(screen.getByLabelText('Hora'), { target: { value: '09:15' } });
    expect(onPatchDate).toHaveBeenCalledExactlyOnceWith('synthetic-section', '2026-04-18');
    expect(onPatchTime).toHaveBeenCalledExactlyOnceWith('synthetic-section', '09:15');
  });

  it('does not offer keyboard editing in read-only mode', async () => {
    const user = userEvent.setup();
    render(
      <ClinicalUpdateDateTimeHeader
        sectionId="synthetic-section"
        date="2026-04-17"
        time="08:30"
        canEdit={false}
      />
    );
    await user.tab();
    await user.keyboard('{Enter} ');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Fecha')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Hora')).not.toBeInTheDocument();
  });
});

describe('InlineEditableTitle', () => {
  it('activates editing and commits trimmed values on blur', () => {
    const onChange = vi.fn();
    const onActivate = vi.fn();
    const onDeactivate = vi.fn();

    render(
      <InlineEditableTitle
        value="Título actual"
        onChange={onChange}
        onActivate={onActivate}
        onDeactivate={onDeactivate}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Título actual' }));
    const input = screen.getByDisplayValue('Título actual');
    fireEvent.change(input, { target: { value: '  Título editado  ' } });
    fireEvent.blur(input);

    expect(onActivate).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('Título editado');
    expect(onDeactivate).toHaveBeenCalledTimes(1);
  });

  it('restores the original value on escape and renders as text when disabled', () => {
    const onChange = vi.fn();
    const onDeactivate = vi.fn();

    const { rerender } = render(
      <InlineEditableTitle value="Título actual" onChange={onChange} onDeactivate={onDeactivate} />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Título actual' }));
    const input = screen.getByDisplayValue('Título actual');
    fireEvent.change(input, { target: { value: 'Temporal' } });
    fireEvent.keyDown(input, { key: 'Escape' });

    expect(onChange).not.toHaveBeenCalled();
    expect(onDeactivate).toHaveBeenCalledTimes(1);

    rerender(<InlineEditableTitle value="Solo lectura" onChange={onChange} disabled={true} />);
    expect(screen.getByText('Solo lectura')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Solo lectura' })).not.toBeInTheDocument();
  });
});
