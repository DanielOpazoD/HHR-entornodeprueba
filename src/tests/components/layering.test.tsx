// @vitest-environment jsdom
/**
 * Invariantes de la escala única de capas (`LAYER_Z_INDEX`) y la escalera interna del censo.
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { BaseModal } from '@/components/shared/BaseModal';
import { UIProvider, useUI } from '@/context/UIContext';
import { CensusTableViewport } from '@/features/census/components/CensusTableViewport';
import {
  CENSUS_HEADER_LAYER,
  CENSUS_STAFF_HEADER_LAYER_VARIABLES,
  CENSUS_TABLE_LAYER,
  CENSUS_TABLE_LAYER_VARIABLES,
} from '@/features/census/components/censusLayers';
import { FORMATTING_PANEL_Z_INDEX } from '@/features/clinical-documents/components/clinicalDocumentFormattingToolbarShared';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';

type Layer = keyof typeof LAYER_Z_INDEX;

/** De abajo hacia arriba: quién debe ganar a quién. */
const BOTTOM_TO_TOP: Layer[] = [
  'stickyContent',
  'censusHeader',
  'staleDayNotice',
  'dateStrip',
  'companion',
  'navbar',
  'pageNotice',
  'pagePopover',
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

const MAX_INTERNAL_LAYER = 50;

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
    const { stickyContent, censusHeader, dateStrip, companion, navbar, pageNotice, pagePopover } =
      LAYER_Z_INDEX;
    expect(censusHeader).toBeGreaterThan(stickyContent);
    expect(dateStrip).toBeGreaterThan(censusHeader);
    expect(navbar).toBeGreaterThan(dateStrip);
    expect(companion).toBeGreaterThan(dateStrip);
    expect(companion).toBeLessThan(navbar);
    expect(pageNotice).toBeGreaterThan(navbar);
    expect(pagePopover).toBeGreaterThan(pageNotice + 1);
    expect(pagePopover + 1).toBeLessThan(LAYER_Z_INDEX.drawerBackdrop);
    expect(modal).toBeGreaterThan(Math.max(drawer, minimizedDock, dropdown));
    expect(modalPopover).toBeGreaterThan(modal);
    expect(FORMATTING_PANEL_Z_INDEX).toBe(modalPopover);
    expect(confirmDialog).toBeGreaterThan(modalPopover);
    expect(toast).toBeGreaterThan(confirmDialog);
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
});

describe('escalera interna de la tabla del censo', () => {
  type Rung = keyof typeof CENSUS_TABLE_LAYER;

  const BELOW_STICKY_HEADER: Rung[] = ['bedColumn', 'scrollingHeader', 'rowActions'];
  const ABOVE_STICKY_HEADER: Rung[] = ['staffHeaderHint', 'staffHeaderOverlay'];
  const variablesOf = (variables: React.CSSProperties): Array<[string, number]> =>
    Object.entries(variables).map(([name, value]) => [name, Number(value)]);

  it('ordena sus peldaños de abajo hacia arriba sin empates, con la cabecera fija en su sitio', () => {
    expect([...BELOW_STICKY_HEADER, ...ABOVE_STICKY_HEADER].sort()).toEqual(
      Object.keys(CENSUS_TABLE_LAYER).sort()
    );
    const ladder: Array<[string, number]> = [
      ...BELOW_STICKY_HEADER.map((rung): [string, number] => [rung, CENSUS_TABLE_LAYER[rung]]),
      ['LAYER_Z_INDEX.censusHeader', LAYER_Z_INDEX.censusHeader],
      ...ABOVE_STICKY_HEADER.map((rung): [string, number] => [rung, CENSUS_TABLE_LAYER[rung]]),
    ];
    ladder.slice(1).forEach(([rung, value], index) => {
      const [below, belowValue] = ladder[index]!;
      expect(value, `${rung} debe quedar sobre ${below}`).toBeGreaterThan(belowValue);
    });
    expect(CENSUS_HEADER_LAYER.bedCell).toBeGreaterThan(CENSUS_HEADER_LAYER.cell);
  });

  it('es apilamiento interno y no pasa sobre las barras de la página', () => {
    for (const value of [
      ...Object.values(CENSUS_TABLE_LAYER),
      ...Object.values(CENSUS_HEADER_LAYER),
    ]) {
      expect(value).toBeGreaterThanOrEqual(1);
      expect(value).toBeLessThanOrEqual(MAX_INTERNAL_LAYER);
    }
    for (const [rung, value] of Object.entries(CENSUS_TABLE_LAYER)) {
      expect(value, rung).toBeLessThan(LAYER_Z_INDEX.staleDayNotice);
    }
    for (const rung of BELOW_STICKY_HEADER) {
      expect(CENSUS_TABLE_LAYER[rung], rung).toBeLessThan(LAYER_Z_INDEX.stickyContent);
    }
  });

  it('publica en CensusTableViewport todas las variables CSS de la escalera', () => {
    render(
      <CensusTableViewport>
        <table />
      </CensusTableViewport>
    );
    const viewport = screen.getByRole('region', { name: /Censo de pacientes/ });
    expect(viewport.style.getPropertyValue('--census-header-layer')).toBe(
      String(LAYER_Z_INDEX.censusHeader)
    );
    for (const [name, value] of variablesOf(CENSUS_TABLE_LAYER_VARIABLES)) {
      expect(Number(viewport.style.getPropertyValue(name)), name).toBe(value);
    }

    const defined = [
      ...variablesOf(CENSUS_TABLE_LAYER_VARIABLES),
      ...variablesOf(CENSUS_STAFF_HEADER_LAYER_VARIABLES),
    ];
    const layers = [
      ...Object.values(CENSUS_TABLE_LAYER),
      ...Object.values(CENSUS_HEADER_LAYER),
      LAYER_Z_INDEX.censusHeader,
    ];
    expect(defined.map(([, value]) => value).sort()).toEqual(
      layers.filter(value => value !== CENSUS_TABLE_LAYER.rowActions).sort()
    );
  });
});
