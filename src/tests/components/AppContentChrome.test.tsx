// @vitest-environment jsdom
import React from 'react';
import { createPortal } from 'react-dom';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi, beforeAll } from 'vitest';
import { useCensusToolbarMenuTarget } from '@/context/CensusToolbarMenuTargetContext';
import {
  createShellRuntimeMock,
  createShellUiMock,
  flushLazyBypassComponents,
} from './appContentTestUtils';

vi.mock('@/components/ui/lazyWithRetry', async () => {
  const { createLazyWithRetryBypass } = await import('./appContentTestUtils');
  return createLazyWithRetryBypass();
});

import { AppContentChrome } from '@/components/layout/app-content/AppContentChrome';

const mockDateStrip = vi.fn();
const mockNavbar = vi.fn();

vi.mock('@/components/layout/Navbar', () => ({
  Navbar: (props: unknown) => {
    mockNavbar(props);
    return <div data-testid="navbar">Navbar</div>;
  },
}));

vi.mock('@/components/layout/DateStrip', () => ({
  DateStrip: (props: unknown) => {
    mockDateStrip(props);
    return <div data-testid="datestrip">DateStrip</div>;
  },
}));

vi.mock('@/features/census/components/global-search/GlobalPatientSearchModal', () => ({
  GlobalPatientSearchModal: () => <div data-testid="patient-search-modal">PatientSearchModal</div>,
}));

beforeAll(flushLazyBypassComponents);

describe('AppContentChrome', () => {
  const ui = createShellUiMock();
  const runtime = createShellRuntimeMock();

  it('registers Ctrl/Cmd+K before the lazy dialogs load and removes it on unmount', () => {
    const shell = createShellUiMock();
    const { unmount } = render(<AppContentChrome ui={shell} runtime={runtime} />);
    fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
    fireEvent.keyDown(document, { key: 'k', metaKey: true });
    expect(shell.patientSearchModal.toggle).toHaveBeenCalledTimes(2);
    unmount();
    fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
    expect(shell.patientSearchModal.toggle).toHaveBeenCalledTimes(2);
  });

  it('toggles the search once per press, with Caps Lock or Shift, and yields to a focused editor', () => {
    const shell = createShellUiMock();
    render(<AppContentChrome ui={shell} runtime={runtime} />);
    // Handled presses keep the browser's own Ctrl/Cmd+K (address bar search) away.
    expect(fireEvent.keyDown(document, { key: 'K', ctrlKey: true })).toBe(false);
    expect(fireEvent.keyDown(document, { key: 'K', metaKey: true, shiftKey: true })).toBe(false);
    expect(shell.patientSearchModal.toggle).toHaveBeenCalledTimes(2);

    // Holding the keys must not flicker the dialog open and closed.
    expect(fireEvent.keyDown(document, { key: 'k', metaKey: true, repeat: true })).toBe(true);
    // An editor that already took the shortcut (for example, insert link) keeps it.
    const editor = document.createElement('div');
    document.body.append(editor);
    editor.addEventListener('keydown', event => event.preventDefault());
    fireEvent.keyDown(editor, { key: 'k', ctrlKey: true });
    editor.remove();
    // Plain typing and other modified letters are not the shortcut.
    fireEvent.keyDown(document, { key: 'k' });
    fireEvent.keyDown(document, { key: 'j', ctrlKey: true });
    expect(shell.patientSearchModal.toggle).toHaveBeenCalledTimes(2);
  });

  it('gives patient search one owner in the census: the date bar, not the options menu', () => {
    render(<AppContentChrome ui={ui} runtime={runtime} />);
    const props = mockDateStrip.mock.lastCall?.[0] as Record<string, unknown> & {
      trailingActions?: React.ReactNode;
    };
    expect(props.currentModule).toBe('CENSUS');
    expect(props.onOpenPatientSearch).toBe(ui.patientSearchModal.open);
    expect(props).not.toHaveProperty('hideQuickActions');
    render(<>{props.trailingActions}</>);
    fireEvent.click(screen.getByRole('button', { name: 'Más opciones del censo' }));
    const menu = screen.getByRole('group', { name: 'Opciones del censo' });
    expect(within(menu).queryByRole('button', { name: /Buscar/ })).not.toBeInTheDocument();
  });

  it('groups the options menu into clinical views, clinical tools and day tools without removed entries', () => {
    const onOpenIcu = vi.fn();
    const ToolsEntry = () => {
      const target = useCensusToolbarMenuTarget();
      return target
        ? createPortal(
            <>
              <button data-census-menu-action>Crear entrega de turno médica</button>
              <button data-census-menu-action>Limpiar datos del día</button>
            </>,
            target
          )
        : null;
    };
    render(
      <AppContentChrome
        ui={ui}
        runtime={runtime}
        onOpenIcu={onOpenIcu}
        renderModuleRouter={() => <ToolsEntry />}
      />
    );
    const trailing = (mockDateStrip.mock.lastCall?.[0] as { trailingActions?: React.ReactNode })
      .trailingActions;
    render(<>{trailing}</>);
    fireEvent.click(screen.getByRole('button', { name: 'Más opciones del censo' }));
    const menu = screen.getByRole('group', { name: 'Opciones del censo' });
    const names = (section: string) =>
      within(within(menu).getByRole('group', { name: section }))
        .getAllByRole('button')
        .map(button => button.textContent);
    expect(names('Vistas clínicas')).toEqual([
      'CUDYR · control diario',
      'Documentos para auditoría',
    ]);
    const clinicalTools = within(menu).getByRole('group', { name: 'Herramientas clínicas' });
    expect(
      within(clinicalTools).getByRole('button', { name: 'Calculadoras y apoyo UCI' })
    ).toBeInTheDocument();
    expect(within(clinicalTools).getByRole('link', { name: 'Pendientes Eloísa' })).toHaveAttribute(
      'href',
      '/documentos/pendientes'
    );
    expect(within(clinicalTools).getByRole('link', { name: 'Recetas' })).toHaveAttribute(
      'href',
      '/recetas/visor'
    );
    expect(names('Herramientas del día')).toEqual([
      'Crear entrega de turno médica',
      'Limpiar datos del día',
    ]);
    expect(within(menu).getByRole('button', { name: 'CUDYR · control diario' })).toHaveFocus();

    fireEvent.click(
      within(clinicalTools).getByRole('button', { name: 'Calculadoras y apoyo UCI' })
    );
    expect(onOpenIcu).toHaveBeenCalledTimes(1);
  });

  it('exposes clinical tools in the options menu for hospital nurses while hiding them from viewers', () => {
    const onOpenIcu = vi.fn();
    const nurseRuntime = createShellRuntimeMock({
      auth: { ...runtime.auth, role: 'nurse_hospital' },
    });
    const nurseView = render(
      <AppContentChrome ui={ui} runtime={nurseRuntime} onOpenIcu={onOpenIcu} />
    );
    const nurseTrailing = (
      mockDateStrip.mock.lastCall?.[0] as { trailingActions?: React.ReactNode }
    ).trailingActions;
    const nurseMenuView = render(<>{nurseTrailing}</>);
    fireEvent.click(screen.getByRole('button', { name: 'Más opciones del censo' }));
    const nurseMenu = screen.getByRole('group', { name: 'Opciones del censo' });
    expect(
      within(nurseMenu).getByRole('button', { name: 'Documentos para auditoría' })
    ).toBeInTheDocument();
    expect(
      within(nurseMenu).getByRole('button', { name: 'Calculadoras y apoyo UCI' })
    ).toBeInTheDocument();
    expect(within(nurseMenu).getByRole('link', { name: 'Pendientes Eloísa' })).toBeInTheDocument();
    expect(within(nurseMenu).getByRole('link', { name: 'Recetas' })).toBeInTheDocument();
    nurseMenuView.unmount();
    nurseView.unmount();

    const viewerRuntime = createShellRuntimeMock({
      auth: { ...runtime.auth, role: 'viewer' },
    });
    render(<AppContentChrome ui={ui} runtime={viewerRuntime} onOpenIcu={onOpenIcu} />);
    const viewerTrailing = (
      mockDateStrip.mock.lastCall?.[0] as { trailingActions?: React.ReactNode }
    ).trailingActions;
    render(<>{viewerTrailing}</>);
    fireEvent.click(screen.getByRole('button', { name: 'Más opciones del censo' }));
    const viewerMenu = screen.getByRole('group', { name: 'Opciones del censo' });
    expect(
      within(viewerMenu).queryByRole('button', { name: 'Documentos para auditoría' })
    ).not.toBeInTheDocument();
    expect(
      within(viewerMenu).queryByRole('link', { name: 'Pendientes Eloísa' })
    ).not.toBeInTheDocument();
    expect(within(viewerMenu).queryByRole('link', { name: 'Recetas' })).not.toBeInTheDocument();
    expect(
      within(viewerMenu).getByRole('button', { name: 'Calculadoras y apoyo UCI' })
    ).toBeInTheDocument();
  });

  it('renders chrome in normal mode', () => {
    render(
      <AppContentChrome
        ui={ui}
        runtime={runtime}
        onOpenCensusDate={vi.fn()}
        renderBookmarkBar={() => <div data-testid="bookmark-bar">BookmarkBar</div>}
        renderModuleRouter={(_ui, shell) => (
          <div
            data-testid="app-router"
            data-has-open-date={String(Boolean(shell.onOpenCensusDate))}
          >
            AppRouter
          </div>
        )}
      />
    );

    expect(screen.getByTestId('navbar')).toBeInTheDocument();
    expect(screen.getByTestId('datestrip')).toBeInTheDocument();
    expect(screen.getByTestId('bookmark-bar')).toBeInTheDocument();
    expect(screen.getByTestId('app-router')).toBeInTheDocument();
    expect(screen.getByTestId('app-router')).toHaveAttribute('data-has-open-date', 'true');
  });

  it('keeps census export actions only on allowed census views', () => {
    const { rerender } = render(
      <AppContentChrome ui={ui} runtime={runtime} onOpenCensusDate={vi.fn()} />
    );

    expect(mockDateStrip).toHaveBeenLastCalledWith(
      expect.objectContaining({
        onExportExcel: expect.any(Function),
        onConfigureEmail: expect.any(Function),
      })
    );

    rerender(
      <AppContentChrome
        ui={createShellUiMock({ currentModule: 'CUDYR' })}
        runtime={runtime}
        onOpenCensusDate={vi.fn()}
      />
    );

    expect(mockDateStrip).toHaveBeenLastCalledWith(
      expect.objectContaining({
        onExportExcel: undefined,
        onConfigureEmail: undefined,
      })
    );
  });

  it('mounts the census trailing actions only in the daily census module', () => {
    const renderCensusTrailingActions = vi.fn(() => <span>Documentos</span>);
    const readTrailing = () =>
      (mockDateStrip.mock.lastCall?.[0] as { trailingActions?: React.ReactNode }).trailingActions;

    const { rerender } = render(
      <AppContentChrome
        ui={ui}
        runtime={runtime}
        onOpenCensusDate={vi.fn()}
        renderCensusTrailingActions={renderCensusTrailingActions}
      />
    );
    const trailing = readTrailing();
    expect(trailing).toBeTruthy();
    expect(renderCensusTrailingActions).toHaveBeenCalledTimes(1);
    const trailingView = render(<>{trailing}</>);
    expect(screen.getByText('Documentos')).toBeInTheDocument();
    trailingView.unmount();

    renderCensusTrailingActions.mockClear();
    rerender(
      <AppContentChrome
        ui={createShellUiMock({ currentModule: 'NURSING_HANDOFF' })}
        runtime={runtime}
        onOpenCensusDate={vi.fn()}
        renderCensusTrailingActions={renderCensusTrailingActions}
      />
    );
    expect(renderCensusTrailingActions).not.toHaveBeenCalled();
    expect(readTrailing()).toBeUndefined();
  });

  it('keeps Camas, Conflictos HHR, Explorador clínico and Resultados nuevos out of the census options menu', () => {
    render(<AppContentChrome ui={ui} runtime={runtime} onOpenCensusDate={vi.fn()} />);
    const trailing = (mockDateStrip.mock.lastCall?.[0] as { trailingActions?: React.ReactNode })
      .trailingActions;
    render(<>{trailing}</>);

    fireEvent.click(screen.getByRole('button', { name: 'Más opciones del censo' }));
    const menu = screen.getByRole('group', { name: 'Opciones del censo' });
    expect(within(menu).queryByRole('button', { name: 'Camas' })).not.toBeInTheDocument();
    expect(within(menu).queryByRole('button', { name: 'Conflictos HHR' })).not.toBeInTheDocument();
    expect(within(menu).queryByText('Explorador clínico')).not.toBeInTheDocument();
    expect(within(menu).queryByText('Resultados nuevos')).not.toBeInTheDocument();
    expect(within(menu).queryByText('MMRAD')).not.toBeInTheDocument();
    expect(within(menu).queryByText('Laboratorio')).not.toBeInTheDocument();
    expect(within(menu).queryByTitle('Lab (cargando...)')).not.toBeInTheDocument();
  });
});
