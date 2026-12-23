// @vitest-environment jsdom
import React from 'react';
import { createPortal } from 'react-dom';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi, beforeAll } from 'vitest';
import {
  useCensusToolbarMenuTarget,
  useCensusToolbarMenuViewsTarget,
} from '@/context/CensusToolbarMenuTargetContext';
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

  it('groups the options menu into clinical views and day tools, with the census entries', () => {
    const ViewsEntry = () => {
      const target = useCensusToolbarMenuViewsTarget();
      return target
        ? createPortal(<button data-census-menu-action>Explorador clínico</button>, target)
        : null;
    };
    const ToolsEntry = () => {
      const target = useCensusToolbarMenuTarget();
      return target
        ? createPortal(<button data-census-menu-action>Limpiar datos del día</button>, target)
        : null;
    };
    render(
      <AppContentChrome
        ui={ui}
        runtime={runtime}
        renderConflictQuickAction={() => <button data-census-menu-action>Conflictos HHR</button>}
        renderModuleRouter={() => (
          <>
            <ViewsEntry />
            <ToolsEntry />
          </>
        )}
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
    expect(names('Vistas clínicas')).toEqual(['CUDYR · control diario', 'Explorador clínico']);
    expect(names('Herramientas del día')).toEqual([
      'Camas',
      'Conflictos HHR',
      'Limpiar datos del día',
    ]);
    expect(within(menu).getByRole('button', { name: 'CUDYR · control diario' })).toHaveFocus();
  });

  it('keeps the admin conflict entry inside the options menu only', () => {
    render(
      <AppContentChrome
        ui={ui}
        runtime={runtime}
        renderConflictQuickAction={() => <button data-census-menu-action>Conflictos HHR</button>}
      />
    );
    const trailing = (mockDateStrip.mock.lastCall?.[0] as { trailingActions?: React.ReactNode })
      .trailingActions;
    render(<>{trailing}</>);
    expect(screen.queryByRole('button', { name: 'Conflictos HHR' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Más opciones del censo' }));
    const menu = screen.getByRole('group', { name: 'Opciones del censo' });
    expect(within(menu).getByRole('button', { name: 'Conflictos HHR' })).toBeVisible();
    fireEvent.click(within(menu).getByRole('button', { name: 'Conflictos HHR' }));
    expect(menu).not.toBeVisible();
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
    const trailingView = render(<>{trailing}</>);
    expect(renderCensusTrailingActions).toHaveBeenCalledTimes(1);
    expect(renderCensusTrailingActions).toHaveBeenCalledWith(expect.any(Array));
    trailingView.unmount();

    rerender(
      <AppContentChrome
        ui={createShellUiMock({ currentModule: 'NURSING_HANDOFF' })}
        runtime={runtime}
        onOpenCensusDate={vi.fn()}
        renderCensusTrailingActions={renderCensusTrailingActions}
      />
    );
    expect(renderCensusTrailingActions).toHaveBeenCalledTimes(1);
    expect(readTrailing()).toBeUndefined();
  });

  it('renders Camas inside the census options menu and keeps MMRAD/Laboratorio out', () => {
    render(<AppContentChrome ui={ui} runtime={runtime} onOpenCensusDate={vi.fn()} />);
    const trailing = (mockDateStrip.mock.lastCall?.[0] as { trailingActions?: React.ReactNode })
      .trailingActions;
    render(<>{trailing}</>);

    fireEvent.click(screen.getByRole('button', { name: 'Más opciones del censo' }));
    const menu = screen.getByRole('group', { name: 'Opciones del censo' });
    const bedsButton = within(menu).getByRole('button', { name: 'Camas' });
    expect(bedsButton).toBeInTheDocument();
    fireEvent.click(bedsButton);
    expect(ui.bedManagerModal.open).toHaveBeenCalledTimes(1);
    expect(within(menu).queryByText('MMRAD')).not.toBeInTheDocument();
    expect(within(menu).queryByText('Laboratorio')).not.toBeInTheDocument();
    expect(within(menu).queryByTitle('Lab (cargando...)')).not.toBeInTheDocument();
  });
});
