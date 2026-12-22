// @vitest-environment jsdom
import { CensusStaleDayBanner } from '@/components/layout/app-content/CensusStaleDayBanner';
import { DateStripDayButtons } from '@/components/layout/date-strip/DateStripDayButtons';
import { EmailDropdown } from '@/components/layout/date-strip/actions/EmailDropdown';
import { BaseModal } from '@/components/shared/BaseModal';
import { UIProvider } from '@/context/UIContext';
import { BookmarkBarActionsMenu } from '@/features/bookmarks/components/BookmarkBarActionsMenu';
import { BookmarkEditorModal } from '@/features/bookmarks/components/BookmarkEditorModal';
import { BlockedBedsGrid } from '@/features/census/components/bed-manager/BlockedBedsGrid';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('BaseModal.focus', () => {
  describe('BaseModal focus lifecycle', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => {
      cleanup();
      vi.useRealTimers();
    });

    it('does not steal focus from an interaction before the opening timer finishes', () => {
      render(
        <BaseModal isOpen onClose={vi.fn()} title="Focus">
          <button>Chosen action</button>
        </BaseModal>
      );
      screen.getByRole('button', { name: 'Chosen action' }).focus();
      act(() => vi.advanceTimersByTime(100));
      expect(screen.getByRole('button', { name: 'Chosen action' })).toHaveFocus();
    });

    it('wraps Tab using only enabled sequential controls', () => {
      render(
        <BaseModal isOpen onClose={vi.fn()} title="Focus">
          <button>Last action</button>
          <button disabled>Disabled</button>
          <button tabIndex={-1}>Inactive tab</button>
          <button hidden>Hidden</button>
        </BaseModal>
      );
      const first = screen.getByRole('button', { name: 'Cerrar modal' });
      const last = screen.getByRole('button', { name: 'Last action' });
      last.focus();
      fireEvent.keyDown(last, { key: 'Tab' });
      expect(first).toHaveFocus();
      fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
      expect(last).toHaveFocus();
    });

    it('opens on the first enabled, shown field, ahead of the buttons before it', () => {
      render(
        <BaseModal isOpen onClose={vi.fn()} title="Focus">
          <button>Earlier action</button>
          <input aria-label="Disabled field" disabled />
          <div hidden>
            <input aria-label="Field in a hidden block" />
          </div>
          <input aria-label="Field without display" style={{ display: 'none' }} />
          <input aria-label="Invisible field" style={{ visibility: 'hidden' }} />
          <input aria-label="Field out of the tab order" tabIndex={-1} />
          <input aria-label="First usable field" />
          <input aria-label="Later field" />
        </BaseModal>
      );
      expect(screen.getByLabelText('First usable field')).toHaveFocus();
    });

    it('returns focus to the opener on close and cancels pending focus on rapid close', () => {
      const opener = document.createElement('button');
      document.body.appendChild(opener);
      opener.focus();
      const view = render(
        <BaseModal isOpen onClose={vi.fn()} title="Focus">
          <button>Action</button>
        </BaseModal>
      );
      act(() => vi.advanceTimersByTime(100));
      expect(screen.getByRole('button', { name: 'Action' })).not.toHaveFocus();
      view.rerender(
        <BaseModal isOpen={false} onClose={vi.fn()} title="Focus">
          {null}
        </BaseModal>
      );
      expect(opener).toHaveFocus();
      view.rerender(
        <BaseModal isOpen onClose={vi.fn()} title="Focus">
          {null}
        </BaseModal>
      );
      view.rerender(
        <BaseModal isOpen={false} onClose={vi.fn()} title="Focus">
          {null}
        </BaseModal>
      );
      act(() => vi.advanceTimersByTime(100));
      expect(opener).toHaveFocus();
      opener.remove();
    });

    it('keeps Tab inside a read-only dialog without controls', () => {
      render(
        <BaseModal isOpen onClose={vi.fn()} title="Read only" showCloseButton={false}>
          Text
        </BaseModal>
      );
      act(() => vi.advanceTimersByTime(100));
      const dialog = screen.getByRole('dialog');
      expect(fireEvent.keyDown(dialog, { key: 'Tab' })).toBe(false);
      expect(dialog).toHaveFocus();
    });

    it('keeps a child dialog focus and routes Escape only to that dialog', () => {
      const parentClose = vi.fn();
      const childClose = vi.fn();
      const parent = render(
        <BaseModal isOpen onClose={parentClose} title="Parent">
          <button>Open child</button>
        </BaseModal>
      );
      const opener = screen.getByRole('button', { name: 'Open child' });
      opener.focus();
      const child = render(
        <BaseModal isOpen onClose={childClose} title="Child">
          <input aria-label="Child input" />
        </BaseModal>
      );
      const input = screen.getByRole('textbox');
      expect(input).toHaveFocus();
      fireEvent.keyDown(input, { key: 'Escape' });
      expect(childClose).toHaveBeenCalledOnce();
      expect(parentClose).not.toHaveBeenCalled();
      child.unmount();
      expect(opener).toHaveFocus();
      parent.unmount();
    });

    it('does not steal external focus or restore a removed opener', () => {
      const opener = document.createElement('button');
      document.body.appendChild(opener);
      opener.focus();
      const view = render(
        <BaseModal isOpen onClose={vi.fn()} title="Focus">
          {null}
        </BaseModal>
      );
      const other = document.createElement('button');
      document.body.appendChild(other);
      other.focus();
      act(() => vi.advanceTimersByTime(100));
      expect(other).toHaveFocus();
      opener.remove();
      view.unmount();
      expect(other).toHaveFocus();
      other.remove();
    });

    it('preserves mount-time autoFocus and restores the actual external opener', () => {
      const opener = document.createElement('button');
      document.body.appendChild(opener);
      opener.focus();
      const view = render(
        <BaseModal isOpen onClose={vi.fn()} title="Autofocus">
          <input aria-label="First" />
          <input aria-label="Chosen" autoFocus />
        </BaseModal>
      );
      expect(screen.getByRole('textbox', { name: 'Chosen' })).toHaveFocus();
      act(() => vi.advanceTimersByTime(100));
      expect(screen.getByRole('textbox', { name: 'Chosen' })).toHaveFocus();
      view.unmount();
      expect(opener).toHaveFocus();
      opener.remove();
    });

    it('explicitly cycles Tab across button-only dialogs so browsers that skip buttons cannot escape', () => {
      const outsideSelect = document.createElement('select');
      document.body.appendChild(outsideSelect);

      const view = render(
        <BaseModal isOpen onClose={vi.fn()} title="Error">
          <button type="button">Reintentar</button>
        </BaseModal>
      );

      const closeButton = screen.getByRole('button', { name: 'Cerrar modal' });
      const retryButton = screen.getByRole('button', { name: 'Reintentar' });
      expect(closeButton).toHaveFocus();

      expect(fireEvent.keyDown(closeButton, { key: 'Tab' })).toBe(false);
      expect(retryButton).toHaveFocus();

      expect(fireEvent.keyDown(retryButton, { key: 'Tab' })).toBe(false);
      expect(closeButton).toHaveFocus();

      expect(fireEvent.keyDown(closeButton, { key: 'Tab', shiftKey: true })).toBe(false);
      expect(retryButton).toHaveFocus();

      // If focus somehow falls to body while the modal is open, Tab brings it back inside.
      document.body.focus();
      expect(fireEvent.keyDown(document.body, { key: 'Tab' })).toBe(false);
      expect(closeButton).toHaveFocus();

      view.unmount();
      outsideSelect.remove();
    });

    it('includes details summary in Tab order while skipping controls inside a closed details body', () => {
      render(
        <BaseModal isOpen onClose={vi.fn()} title="Historial UPC">
          <details>
            <summary>Ver criterios y registro</summary>
            <button type="button">Acción interna</button>
          </details>
          <button type="button">Cerrar</button>
        </BaseModal>
      );

      const closeModal = screen.getByRole('button', { name: 'Cerrar modal' });
      const summary = screen.getByText('Ver criterios y registro');
      const footerClose = screen.getByRole('button', { name: 'Cerrar' });

      expect(closeModal).toHaveFocus();
      fireEvent.keyDown(closeModal, { key: 'Tab' });
      expect(summary).toHaveFocus();

      // Details is closed: Tab must skip the hidden button inside it and go straight to Cerrar.
      fireEvent.keyDown(summary, { key: 'Tab' });
      expect(footerClose).toHaveFocus();

      // Once expanded, Tab visits the inner control too.
      const details = summary.closest('details') as HTMLDetailsElement;
      details.open = true;
      summary.focus();
      fireEvent.keyDown(summary, { key: 'Tab' });
      expect(screen.getByRole('button', { name: 'Acción interna' })).toHaveFocus();
    });

    it('leaves Tab and Shift+Tab native inside and entering segmented date inputs while still wrapping at modal bounds', () => {
      const outsideSelect = document.createElement('select');
      document.body.appendChild(outsideSelect);

      const view = render(
        <BaseModal isOpen onClose={vi.fn()} title="Demográficos">
          <input aria-label="RUT" type="text" defaultValue="11.111.111-1" />
          <input aria-label="Fecha de nacimiento" type="date" defaultValue="1980-06-15" />
          <select aria-label="Previsión">
            <option value="Fonasa">Fonasa</option>
          </select>
        </BaseModal>
      );

      const closeButton = screen.getByRole('button', { name: 'Cerrar modal' });
      const rutInput = screen.getByLabelText('RUT');
      const dateInput = screen.getByLabelText('Fecha de nacimiento');
      const insuranceSelect = screen.getByLabelText('Previsión');
      expect(rutInput).toHaveFocus();

      // Entering date input forward (Tab) and backward (Shift+Tab) stays native so Shift+Tab lands
      // on the final date segment (yyyy) instead of forcing focus onto the first segment (dd).
      expect(fireEvent.keyDown(rutInput, { key: 'Tab' })).toBe(true);
      insuranceSelect.focus();
      expect(fireEvent.keyDown(insuranceSelect, { key: 'Tab', shiftKey: true })).toBe(true);

      // Stepping inside the date input stays native so the browser walks dd -> mm -> yyyy.
      dateInput.focus();
      expect(fireEvent.keyDown(dateInput, { key: 'Tab' })).toBe(true);
      expect(dateInput).toHaveFocus();

      // If native Tab walks out of the modal after the final segment, focusin wraps to next control.
      outsideSelect.focus();
      expect(insuranceSelect).toHaveFocus();

      // Wrapping at modal bounds still stays trapped inside the dialog.
      closeButton.focus();
      expect(fireEvent.keyDown(closeButton, { key: 'Tab', shiftKey: true })).toBe(false);
      expect(insuranceSelect).toHaveFocus();

      view.unmount();
      outsideSelect.remove();
    });

    it('does not hijack Tab when a contentEditable editor handles Tab itself', () => {
      const onTabHandled = vi.fn((event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.key === 'Tab') {
          event.preventDefault();
        }
      });

      render(
        <BaseModal isOpen onClose={vi.fn()} title="Documentos Clínicos">
          <button type="button">Formato</button>
          <div
            contentEditable
            suppressContentEditableWarning
            role="textbox"
            aria-label="Antecedentes"
            onKeyDown={onTabHandled}
          >
            Texto clínico
          </div>
        </BaseModal>
      );

      const editor = screen.getByRole('textbox', { name: 'Antecedentes' });
      editor.focus();
      fireEvent.keyDown(editor, { key: 'Tab' });

      expect(onTabHandled).toHaveBeenCalledOnce();
      expect(editor).toHaveFocus();
    });

    it('omits the default max-h-[75vh] cap when bodyClassName supplies its own max-h-* utility', () => {
      render(
        <BaseModal isOpen onClose={vi.fn()} title="Tall modal" bodyClassName="p-0 max-h-[90vh]">
          <div data-testid="tall-body-child">Body</div>
        </BaseModal>
      );

      const body = screen.getByTestId('tall-body-child').parentElement;
      expect(body).toHaveClass('max-h-[90vh]', 'overflow-y-auto');
      expect(body).not.toHaveClass('max-h-[75vh]');
    });
  });
});

describe('BlockedBedsGrid', () => {
  describe('BlockedBedsGrid', () => {
    it('calls onBedClick with selected bed payload', () => {
      const onBedClick = vi.fn();
      render(
        <BlockedBedsGrid
          beds={[
            { id: 'R1', name: 'R1', isBlocked: true, blockedReason: 'Mantención' },
            { id: 'R2', name: 'R2', isBlocked: false },
          ]}
          disabled={false}
          onBedClick={onBedClick}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: 'Gestionar cama R1: Bloqueada' }));
      expect(onBedClick).toHaveBeenCalledWith({
        id: 'R1',
        name: 'R1',
        isBlocked: true,
        blockedReason: 'Mantención',
      });
    });

    it('respects disabled state', () => {
      const onBedClick = vi.fn();
      render(
        <BlockedBedsGrid
          beds={[{ id: 'R3', name: 'R3', isBlocked: false }]}
          disabled={true}
          onBedClick={onBedClick}
        />
      );

      const button = screen.getByRole('button', { name: 'Gestionar cama R3: Disponible' });
      expect(button).toBeDisabled();
      fireEvent.click(button);
      expect(onBedClick).not.toHaveBeenCalled();
    });

    it('marks occupied unblocked beds as Ocupada and disables blocking them', () => {
      const onBedClick = vi.fn();
      render(
        <BlockedBedsGrid
          beds={[
            { id: 'R1', name: 'R1', isBlocked: false, isOccupied: true },
            {
              id: 'R2',
              name: 'R2',
              isBlocked: true,
              isOccupied: true,
              blockedReason: 'Aislamiento',
            },
          ]}
          disabled={false}
          onBedClick={onBedClick}
        />
      );

      const occupiedBtn = screen.getByRole('button', { name: 'Gestionar cama R1: Ocupada' });
      expect(occupiedBtn).toBeDisabled();
      fireEvent.click(occupiedBtn);
      expect(onBedClick).not.toHaveBeenCalled();

      const blockedBtn = screen.getByRole('button', { name: 'Gestionar cama R2: Bloqueada' });
      expect(blockedBtn).not.toBeDisabled();
      fireEvent.click(blockedBtn);
      expect(onBedClick).toHaveBeenCalledTimes(1);
    });
  });
});

describe('BookmarkBarActionsMenu', () => {
  describe('BookmarkBarActionsMenu', () => {
    it('renders closed state and triggers toggle', () => {
      const onToggle = vi.fn();

      render(
        <BookmarkBarActionsMenu
          bookmarksCount={3}
          alignment="left"
          customOffset={40}
          isOpen={false}
          onToggle={onToggle}
          onClose={vi.fn()}
          onOpenManager={vi.fn()}
          onImport={vi.fn()}
          onExport={vi.fn()}
          onAlignmentChange={vi.fn()}
          onCustomOffsetChange={vi.fn()}
        />
      );

      fireEvent.click(screen.getByTitle('Configuración'));
      expect(onToggle).toHaveBeenCalledTimes(1);
    });

    it('runs callbacks from open menu actions', () => {
      const onClose = vi.fn();
      const onOpenManager = vi.fn();
      const onImport = vi.fn();
      const onExport = vi.fn();
      const onAlignmentChange = vi.fn();

      render(
        <BookmarkBarActionsMenu
          bookmarksCount={7}
          alignment="left"
          customOffset={20}
          isOpen={true}
          onToggle={vi.fn()}
          onClose={onClose}
          onOpenManager={onOpenManager}
          onImport={onImport}
          onExport={onExport}
          onAlignmentChange={onAlignmentChange}
          onCustomOffsetChange={vi.fn()}
        />
      );

      fireEvent.click(screen.getByText('Gestionar Marcadores'));
      expect(onOpenManager).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByText('Importar JSON'));
      expect(onImport).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByText('Exportar JSON'));
      expect(onExport).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByTitle('Centro'));
      expect(onAlignmentChange).toHaveBeenCalledWith('center');

      fireEvent.click(screen.getByText('Total: 7 marcadores'));
      expect(onClose).not.toHaveBeenCalled();
    });
  });
});

describe('BookmarkEditorModal', () => {
  describe('BookmarkEditorModal', () => {
    beforeEach(() => {
      vi.clearAllMocks();
      vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('shows non-blocking error toast when save fails', async () => {
      const onSave = vi.fn().mockRejectedValue(new Error('save failed'));

      render(
        <UIProvider>
          <BookmarkEditorModal isOpen={true} onClose={vi.fn()} onSave={onSave} />
        </UIProvider>
      );

      fireEvent.change(screen.getByPlaceholderText('Ej: Fonasa'), { target: { value: 'Sistema' } });
      fireEvent.change(screen.getByPlaceholderText('ejemplo.cl'), { target: { value: 'test.cl' } });

      fireEvent.click(screen.getByRole('button', { name: 'Crear' }));

      await waitFor(() => {
        expect(
          screen.getByText('No se pudo guardar el marcador. Intente nuevamente.')
        ).toBeInTheDocument();
      });
    });
  });
});

describe('CensusStaleDayBanner', () => {
  describe('CensusStaleDayBanner', () => {
    it('renders nothing when the viewed day is the clinical today', () => {
      const { container } = render(
        <CensusStaleDayBanner currentDateString="2026-06-29" clinicalToday="2026-06-29" />
      );
      expect(container).toBeEmptyDOMElement();
    });

    it('shows a calm status bar with a direct "Volver a hoy" action when viewing a previous day', () => {
      const onGoToClinicalToday = vi.fn();
      render(
        <CensusStaleDayBanner
          currentDateString="2026-06-28"
          clinicalToday="2026-06-29"
          onGoToClinicalToday={onGoToClinicalToday}
        />
      );

      const status = screen.getByRole('status');
      expect(status).toHaveAttribute('data-stale-day-banner');
      expect(status).toHaveClass('bg-slate-50', 'text-slate-600');
      expect(status).toHaveTextContent(/estás viendo el/i);
      const backButton = screen.getByRole('button', { name: 'Volver a hoy' });
      fireEvent.click(backButton);
      expect(onGoToClinicalToday).toHaveBeenCalledTimes(1);
    });
  });
});

describe('DateStripDayButtons.prefetch', () => {
  describe('DateStripDayButtons day prefetch', () => {
    it('prefetches hovered/focused selectable days and skips selected or blocked future days', () => {
      const onPrefetchDay = vi.fn();
      render(
        <DateStripDayButtons
          selectedDay={3}
          setSelectedDay={vi.fn()}
          daysInMonth={31}
          existingDaysInMonth={[1, 2, 3]}
          selectedYear={2026}
          selectedMonth={11}
          calendarToday="2026-12-03"
          clinicalToday="2026-12-03"
          currentModule="CENSUS"
          onPrefetchDay={onPrefetchDay}
        />
      );

      const day2Button = screen.getByRole('button', { name: /2 de diciembre/i });
      const day3Button = screen.getByRole('button', { name: /3 de diciembre.*hoy/i });
      const day5Button = screen.getByRole('button', { name: /5 de diciembre/i });

      fireEvent.pointerEnter(day2Button);
      expect(onPrefetchDay).toHaveBeenCalledWith('2026-12-02');

      onPrefetchDay.mockClear();
      fireEvent.pointerEnter(day3Button);
      fireEvent.pointerEnter(day5Button);
      expect(onPrefetchDay).not.toHaveBeenCalled();
    });
  });
});

describe('DateStripDropdownPanel', () => {
  describe('Date strip action panels', () => {
    it('renders outside the scrolling toolbar and preserves clicks inside the portal', () => {
      const onSendEmail = vi.fn();
      const { container } = render(
        <div style={{ overflowX: 'auto' }}>
          <EmailDropdown onSendEmail={onSendEmail} />
        </div>
      );
      const trigger = screen.getByTitle('Enviar censo');
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
      fireEvent.click(trigger);
      const panel = screen.getByRole('group', { name: 'Opciones de envío' });
      expect(container).not.toContainElement(panel);
      expect(document.body).toContainElement(panel);
      expect(trigger).toHaveAttribute('aria-controls', panel.id);
      const sendAction = screen.getByRole('button', { name: /Enviar Archivo Excel/ });
      expect(sendAction).toHaveFocus();
      fireEvent.mouseDown(sendAction);
      expect(panel).toBeInTheDocument();
      fireEvent.click(sendAction);
      expect(onSendEmail).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('group', { name: 'Opciones de envío' })).not.toBeInTheDocument();
    });

    it('returns focus to the trigger on Escape and dismisses on an outside click', () => {
      render(<EmailDropdown onSendEmail={vi.fn()} />);
      const trigger = screen.getByTitle('Enviar censo');
      trigger.focus();
      fireEvent.click(trigger);
      fireEvent.keyDown(screen.getByRole('button', { name: /Enviar Archivo Excel/ }), {
        key: 'Escape',
      });
      expect(screen.queryByRole('group', { name: 'Opciones de envío' })).not.toBeInTheDocument();
      expect(trigger).toHaveFocus();
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
      fireEvent.click(trigger);
      fireEvent.mouseDown(document.body);
      expect(screen.queryByRole('group', { name: 'Opciones de envío' })).not.toBeInTheDocument();
    });

    it('keeps blocked sending disabled and makes its explanation keyboard reachable', () => {
      const onSendEmail = vi.fn();
      render(
        <EmailDropdown onSendEmail={onSendEmail} emailBlockedReason="Revise los destinatarios" />
      );
      const trigger = screen.getByTitle('Enviar censo');
      fireEvent.click(trigger);
      const panel = screen.getByRole('group', { name: 'Opciones de envío' });
      expect(panel).toHaveFocus();
      const sendAction = screen.getByRole('button', { name: /Enviar Archivo Excel/ });
      expect(sendAction).toBeDisabled();
      fireEvent.click(sendAction);
      expect(onSendEmail).not.toHaveBeenCalled();
      expect(screen.getByRole('status')).toHaveTextContent('Revise los destinatarios');
      fireEvent.keyDown(panel, { key: 'Escape' });
      expect(trigger).toHaveFocus();
      expect(panel).not.toBeInTheDocument();
    });

    it('surfaces emailErrorMessage visibly inside the dropdown panel', () => {
      render(
        <EmailDropdown
          onSendEmail={vi.fn()}
          emailStatus="error"
          emailErrorMessage="No se pudo conectar con el servidor de correo."
        />
      );
      fireEvent.click(screen.getByRole('button', { name: 'Enviar censo' }));
      expect(screen.getByRole('alert')).toHaveTextContent(
        'No se pudo conectar con el servidor de correo.'
      );
    });
  });
});
