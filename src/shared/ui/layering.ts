/**
 * Escala única de capas (z-index) de la aplicación, de abajo hacia arriba.
 *
 * barras de vista < cabecera del censo < aviso de día antiguo < barra de fecha < Moa < navegación < avisos de página
 *   < desplegables de página < paneles laterales < menú de dispositivos < modal
 *   < desplegables abiertos desde un modal < confirmación < toast < bloqueo.
 *
 * Toda capa que se pinte por portal, con `position: fixed` o como barra fija de la página toma
 * su valor de aquí. Fuera de la escala solo queda el apilamiento interno de un componente
 * (celdas y columnas fijas de una tabla, un menú `absolute` dentro de su barra o de su modal),
 * con valores de 1 a 50 y sin `fixed`. Lo vigila `layering.test.tsx`, que lista las pocas
 * excepciones internas que ya existían. La tabla del censo nombra su apilamiento interno en
 * `censusLayers.ts` (`CENSUS_TABLE_LAYER`), porque sus filas compiten con las barras de la página.
 */
export const LAYER_Z_INDEX = {
  /**
   * Barras pegajosas de una vista, bajo la barra de fecha: marcadores y explorador clínico.
   * Sobre las filas del censo y la cabecera que se desplaza con ellas
   * (`CENSUS_TABLE_LAYER`), que pasan por debajo al bajar la página.
   */
  stickyContent: 37,
  /** Cabecera fija del censo: sobre sus filas (`CENSUS_TABLE_LAYER`) y bajo la barra de fecha y sus menús. */
  censusHeader: 38,
  /**
   * Aviso de día antiguo, pegado bajo la barra de fecha: dice qué día se está viendo, así que nada
   * del censo lo tapa, tampoco la dotación con un desplegable abierto (`CENSUS_TABLE_LAYER`).
   */
  staleDayNotice: 41,
  /** Barra de fecha: sobre toda la escalera del censo. Sus menús viven dentro de ella. */
  dateStrip: 42,
  /** Moa flotante: sobre la barra de fecha, bajo la navegación y los avisos de página. */
  companion: 45,
  /** Barra de navegación; sus menús viven dentro de ella y caen sobre la barra de fecha. */
  navbar: 60,
  /** Barras y avisos flotantes anclados al borde de la ventana: sobre la página, bajo desplegables y paneles. */
  pageNotice: 90,
  /**
   * Desplegables, menús y popovers abiertos desde una fila o una barra: sobre todo lo fijo de la
   * página, bajo el velo de un panel lateral. Comparten valor: se cierran al pulsar fuera y, si
   * coinciden, gana el último abierto.
   */
  pagePopover: 120,
  /** Paneles laterales del censo: sobre el contenido, siempre bajo cualquier modal. */
  drawerBackdrop: 1100,
  drawer: 1101,
  /** Bandeja flotante de formularios minimizados: accesible sobre paneles laterales, bajo dropdowns y modales. */
  minimizedDock: 1102,
  /**
   * Menú de dispositivos y nota de escalas: los únicos desplegables de página que ganan también a
   * paneles laterales y bandeja. Unirlos a `pagePopover` cambiaría ese orden; queda por decidir.
   */
  dropdown: 9000,
  /** Modales y su velo. Los modales anidados comparten valor y se apilan por orden de apertura. */
  modal: 10000,
  /** Visor a pantalla completa abierto desde un modal (DICOM, fotos, imagen de un aviso). */
  modalViewer: 10001,
  /** Desplegables, popovers y paneles por portal abiertos desde un modal: siempre sobre él. */
  modalPopover: 10100,
  /** Confirmaciones y alertas globales: sobre el modal o el desplegable que las pide. */
  confirmDialog: 10200,
  /** Avisos emergentes: visibles sobre cualquier modal o confirmación. */
  toast: 10300,
  /** Bloqueos de pantalla completa (actualización obligatoria): sobre todo lo demás. */
  blocker: 11000,
} as const;
