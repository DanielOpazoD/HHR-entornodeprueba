/**
 * PDF coordinate mapping for "Solicitud de Imágenes" form fields.
 * Y coordinates are from the BOTTOM of the page (PDF standard).
 * Extracted via PDF field mapping tool.
 */
export const SOLICITUD_FIELD_COORDS = {
  // Full name: one line from «Nombre Completo:» to the «Ficha» divider (x ≈ 462).
  nombreCompleto: { x: 117.57, y: 766.71, maxWidth: 334 },

  // RUT
  rut: { x: 60.47, y: 750.58, maxWidth: 135.01 },

  // Age
  edad: { x: 229.74, y: 750.58, maxWidth: 52.39 },

  // Birth date
  fechaNacimiento: { x: 472.95, y: 750.58, maxWidth: 88.68 },

  // Diagnosis
  diagnostico: { x: 94, y: 737.5, maxWidth: 484 },

  // The separators are already printed. Keep each group within its own space.
  dia: { x: 142, y: 787, maxWidth: 9.25 },
  mes: { x: 161.75, y: 787, maxWidth: 9.25 },
  anio: { x: 178.25, y: 787, maxWidth: 18.5 },

  // Requesting Physician
  medicoTratante: { x: 309, y: 116, maxWidth: 150 },
};

/**
 * PDF coordinate mapping for "Encuesta Medio Contraste" form fields.
 */
export const ENCUESTA_FIELD_COORDS = {
  // Full name: the «Nombre:» line ends before «Edad:» (x ≈ 330).
  nombreCompleto: { x: 99.57, y: 646.73, maxWidth: 226 },
  edad: { x: 361, y: 646.73, maxWidth: 30.5 },
  rut: { x: 423.13, y: 646.73, maxWidth: 135.01 },
  diaNacimiento: { x: 166, y: 585.5, maxWidth: 10 },
  mesNacimiento: { x: 187, y: 585.5, maxWidth: 10 },
  anioNacimiento: { x: 206.5, y: 585.5, maxWidth: 20 },
  diagnostico: { x: 58, y: 484, maxWidth: 505 },
  medicoTratante: { x: 409.0, y: 615.4, maxWidth: 150.02 },
};

/**
 * PDF coordinate mapping for "Consentimiento Informado General".
 */
export const CONSENTIMIENTO_FIELD_COORDS = {
  // Full name: the «Nombre Paciente:» line ends at the right margin (x ≈ 522).
  nombreCompleto: { x: 188.4, y: 649.0, maxWidth: 326 },
  rut: { x: 130.87, y: 624.51, maxWidth: 131.31 },
  edad: { x: 314.21, y: 624.51, maxWidth: 50.95 },
  diagnostico: { x: 142.75, y: 595.5, maxWidth: 373 },
  dia: { x: 393, y: 690, maxWidth: 13 },
  mes: { x: 437, y: 690, maxWidth: 13 },
  anio: { x: 483, y: 690, maxWidth: 24 },
  medicoTratante: { x: 145.52, y: 155.19, maxWidth: 152.03 }, // NombreyapellidoMed in JSON
};

/**
 * Measured PDF signature & stamp rectangles (bottom-left origin, PDF points) for each template.
 * Shared as the single source of truth between PDF generation and live viewer preview.
 */
// Both images belong inside the right-hand FIRMA cell (x 464–570), clear of the physician.
export const SOLICITUD_SIGNATURE_RECT = { x: 466, y: 105, width: 42, height: 33 } as const;
const SOLICITUD_STAMP_RECT = { x: 511, y: 105, width: 56, height: 33 } as const;
export const ENCUESTA_SIGNATURE_RECT = {
  x: 90,
  y: 85,
  width: 176,
  height: 45,
} as const;
export const CONSENTIMIENTO_SIGNATURE_RECT = {
  x: 330,
  y: 154,
  width: 185,
  height: 44,
} as const;

// The editor and the printed document share the same edges and field baselines.
export const IMAGING_TEMPLATES = {
  solicitud: {
    pageWidth: 612,
    pageHeight: 936,
    defaultRect: SOLICITUD_SIGNATURE_RECT,
    stampRect: SOLICITUD_STAMP_RECT,
    fields: SOLICITUD_FIELD_COORDS,
    imageSrc: '/docs/solicitud-imagen.webp',
    pdfPath: '/docs/solicitud-imagen.pdf',
    prefix: 'Solicitud',
  },
  encuesta: {
    pageWidth: 612,
    pageHeight: 792,
    defaultRect: ENCUESTA_SIGNATURE_RECT,
    stampRect: undefined,
    fields: ENCUESTA_FIELD_COORDS,
    imageSrc: '/docs/encuesta-contraste.webp',
    pdfPath: '/docs/encuesta-contraste.pdf',
    prefix: 'Encuesta',
  },
  consentimiento: {
    pageWidth: 595.25,
    pageHeight: 842,
    defaultRect: CONSENTIMIENTO_SIGNATURE_RECT,
    stampRect: undefined,
    fields: CONSENTIMIENTO_FIELD_COORDS,
    imageSrc: '/docs/consentimiento.png',
    pdfPath: '/docs/consentimiento.pdf',
    prefix: 'Consentimiento',
  },
} as const;
