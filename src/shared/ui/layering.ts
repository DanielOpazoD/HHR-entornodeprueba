/**
 * Escala única de capas (z-index) de la aplicación, de abajo hacia arriba.
 *
 * contenido fijo < paneles laterales < desplegables de página < modal
 *   < desplegables abiertos desde un modal < confirmación < toast < bloqueo.
 *
 * Toda capa que se pinte por portal o a pantalla completa debe tomar su valor de aquí.
 * Los valores bajos internos de tablas y del censo (1–120) aún viven en sus componentes.
 */
export const LAYER_Z_INDEX = {
  stickyContent: 30,
  /** Paneles laterales del censo: sobre el contenido, siempre bajo cualquier modal. */
  drawerBackdrop: 1100,
  drawer: 1101,
  /** Bandeja flotante de formularios minimizados: accesible sobre paneles laterales, bajo dropdowns y modales. */
  minimizedDock: 1102,
  /** Desplegables y tooltips abiertos desde el contenido de la página: bajo cualquier modal. */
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
