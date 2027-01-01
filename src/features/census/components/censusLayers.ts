import type { CSSProperties } from 'react';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';

/**
 * Escalera interna de la tabla del censo, de abajo hacia arriba.
 *
 * adornos de celda < columna fija de cama < cabecera que se desplaza con la tabla
 *   < celda de acciones < (barras de vista: `LAYER_Z_INDEX.stickyContent`)
 *   < (cabecera fija: `LAYER_Z_INDEX.censusHeader`)
 *   < dotación con nombre a la vista < dotación con desplegable abierto.
 *
 * Ni la tabla ni sus filas crean un contexto de apilamiento: las capas de sus celdas, de su
 * cabecera y de la dotación se miden contra las de la página (`LAYER_Z_INDEX`), y por eso
 * ninguna supera a la barra de fecha.
 * No son capas de página —nada de esto va por portal ni con `position: fixed`—, así que viven
 * aquí y no en la escala única. Los adornos de una celda (un botón o un contador sobre su
 * contenido, de 1 a 10 y escritos sueltos) comparten el contexto: la escalera empieza por encima
 * de ellos para que pasen bajo la columna fija de cama.
 *
 * Quien pinta cada peldaño lee su nombre: `censusLayout.css` y las clases de la cabecera y de la
 * dotación lo reciben por las variables CSS de abajo; la celda de acciones, en línea.
 */
export const CENSUS_TABLE_LAYER = {
  /** Columna fija de cama: sobre las celdas que pasan por debajo al desplazar la tabla en horizontal. */
  bedColumn: 20,
  /** Cabecera cuando la tabla desborda: se desplaza con ella dentro de su marco, sin pegarse a la página. */
  scrollingHeader: 30,
  /** Celda de acciones de la fila: sobre la columna fija de cama, bajo las barras de vista. */
  rowActions: 36,
  /** Dotación mientras muestra el nombre completo de un selector: sobre la cabecera fija del censo. */
  staffHeaderHint: 39,
  /**
   * Dotación con un desplegable propio abierto (monitor de Eloísa): sobre la cabecera fija del
   * censo, siempre bajo el aviso de día antiguo (`LAYER_Z_INDEX.staleDayNotice`).
   */
  staffHeaderOverlay: 40,
} as const;

/**
 * Apilamiento dentro de la cabecera de la tabla, que sí crea contexto propio: sus celdas solo
 * compiten entre sí.
 */
export const CENSUS_HEADER_LAYER = {
  /** Celdas de la cabecera. */
  cell: 20,
  /** Celda de cama de la cabecera: fija a la izquierda, sobre las demás al desplazar en horizontal. */
  bedCell: 31,
} as const;

/** Variables que `CensusTableViewport` entrega a la tabla; `--census-header-layer` es capa de página. */
export const CENSUS_TABLE_LAYER_VARIABLES = {
  '--census-bed-column-layer': CENSUS_TABLE_LAYER.bedColumn,
  '--census-scrolling-header-layer': CENSUS_TABLE_LAYER.scrollingHeader,
  '--census-header-layer': LAYER_Z_INDEX.censusHeader,
  '--census-header-cell-layer': CENSUS_HEADER_LAYER.cell,
  '--census-header-bed-cell-layer': CENSUS_HEADER_LAYER.bedCell,
} as CSSProperties;

/** Variables que la cabecera de dotación se entrega a sí misma para sus dos elevaciones condicionales. */
export const CENSUS_STAFF_HEADER_LAYER_VARIABLES = {
  '--census-staff-hint-layer': CENSUS_TABLE_LAYER.staffHeaderHint,
  '--census-staff-overlay-layer': CENSUS_TABLE_LAYER.staffHeaderOverlay,
} as CSSProperties;
