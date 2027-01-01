// @vitest-environment jsdom
/**
 * Invariantes de la escala única de capas (`LAYER_Z_INDEX`).
 *
 * Fija el orden relativo (no los números) y que las piezas compartidas —modal, aviso
 * emergente, confirmación— tomen su capa de la escala.
 */
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BaseModal } from '@/components/shared/BaseModal';
import { UIProvider, useUI } from '@/context/UIContext';
import { FORMATTING_PANEL_Z_INDEX } from '@/features/clinical-documents/components/clinicalDocumentFormattingToolbarShared';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';

vi.mock('@/hooks/useScrollLock', () => ({
  useScrollLock: () => {},
  default: () => {},
}));

type Layer = keyof typeof LAYER_Z_INDEX;

/** De abajo hacia arriba: quién debe ganar a quién. */
const BOTTOM_TO_TOP: Layer[] = [
  'stickyContent',
  'drawerBackdrop',
  'drawer',
  'minimizedDock',
  'dropdown',
  'modal',
  'modalViewer',
  'modalPopover',
  'confirmDialog',
  'toast',
  'blocker',
];

const ROOT = process.cwd();

const productionSources = (directory: string): string[] =>
  fs.readdirSync(path.join(ROOT, directory), { withFileTypes: true }).flatMap(entry => {
    const file = `${directory}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === 'tests' ? [] : productionSources(file);
    return /\.(tsx?|css)$/.test(file) && !/\.(test|spec|d)\./.test(file) ? [file] : [];
  });

const backdropOf = (dialog: HTMLElement): HTMLElement => {
  const backdrop = dialog.closest<HTMLElement>('.fixed.inset-0');
  if (!backdrop) throw new Error('El diálogo no tiene velo');
  return backdrop;
};

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('escala de capas', () => {
  it('ordena todas las capas de abajo hacia arriba sin empates', () => {
    expect([...BOTTOM_TO_TOP].sort()).toEqual(Object.keys(LAYER_Z_INDEX).sort());
    BOTTOM_TO_TOP.slice(1).forEach((layer, index) => {
      const below = BOTTOM_TO_TOP[index]!;
      expect(LAYER_Z_INDEX[layer], `${layer} debe quedar sobre ${below}`).toBeGreaterThan(
        LAYER_Z_INDEX[below]
      );
    });
  });

  it('cumple las relaciones que evitan capas tapadas', () => {
    const { drawer, minimizedDock, dropdown, modal, modalPopover, confirmDialog, toast, blocker } =
      LAYER_Z_INDEX;
    // Un modal abierto desde un panel lateral o un desplegable de página queda encima.
    expect(modal).toBeGreaterThan(Math.max(drawer, minimizedDock, dropdown));
    // Un desplegable abierto desde un modal no queda detrás de él.
    expect(modalPopover).toBeGreaterThan(modal);
    expect(FORMATTING_PANEL_Z_INDEX).toBe(modalPopover);
    // La confirmación gana al modal o desplegable que la pide; el aviso gana a todo velo.
    expect(confirmDialog).toBeGreaterThan(modalPopover);
    expect(toast).toBeGreaterThan(confirmDialog);
    // El bloqueo de pantalla completa gana a todo.
    expect(blocker).toBe(Math.max(...Object.values(LAYER_Z_INDEX)));
  });

  it('abre BaseModal en la capa modal y apila los anidados por orden de apertura', () => {
    const Harness = () => {
      const [nestedOpen, setNestedOpen] = React.useState(false);
      return (
        <BaseModal isOpen title="Modal exterior" onClose={() => {}}>
          <button onClick={() => setNestedOpen(true)}>Abrir anidado</button>
          <BaseModal isOpen={nestedOpen} title="Modal anidado" onClose={() => {}}>
            <span>Contenido</span>
          </BaseModal>
        </BaseModal>
      );
    };
    render(<Harness />);
    act(() => {
      fireEvent.click(screen.getByText('Abrir anidado'));
    });

    const outer = backdropOf(screen.getByRole('dialog', { name: 'Modal exterior' }));
    const inner = backdropOf(screen.getByRole('dialog', { name: 'Modal anidado' }));
    expect(outer).toHaveStyle({ zIndex: String(LAYER_Z_INDEX.modal) });
    expect(inner).toHaveStyle({ zIndex: String(LAYER_Z_INDEX.modal) });
    expect(outer.className).not.toMatch(/\bz-/);
    // Misma capa: gana el que está después en el documento, es decir, el último abierto.
    expect(outer.contains(inner)).toBe(false);
    expect(outer.compareDocumentPosition(inner) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('respeta una capa explícita para visores abiertos desde un modal', () => {
    render(
      <BaseModal isOpen title="Visor" onClose={() => {}} backdropZIndex={LAYER_Z_INDEX.modalViewer}>
        <span>Contenido</span>
      </BaseModal>
    );

    expect(backdropOf(screen.getByRole('dialog', { name: 'Visor' }))).toHaveStyle({
      zIndex: String(LAYER_Z_INDEX.modalViewer),
    });
  });

  it('pinta avisos y confirmaciones sobre un modal abierto', async () => {
    const Harness = () => {
      const { success, confirm } = useUI();
      return (
        <BaseModal isOpen title="Modal con acciones" onClose={() => {}}>
          <button onClick={() => success('Guardado sintético')}>Avisar</button>
          <button onClick={() => void confirm({ message: '¿Confirmas la prueba?' })}>
            Confirmar
          </button>
        </BaseModal>
      );
    };
    render(
      <UIProvider>
        <Harness />
      </UIProvider>
    );

    act(() => {
      fireEvent.click(screen.getByText('Avisar'));
    });
    act(() => {
      fireEvent.click(screen.getByText('Confirmar'));
    });

    const modalLayer = Number(
      backdropOf(screen.getByRole('dialog', { name: 'Modal con acciones' })).style.zIndex
    );
    const toastLayer = Number(screen.getByTestId('toast-container').style.zIndex);
    const confirmMessage = await screen.findByText('¿Confirmas la prueba?');
    const confirmLayer = Number(backdropOf(confirmMessage).style.zIndex);

    expect(screen.getByTestId('toast-container')).toContainElement(
      screen.getByText('Guardado sintético')
    );
    expect(modalLayer).toBe(LAYER_Z_INDEX.modal);
    expect(confirmLayer).toBe(LAYER_Z_INDEX.confirmDialog);
    expect(toastLayer).toBe(LAYER_Z_INDEX.toast);
    expect(confirmLayer).toBeGreaterThan(modalLayer);
    expect(toastLayer).toBeGreaterThan(confirmLayer);
  });

  it('no deja valores sueltos a la altura de paneles laterales, modales o avisos', () => {
    const looseLayer =
      /\bz-\[(\d+)\]|z-index:\s*(\d+)|\b(?:zIndex|backdropZIndex)[:=]\s*\{?\s*(\d+)/g;
    const offenders = productionSources('src')
      .filter(file => file !== 'src/shared/ui/layering.ts')
      .flatMap(file =>
        Array.from(fs.readFileSync(path.join(ROOT, file), 'utf8').matchAll(looseLayer))
          .map(match => Number(match[1] ?? match[2] ?? match[3]))
          .filter(value => value >= LAYER_Z_INDEX.drawerBackdrop)
          .map(value => `${file}: ${value}`)
      );

    expect(offenders).toEqual([]);
  });
});
