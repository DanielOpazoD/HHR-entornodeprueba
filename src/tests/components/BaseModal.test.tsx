// @vitest-environment jsdom
/**
 * BaseModal z-index Test
 * Verifies that the modal covers all application content (Navbar, DateStrip, etc.)
 *
 * Note: BaseModal uses createPortal to render in document.body, so we need to
 * query document.body instead of the render container.
 */

import { render, cleanup, fireEvent, screen } from '@testing-library/react';
import { BaseModal, ModalFooter } from '@/components/shared/BaseModal';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock useScrollLock to avoid DOM side effects
vi.mock('@/hooks/useScrollLock', () => ({
  useScrollLock: () => {},
  default: () => {},
}));

describe('BaseModal z-index behavior', () => {
  it('names stacked dialogs independently and closes only the active portal on Escape', () => {
    const parentKey = vi.fn();
    const outerClose = vi.fn();
    const innerClose = vi.fn();
    render(
      <div onKeyDown={parentKey}>
        <BaseModal isOpen title="MMRAD selector" onClose={outerClose}>
          <button>Outer action</button>
          <BaseModal isOpen title="DICOM study" onClose={innerClose}>
            <button>Active viewport</button>
          </BaseModal>
        </BaseModal>
      </div>
    );
    const outer = screen.getByRole('dialog', { name: 'MMRAD selector' });
    const inner = screen.getByRole('dialog', { name: 'DICOM study' });
    expect(outer.getAttribute('aria-labelledby')).not.toBe(inner.getAttribute('aria-labelledby'));
    const control = screen.getByRole('button', { name: 'Active viewport' });
    control.focus();
    fireEvent.keyDown(control, { key: 'Escape' });
    expect(innerClose).toHaveBeenCalledOnce();
    expect(outerClose).not.toHaveBeenCalled();
    expect(parentKey).not.toHaveBeenCalled();
  });
  beforeEach(() => {
    // Clean up any portaled content before each test
    document.body.innerHTML = '';
  });

  afterEach(() => {
    cleanup();
  });

  it('covers the viewport above Navbar (z-50) with a blurred backdrop', () => {
    render(
      <BaseModal isOpen={true} onClose={() => {}} title="Test Modal">
        <div data-testid="modal-content">Content</div>
      </BaseModal>
    );

    // Since we use createPortal, the modal is rendered in document.body
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).toBeTruthy();

    // The dialog is the inner container, its parent is the backdrop
    const backdrop = dialog!.closest('.fixed.inset-0');
    expect(backdrop).toBeTruthy();
    expect(backdrop).toHaveStyle({ zIndex: String(LAYER_Z_INDEX.modal) });
    expect(backdrop!.className).toContain('fixed');
    expect(backdrop!.className).toContain('inset-0');
    expect(backdrop!.className).toContain('backdrop-blur');
  });

  it('keeps dialog semantics on the modal container instead of the backdrop', () => {
    render(
      <BaseModal isOpen={true} onClose={() => {}} title="Test Modal" dataModule="clinical-test">
        <div data-testid="modal-content">Content</div>
      </BaseModal>
    );

    const dialog = document.querySelector('[role="dialog"]');
    const backdrop = document.querySelector('.fixed.inset-0');

    expect(dialog).toBeTruthy();
    expect(backdrop).toBeTruthy();
    expect(dialog).not.toBe(backdrop);
    expect(dialog).toHaveAttribute('data-module', 'clinical-test');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('aria-labelledby', document.querySelector('h3')!.id);
    expect(backdrop).not.toHaveAttribute('role');
  });

  it('should not render when isOpen is false', () => {
    render(
      <BaseModal isOpen={false} onClose={() => {}} title="Test Modal">
        <div data-testid="modal-content">Content</div>
      </BaseModal>
    );

    // No portal should be created
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).toBeNull();
  });

  it('uses an opaque light clinical surface by default', () => {
    render(
      <BaseModal isOpen={true} onClose={() => {}} title="Test Modal">
        <div>Content</div>
      </BaseModal>
    );

    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).toHaveClass('bg-white', 'border-slate-200');
    expect(dialog).not.toHaveClass('glass');
    expect(dialog!.firstElementChild).toHaveClass('bg-white', 'border-slate-100');
  });

  it('should use viewport scrolling instead of internal body scrolling when scrollableBody is false', () => {
    render(
      <BaseModal isOpen={true} onClose={() => {}} title="Test Modal" scrollableBody={false}>
        <div data-testid="modal-content">Content</div>
      </BaseModal>
    );

    const backdrop = document.querySelector('.fixed.inset-0');
    expect(backdrop).toBeTruthy();
    expect(backdrop!.className).toContain('overflow-y-auto');

    const body = document.querySelector('[role="dialog"] .overflow-visible');
    expect(body).toBeTruthy();
  });

  it('closes on backdrop click but not on inner content click', () => {
    const onClose = vi.fn();

    render(
      <BaseModal isOpen={true} onClose={onClose} title="Test Modal">
        <button type="button">Inner action</button>
      </BaseModal>
    );

    const backdrop = document.querySelector('.fixed.inset-0');
    const innerButton = screen.getByRole('button', { name: 'Inner action' });
    expect(backdrop).toBeTruthy();
    expect(innerButton).toBeTruthy();

    fireEvent.click(innerButton!);
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(backdrop!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not leak inner modal pointer events to document listeners', () => {
    const documentClick = vi.fn();
    const documentMouseDown = vi.fn();
    document.addEventListener('click', documentClick);
    document.addEventListener('mousedown', documentMouseDown);

    render(
      <BaseModal isOpen={true} onClose={() => {}} title="Test Modal">
        <button type="button">Inner action</button>
      </BaseModal>
    );

    const innerButton = screen.getByRole('button', { name: 'Inner action' });
    expect(innerButton).toBeTruthy();

    fireEvent.mouseDown(innerButton!);
    fireEvent.click(innerButton!);

    expect(documentMouseDown).not.toHaveBeenCalled();
    expect(documentClick).not.toHaveBeenCalled();

    document.removeEventListener('click', documentClick);
    document.removeEventListener('mousedown', documentMouseDown);
  });

  it('focuses the dialog container when there is no focusable body control', () => {
    vi.useFakeTimers();

    render(
      <BaseModal isOpen={true} onClose={() => {}} title="Test Modal" showCloseButton={false}>
        <p>Static clinical content</p>
      </BaseModal>
    );

    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).toBeTruthy();

    vi.advanceTimersByTime(100);

    expect(document.activeElement).toBe(dialog);
    vi.useRealTimers();
  });
});

describe('ModalFooter', () => {
  afterEach(() => {
    cleanup();
  });

  it('places the side action left, then Cancelar as ghost and the primary action last', () => {
    const onCancel = vi.fn();
    render(
      <ModalFooter
        onCancel={onCancel}
        start={<button type="button">Eliminar</button>}
        className="mt-2"
      >
        <button type="button">Guardar</button>
      </ModalFooter>
    );

    const cancel = screen.getByRole('button', { name: 'Cancelar' });
    const footer = cancel.parentElement!;
    expect(footer).toHaveClass('border-t', 'border-slate-100', 'justify-end', 'mt-2');
    expect(footer.className).not.toContain('backdrop-blur');
    expect(cancel).toHaveAttribute('type', 'button');
    expect(cancel).toHaveClass('hhr-button--ghost');
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual([
      'Eliminar',
      'Cancelar',
      'Guardar',
    ]);
    expect(screen.getByRole('button', { name: 'Eliminar' }).parentElement).toHaveClass('mr-auto');

    fireEvent.click(cancel);
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('renders only the primary action when there is nothing to cancel', () => {
    render(
      <ModalFooter>
        <button type="submit">Confirmar</button>
      </ModalFooter>
    );

    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Confirmar' })).toBeInTheDocument();
  });
});
