const CLINICAL_DOCUMENT_MIN_TEXT_LENGTH = 80;
const CLINICAL_DOCUMENT_IMPORT_FIELDS = [
  'antecedentes',
  'historiaEvolucionClinica',
  'examenesComplementarios',
  'diagnosticosEgreso',
  'planEgreso',
];
const ADMINISTRATIVE_IDENTIFIER_PATTERNS = [
  /\b(?:nombre(?:\s+completo)?|paciente)\s*:\s*[^.;\n]+[.;]?/gi,
  /\b(?:rut|run|r\.?\s*u\.?\s*t\.?)\s*:?\s*[0-9.\-kK]+[.;]?/gi,
  /\b(?:ficha|identificaci[oó]n)\s*:?\s*[A-Z0-9.\-_/]+[.;]?/gi,
  /\b\d{1,2}(?:\.\d{3}){2}-[\dkK]\b/g,
  /\b\d{7,8}-[\dkK]\b/g,
];

const stripCodeFence = value => {
  const trimmed = String(value || '').trim();
  const match = trimmed.match(/```(?:json|text)?\s*([\s\S]*?)```/);
  return match?.[1]?.trim() ?? trimmed;
};

const normalizeImportText = value =>
  String(value || '')
    .replace(/\r/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

const sanitizeClinicalImportText = value => {
  const normalized = normalizeImportText(value);
  if (!normalized) return '';
  return normalizeImportText(
    normalized
      .split('\n')
      .map(line =>
        ADMINISTRATIVE_IDENTIFIER_PATTERNS.reduce(
          (current, pattern) => current.replace(pattern, ''),
          line
        )
          .replace(/^[\s,;.:/-]+|[\s,;:/-]+$/g, '')
          .trim()
      )
      .filter(Boolean)
      .join('\n')
  );
};

const parseClinicalImportJson = raw => {
  try {
    const parsed = JSON.parse(stripCodeFence(raw));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ok: false,
        error: 'La respuesta IA no tiene el formato esperado para generar la epicrisis.',
      };
    }
    const document = {};
    for (const field of CLINICAL_DOCUMENT_IMPORT_FIELDS) {
      if (typeof parsed[field] !== 'string') {
        return {
          ok: false,
          error: 'La respuesta IA no tiene el formato esperado para generar la epicrisis.',
        };
      }
      document[field] = sanitizeClinicalImportText(parsed[field]);
    }
    return { ok: true, data: document };
  } catch {
    return { ok: false, error: 'La respuesta IA no pudo leerse como JSON valido.' };
  }
};

const sanitizeSuggestedAttachmentName = (rawName, originalFileName) => {
  const cleaned = stripCodeFence(rawName)
    .replace(/^["']|["']$/g, '')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;
  const extMatch = String(originalFileName || '')
    .trim()
    .match(/\.([A-Za-z0-9]{1,8})$/);
  const extension = extMatch?.[1] ? `.${extMatch[1].toLowerCase()}` : '';
  const withoutTrailingExtension = extension
    ? cleaned.replace(/\.[A-Za-z0-9]{1,8}$/i, '').trim()
    : cleaned;
  const baseName = withoutTrailingExtension.slice(0, 80).trim();
  return baseName ? `${baseName}${extension}` : null;
};

const SUPPORTED_CODE_SEARCH_CATALOGS = new Set([
  'cie10',
  'fonasa_interventions',
  'fonasa_procedures',
]);

const buildCie10Prompt = query => `
Eres un experto en codificación CIE-10 (Clasificación Internacional de Enfermedades, 10a revisión) en español.

El usuario busca: "${query}"

Responde ÚNICAMENTE con un array JSON de hasta 8 códigos CIE-10 más relevantes para esta búsqueda.
Cada elemento debe tener: code (código CIE-10), description (descripción en español), category (categoría).

Ejemplo de formato de respuesta (solo el JSON, sin texto adicional):
[
  {"code": "J18.9", "description": "Neumonía, no especificada", "category": "Respiratorias"},
  {"code": "J15.9", "description": "Neumonía bacteriana, no especificada", "category": "Respiratorias"}
]

IMPORTANTE: Responde SOLO con el JSON, sin explicaciones ni markdown.
`;

const buildFonasaPrompt = (catalog, query) => {
  const isInterventions = catalog === 'fonasa_interventions';
  const catalogLabel = isInterventions
    ? 'Anexo 9 - Intervenciones Quirúrgicas'
    : 'Anexo 14 - Procedimientos';
  const annex = isInterventions ? 'Anexo 9' : 'Anexo 14';
  return `
Eres un codificador experto de procedimientos médicos FONASA en Chile.

CATÁLOGO: ${catalogLabel}

TAREA: Dada la consulta "${query}", devuelve hasta 8 códigos FONASA del ${annex} que mejor representen lo solicitado.

IMPORTANTE:
- Interpreta abreviaturas médicas chilenas (Qx, trat., quir., etc.)
- Interpreta sinónimos y conceptos ("vesícula" → colecistectomía)
- Los códigos FONASA son de 7 dígitos
- Devuelve SOLO JSON válido, sin texto adicional ni bloques de código

Formato de respuesta (JSON array):
[{"code": "1234567", "description": "Descripción del procedimiento"}]
`;
};

const buildCodeSearchPrompt = (catalog, query) => {
  if (catalog === 'fonasa_interventions' || catalog === 'fonasa_procedures') {
    return {
      systemPrompt:
        'Eres un codificador experto en arancel FONASA de Chile en español. Debes responder solo con JSON válido.',
      userPrompt: buildFonasaPrompt(catalog, query),
    };
  }
  return {
    systemPrompt:
      'Eres un experto en codificación CIE-10 en español. Debes responder solo con JSON válido.',
    userPrompt: buildCie10Prompt(query),
  };
};

const sanitizeAttachmentFilenameForPrompt = rawName => {
  const trimmed = String(rawName || '').trim();
  if (!trimmed) return 'adjunto';
  const extMatch = trimmed.match(/\.([A-Za-z0-9]{1,8})$/);
  const extension = extMatch?.[1] ? `.${extMatch[1].toLowerCase()}` : '';
  const stem = extension ? trimmed.slice(0, -extension.length) : trimmed;
  const normalizedStem = stem
    .replace(/[_]+/g, ' ')
    .replace(/\b\d{1,2}(?:[.\s]\d{3}){2}[-\s]?[\dkK]\b/g, '')
    .replace(/\b\d{7,8}[-\s]?[\dkK]\b/g, '');
  const sanitizedStem = sanitizeClinicalImportText(normalizedStem)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return `${sanitizedStem || 'adjunto'}${extension}`;
};

const buildClinicalDocumentImportPrompt = sourceText => ({
  systemPrompt: [
    'Eres un transformador de formato clinico para documentos hospitalarios en espanol.',
    'Tu tarea es ordenar contenido explicito de informes de traslado hacia una epicrisis de traslado.',
    'No diagnostiques, no resumas inventando y no agregues datos clinicos ausentes.',
    'Devuelve solo JSON valido, sin Markdown, sin comentarios y sin texto adicional.',
  ].join('\n'),
  userPrompt: [
    'Convierte el texto fuente en este JSON exacto:',
    '{"antecedentes":"","historiaEvolucionClinica":"","examenesComplementarios":"","diagnosticosEgreso":"","planEgreso":""}',
    '',
    'Reglas:',
    '- Usa solo informacion explicita del texto fuente.',
    '- Conserva negaciones, fechas, dosis, farmacos, procedimientos y nombres propios cuando aparezcan.',
    '- No copies identificadores administrativos del paciente dentro de las secciones: omite nombre, nombre completo, paciente, RUT, RUN, ficha o identificacion. Esos datos ya existen en el encabezado de la epicrisis.',
    '- Si una seccion no tiene informacion explicita, deja el string vacio.',
    '- planEgreso debe contener indicaciones y continuidad de manejo en el centro receptor cuando el informe de traslado lo indique.',
    '- No agregues conclusiones, diagnosticos, examenes ni tratamientos no mencionados.',
    '',
    'Texto fuente:',
    sourceText,
  ].join('\n'),
});

const buildAttachmentNamePrompt = request => {
  const safeOriginalFileName = sanitizeAttachmentFilenameForPrompt(
    request.attachment.originalFileName
  );
  const safeDisplayName = sanitizeAttachmentFilenameForPrompt(request.attachment.displayName);
  return {
    systemPrompt: [
      'Eres un asistente clinico que propone nombres cortos y seguros para archivos adjuntos.',
      'No incluyas nombres de pacientes, RUT, ficha, telefonos ni otros identificadores personales.',
      'Devuelve solo un nombre de archivo, sin Markdown, sin comillas y sin explicaciones.',
    ].join('\n'),
    userPrompt: [
      'Sugiere un nombre visible para este adjunto clinico.',
      'Debe ser especifico, breve, en espanol clinico, y conservar la extension original si existe.',
      '',
      `Nombre original: ${safeOriginalFileName}`,
      `Nombre visible actual: ${safeDisplayName}`,
      `Tipo de archivo: ${request.attachment.fileKind}`,
      `MIME: ${request.attachment.contentType || 'desconocido'}`,
      `Tipo de documento clinico: ${
        request.document?.documentType || request.attachment.documentType || 'no especificado'
      }`,
      `Fecha de hospitalizacion/documento: ${
        request.document?.admissionDate ||
        request.attachment.admissionDate ||
        request.document?.sourceDailyRecordDate ||
        request.attachment.sourceDailyRecordDate ||
        'no especificada'
      }`,
      '',
      'Ejemplos de estilo: Eco abdomen ingreso.pdf, Foto herida evolucion.jpg, Informe cardiologia.pdf.',
    ].join('\n'),
  };
};

module.exports = {
  CLINICAL_DOCUMENT_MIN_TEXT_LENGTH,
  SUPPORTED_CODE_SEARCH_CATALOGS,
  buildAttachmentNamePrompt,
  buildCie10Prompt,
  buildClinicalDocumentImportPrompt,
  buildCodeSearchPrompt,
  buildFonasaPrompt,
  parseClinicalImportJson,
  sanitizeAttachmentFilenameForPrompt,
  sanitizeClinicalImportText,
  sanitizeSuggestedAttachmentName,
  stripCodeFence,
};
