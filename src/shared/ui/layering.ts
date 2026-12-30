export const LAYER_Z_INDEX = {
  stickyContent: 30,
  /** Paneles laterales del censo: sobre el contenido, siempre bajo cualquier modal. */
  drawerBackdrop: 1100,
  drawer: 1101,
  /** Bandeja flotante de formularios minimizados: accesible sobre paneles laterales, bajo dropdowns y modales. */
  minimizedDock: 1102,
  dropdown: 9000,
  modal: 10000,
  blocker: 11000,
} as const;
