// @vitest-environment jsdom
/**
 * Invariantes de la escala única de capas (`LAYER_Z_INDEX`).
 *
 * Fija el orden relativo (no los números), que las piezas compartidas —modal, aviso
 * emergente, confirmación— tomen su capa de la escala y que fuera de ella solo quede el
 * apilamiento interno de un componente.
 */
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import ts from 'typescript';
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

const ROOT = process.cwd();

/** Mayor valor suelto admitido: apilamiento interno de un componente, nunca una capa de página. */
const MAX_INTERNAL_LAYER = 50;

/**
 * Apilamiento interno que ya existía por encima de `MAX_INTERNAL_LAYER`. Vive dentro de un
 * contexto propio, así que su número no compite con la página. La lista solo puede encoger.
 */
const INTERNAL_ABOVE_MAX = [
  // Barra de marcadores (contexto propio): velo y menú de su botón de configuración.
  'src/features/bookmarks/components/BookmarkBarActionsMenu.tsx: 60',
  'src/features/bookmarks/components/BookmarkBarActionsMenu.tsx: 70',
  // Tarjeta de sincronización del censo (`isolate`): acceso a Eloísa sobre la tarjeta elevada.
  'src/features/census/components/EloisaLinksButton.tsx: 71',
  'src/features/rayen-import/components/RayenImportButton.tsx: 70',
];

/**
 * `fixed` con valor suelto que no es una capa de página: el elemento vive dentro de una barra con
 * `transform`, que lo contiene y lo apila. La lista solo puede encoger.
 */
const FIXED_INSIDE_OWN_BAR = [
  'src/components/layout/SyncStatusIndicator.tsx',
  'src/features/bookmarks/components/BookmarkBarActionsMenu.tsx',
];

/** Clase `z-N` o `z-[N]`, con o sin variante (`lg:`, `hover:`, `has-[…]:`). */
const LOOSE_CLASS = /(?<![\w-])z-\[?(\d+)\]?(?![\w-])/g;
/** Además de la clase: `z-index: N` en CSS y `zIndex: N` o `backdropZIndex={N}` en línea. */
const LOOSE_LAYER = new RegExp(
  `${LOOSE_CLASS.source}|z-index:\\s*(\\d+)|\\b(?:zIndex|backdropZIndex)[:=]\\s*\\{?\\s*(\\d+)`,
  'g'
);
const hasLooseClass = (text: string): boolean => new RegExp(LOOSE_CLASS.source).test(text);
/** `token` como clase sin variante dentro de una cadena de clases. */
const hasPlainClass = (text: string, token: string): boolean =>
  text.split(/["'`\s]+/).includes(token);

const productionSources = (directory: string): string[] =>
  fs.readdirSync(path.join(ROOT, directory), { withFileTypes: true }).flatMap(entry => {
    const file = `${directory}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === 'tests' ? [] : productionSources(file);
    return /\.(tsx?|css)$/.test(file) && !/\.(test|spec|d)\./.test(file) ? [file] : [];
  });

const SOURCES = productionSources('src').filter(file => file !== 'src/shared/ui/layering.ts');
const readSource = (file: string): string => fs.readFileSync(path.join(ROOT, file), 'utf8');
const sourceLines = (file: string): string[] => readSource(file).split('\n');

/** Capa numérica escrita en línea: `zIndex: N`, `zIndex={N}` o `backdropZIndex={N}`. */
const INLINE_NUMERIC_LAYER = /\b(?:zIndex|backdropZIndex)\s*[:=]\s*\{?\s*\d/;

const isFixed = (classes: string): boolean => hasPlainClass(classes, 'fixed');
const isPageBar = (classes: string): boolean =>
  hasPlainClass(classes, 'hhr-navbar') ||
  hasPlainClass(classes, 'hhr-date-strip') ||
  hasPlainClass(classes, 'top-[var(--hhr-chrome-height)]') ||
  hasPlainClass(classes, 'top-[var(--hhr-view-sticky-top)]');

/**
 * Elementos JSX cuyas clases cumplen `isTarget` y que fijan su capa con un valor suelto, sea una
 * clase `z-N` o un `zIndex` numérico en `style`. Mira el elemento entero, así que no importa en
 * cuántas líneas se repartan sus clases ni sus atributos.
 */
const elementsWithLooseLayer = (
  file: string,
  source: string,
  isTarget: (classes: string) => boolean
): string[] => {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const attribute = (name: string): string =>
        node.attributes.properties
          .filter(
            (property): property is ts.JsxAttribute =>
              ts.isJsxAttribute(property) && property.name.getText(tree) === name
          )
          .map(property => property.getText(tree))
          .join(' ');
      const classes = attribute('className');
      if (
        isTarget(classes) &&
        (hasLooseClass(classes) || INLINE_NUMERIC_LAYER.test(attribute('style')))
      ) {
        found.push(`${file}:${tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
};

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
    // Cromo de página: cada barra fija cae sobre la que tiene debajo, y sus menús con ella.
    expect(censusHeader).toBeGreaterThan(stickyContent);
    expect(dateStrip).toBeGreaterThan(censusHeader);
    expect(navbar).toBeGreaterThan(dateStrip);
    // Moa flotante pasa sobre la barra de fecha y bajo la navegación.
    expect(companion).toBeGreaterThan(dateStrip);
    expect(companion).toBeLessThan(navbar);
    // Avisos de página sobre todo el cromo; un desplegable de página (y su paso +1), sobre los
    // avisos y bajo el velo de un panel lateral.
    expect(pageNotice).toBeGreaterThan(navbar);
    expect(pagePopover).toBeGreaterThan(pageNotice + 1);
    expect(pagePopover + 1).toBeLessThan(LAYER_Z_INDEX.drawerBackdrop);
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

  it('entrega a la hoja de estilos del censo la capa de su cabecera fija', () => {
    render(
      <CensusTableViewport>
        <table />
      </CensusTableViewport>
    );

    const viewport = screen.getByRole('region', { name: /Censo de pacientes/ });
    expect(viewport.style.getPropertyValue('--census-header-layer')).toBe(
      String(LAYER_Z_INDEX.censusHeader)
    );
    expect(readSource('src/features/census/components/censusLayout.css')).toContain(
      'z-index: var(--census-header-layer)'
    );
    expect(readSource('src/features/census/components/moa/moaCompanion.css')).toContain(
      'z-index: var(--moa-layer)'
    );
  });

  it('no deja valores sueltos por encima del apilamiento interno', () => {
    const offenders = SOURCES.flatMap(file =>
      Array.from(readSource(file).matchAll(LOOSE_LAYER))
        .map(match => Number(match[1] ?? match[2] ?? match[3]))
        .filter(value => value > MAX_INTERNAL_LAYER)
        .map(value => `${file}: ${value}`)
    );

    expect(offenders.sort()).toEqual([...INTERNAL_ABOVE_MAX].sort());
  });

  it('no deja valores sueltos en lo que se pinta con position: fixed', () => {
    const classOffenders = SOURCES.filter(file => file.endsWith('.tsx'))
      .filter(file => elementsWithLooseLayer(file, readSource(file), isFixed).length > 0)
      .sort();
    const cssOffenders = SOURCES.filter(file => file.endsWith('.css')).flatMap(file =>
      readSource(file)
        .split('}')
        .filter(block => /position:\s*fixed/.test(block) && /z-index:\s*\d/.test(block))
        .map(() => file)
    );

    expect(classOffenders).toEqual([...FIXED_INSIDE_OWN_BAR].sort());
    expect(cssOffenders).toEqual([]);
  });

  it('reconoce un valor suelto en un elemento fixed aunque no comparta línea con la clase', () => {
    const splitClasses = [
      'export const Probe = () => (',
      '  <div',
      '    className={clsx(',
      "      'fixed inset-0',",
      "      'z-40 bg-white'",
      '    )}',
      '  />',
      ');',
    ].join('\n');
    const inlineStyle = [
      'export const Probe = () => (',
      '  <div',
      '    className="fixed inset-0"',
      '    style={{ zIndex: 40 }}',
      '  />',
      ');',
    ].join('\n');
    const fromScale = [
      'export const Probe = () => (',
      '  <div className="fixed inset-0" style={{ zIndex: LAYER_Z_INDEX.modal }}>',
      '    <span className="relative z-10" />',
      '  </div>',
      ');',
    ].join('\n');

    expect(elementsWithLooseLayer('Probe.tsx', splitClasses, isFixed)).toEqual(['Probe.tsx:2']);
    expect(elementsWithLooseLayer('Probe.tsx', inlineStyle, isFixed)).toEqual(['Probe.tsx:2']);
    expect(elementsWithLooseLayer('Probe.tsx', fromScale, isFixed)).toEqual([]);
    expect(
      elementsWithLooseLayer('Probe.tsx', splitClasses.replace('fixed', 'hhr-navbar'), isPageBar)
    ).toEqual(['Probe.tsx:2']);
  });

  it('no escribe capas numéricas en línea: toda capa en `style` sale de la escala', () => {
    const offenders = SOURCES.filter(file => /\.tsx?$/.test(file)).filter(file =>
      sourceLines(file).some(line => INLINE_NUMERIC_LAYER.test(line))
    );

    expect(offenders).toEqual([]);
  });

  it('no deja valores sueltos en las barras fijas de la página', () => {
    const classOffenders = SOURCES.filter(file => file.endsWith('.tsx')).filter(
      file => elementsWithLooseLayer(file, readSource(file), isPageBar).length > 0
    );
    const cssOffenders = SOURCES.filter(file => file.endsWith('.css')).flatMap(file =>
      readSource(file)
        .split('}')
        .filter(
          block =>
            /top:\s*var\(--hhr-(?:chrome-height|view-sticky-top)\)/.test(block) &&
            /z-index:\s*\d/.test(block)
        )
        .map(() => file)
    );

    expect(classOffenders).toEqual([]);
    expect(cssOffenders).toEqual([]);
  });

  it('pega marcadores y cabecera del censo debajo del aviso de día antiguo, no en su sitio', () => {
    const notice = readSource('src/components/layout/app-content/CensusStaleDayBanner.tsx');
    expect(notice).toContain('zIndex: LAYER_Z_INDEX.staleDayNotice');
    expect(notice).toMatch(/sticky top-\[var\(--hhr-chrome-height\)\] flex h-7 /);

    // El hueco que dejan las demás es su alto: h-7 son 28px.
    expect(readSource('src/index.css')).toMatch(
      /:root:has\(\[data-stale-day-banner\]\)\s*\{\s*--hhr-view-sticky-top:\s*calc\(var\(--hhr-chrome-height\) \+ 28px\);/
    );
    expect(readSource('src/features/bookmarks/components/BookmarkBar.tsx')).toContain(
      'sticky top-[var(--hhr-view-sticky-top)]'
    );
    expect(readSource('src/features/census/components/censusLayout.css')).toContain(
      'top: var(--hhr-view-sticky-top);'
    );
  });
});

describe('escalera interna de la tabla del censo', () => {
  type Rung = keyof typeof CENSUS_TABLE_LAYER;

  /** De abajo hacia arriba. La cabecera fija del censo (capa de página) va entre ambos tramos. */
  const BELOW_STICKY_HEADER: Rung[] = ['bedColumn', 'scrollingHeader', 'rowActions'];
  const ABOVE_STICKY_HEADER: Rung[] = ['staffHeaderHint', 'staffHeaderOverlay'];

  /**
   * Archivos que pintan la escalera y el apilamiento suelto que aún escriben. Los números de la
   * escalera no vuelven a ellos: cada lista solo puede encoger.
   */
  const LADDER_FILES: Record<string, number[]> = {
    'src/features/census/components/censusLayout.css': [],
    'src/features/census/components/CensusTableViewport.tsx': [],
    'src/features/census/components/CensusTableHeader.tsx': [],
    'src/features/census/components/patient-row/PatientMainRowActionCell.tsx': [],
    // Dentro de la cabecera de dotación (contexto propio por su animación): la tarjeta de
    // sincronización con un desplegable abierto y el grupo de selectores bajo el puntero o el foco.
    'src/features/census/components/CensusStaffHeader.tsx': [10, 20, 20],
  };

  /** Adornos de una celda: comparten contexto con la escalera y pasan bajo la columna fija de cama. */
  const CELL_ADORNMENT_FILES = [
    'src/features/census/components/patient-row/DevicesCell.tsx',
    'src/features/census/components/patient-row/ClinicalInitialBlockCells.tsx',
    'src/features/census/components/device-selector/DeviceOverflowButton.tsx',
  ];

  const CENSUS_SOURCES = SOURCES.filter(file => file.startsWith('src/features/census/'));
  const looseLayersOf = (file: string): number[] =>
    Array.from(readSource(file).matchAll(LOOSE_LAYER))
      .map(match => Number(match[1] ?? match[2] ?? match[3]))
      .sort((a, b) => a - b);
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
    // Dentro de la cabecera, la celda fija de cama gana a las que pasan por debajo.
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
    // Sus filas y su dotación compiten con las barras de la página: ninguna pasa sobre la de fecha.
    // Sin empates: con el mismo valor gana la que va después en el documento, que es la del censo.
    for (const [rung, value] of Object.entries(CENSUS_TABLE_LAYER)) {
      expect(value, rung).toBeLessThan(LAYER_Z_INDEX.staleDayNotice);
    }
    // Filas y cabecera desplazable pasan bajo las barras de vista.
    for (const rung of BELOW_STICKY_HEADER) {
      expect(CENSUS_TABLE_LAYER[rung], rung).toBeLessThan(LAYER_Z_INDEX.stickyContent);
    }
  });

  it('deja los adornos de celda bajo la columna fija de cama', () => {
    for (const file of CELL_ADORNMENT_FILES) {
      const adornments = looseLayersOf(file);
      expect(adornments.length, file).toBeGreaterThan(0);
      for (const value of adornments) {
        expect(value, file).toBeLessThan(CENSUS_TABLE_LAYER.bedColumn);
      }
    }
  });

  it('entrega cada peldaño por una variable que alguien lee, y nadie lee una que no exista', () => {
    render(
      <CensusTableViewport>
        <table />
      </CensusTableViewport>
    );
    const viewport = screen.getByRole('region', { name: /Censo de pacientes/ });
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
    // Todo peldaño llega a quien lo pinta: por variable, o en línea la celda de acciones.
    expect(defined.map(([, value]) => value).sort()).toEqual(
      layers.filter(value => value !== CENSUS_TABLE_LAYER.rowActions).sort()
    );
    expect(
      readSource('src/features/census/components/patient-row/PatientMainRowActionCell.tsx')
    ).toContain('zIndex: CENSUS_TABLE_LAYER.rowActions');

    const read = new Set(
      CENSUS_SOURCES.flatMap(file =>
        Array.from(readSource(file).matchAll(/var\((--census-[\w-]+-layer)\)/g)).map(
          match => match[1]!
        )
      )
    );
    expect([...read].sort()).toEqual(defined.map(([name]) => name).sort());
  });

  it('no vuelve a escribir sus números sueltos en los archivos que la pintan', () => {
    for (const [file, allowed] of Object.entries(LADDER_FILES)) {
      expect(looseLayersOf(file), file).toEqual(allowed);
    }
    // La celda de cama de la cabecera y la columna fija leen su capa de la hoja de estilos.
    const styles = readSource('src/features/census/components/censusLayout.css');
    expect(styles).toContain('z-index: var(--census-bed-column-layer)');
    expect(styles).toContain('z-index: var(--census-header-bed-cell-layer)');
  });
});
