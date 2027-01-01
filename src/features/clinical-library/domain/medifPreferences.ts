import {
  MEDIF_FIELDS,
  isMedifFixedField,
  MEDIF_GROUPS,
  MEDIF_FIELD_ALIASES,
  getMedifGroupFieldIds,
  isMedifFieldId,
  type MedifValues,
} from './medifSchema';

/** Visibility-only selection: 45 selected variables, expanded to complete questions at load. */
export const MEDIF_DEFAULT_HIDDEN_SELECTION: readonly string[] = [
  'p2_prognosis',
  'p3_firma_medico_texto',
  'p1_seguro_viaje',
  'p1_itinerario_1_pnr',
  'p1_itinerario_2_desde',
  'p1_itinerario_2_hacia',
  'p1_itinerario_2_fecha',
  'p1_itinerario_2_pnr',
  'p1_oficina_agencia',
  'p1_telefono_agencia',
  'p1_acompanante_4',
  'p1_contacto_sin_acompanante_1',
  'p1_contacto_sin_acompanante_2',
  'p1_perro_asistencia',
  'p1_compania_ambulancia',
  'p1_telefono_ambulancia',
  'p1_direccion_destino',
  'p1_hipoxia_si',
  'p1_hipoxia_no',
  'p1_hipoxia_inseguro',
  'p1_declaracion_lugar',
  'p1_declaracion_firma',
  'p1_declaracion_telefono',
  'p2_telefono_medico',
  'p2_email_medico',
  'p2_informe_medico',
  'p2_antecedente_4',
  'p2_antecedente_5',
  'p2_oxigeno_si',
  'p2_oxigeno_no',
  'p2_oxigeno_modelo',
  'p2_oxigeno_marca',
  'p2_oxigeno_flujo',
  'p2_oxigeno_bateria_duracion',
  'p2_oxigeno_horas_requeridas',
  'p2_oxigeno_desconexion_si',
  'p2_oxigeno_desconexion_no',
  'p2_hospitalizacion_escalas_si',
  'p2_hospitalizacion_escalas_no',
  'p2_estable_no',
  'p3_cirugia_abierta',
  'p3_cirugia_laparoscopica',
  'p3_cirugia_otra',
  'p3_complicaciones_si',
  'p3_complicaciones_no',
];

export interface MedifPreferences {
  version: 4;
  hiddenFieldIds: string[];
}

export type MedifPreferencesStorage = Pick<Storage, 'getItem' | 'setItem'>;
export const MEDIF_PREFERENCES_STORAGE_KEY = 'hhr.medif.preferences.v1';

export const emptyMedifPreferences = (): MedifPreferences => ({ version: 4, hiddenFieldIds: [] });

const getVisibilityUnit = (fieldId: string): readonly string[] => {
  if (!isMedifFieldId(fieldId))
    throw new Error('La configuración contiene un campo MEDIF desconocido.');
  const aliases = MEDIF_FIELD_ALIASES.find(ids => ids.includes(fieldId));
  if (aliases) return aliases;
  const choice = MEDIF_GROUPS.find(
    group => group.type === 'choice' && group.options.some(option => option.fieldId === fieldId)
  );
  return choice ? getMedifGroupFieldIds(choice) : [fieldId];
};

/** Hiding a response hides every alternative or copy of a shared value. */
const normalizeHiddenFieldIds = (fieldIds: string[]): string[] => {
  const hidden = new Set(fieldIds.flatMap(fieldId => [...getVisibilityUnit(fieldId)]));
  return MEDIF_FIELDS.filter(field => hidden.has(field.id) && !isMedifFixedField(field.id)).map(
    field => field.id
  );
};

/** Initial visibility preset; each call returns independent, editable preferences. */
export const defaultMedifPreferences = (): MedifPreferences => ({
  version: 4,
  hiddenFieldIds: normalizeHiddenFieldIds([...MEDIF_DEFAULT_HIDDEN_SELECTION]),
});

/** Strict whitelist: preference files cannot smuggle patient values or unknown properties. */
export const validateMedifPreferences = (value: unknown): MedifPreferences => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('El archivo no contiene una configuración MEDIF válida.');
  }
  const record = value as Record<string, unknown>;
  if (
    Object.keys(record).some(key => key !== 'version' && key !== 'hiddenFieldIds') ||
    ![1, 2, 3, 4].includes(record.version as number) ||
    !Array.isArray(record.hiddenFieldIds) ||
    record.hiddenFieldIds.length > MEDIF_FIELDS.length ||
    record.hiddenFieldIds.some(id => typeof id !== 'string' || !isMedifFieldId(id))
  ) {
    throw new Error(
      'La configuración MEDIF debe tener versión 1, 2, 3 o 4 y solo identificadores conocidos.'
    );
  }
  return { version: 4, hiddenFieldIds: normalizeHiddenFieldIds(record.hiddenFieldIds as string[]) };
};

const parseMedifPreferences = (json: string): unknown => {
  if (json.length > 50_000)
    throw new Error('El archivo de configuración MEDIF es demasiado grande.');
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error('El archivo de configuración MEDIF no es un JSON válido.');
  }
  return parsed;
};

/** Explicit imports preserve the file's selection; version 1 does not imply the initial preset. */
export const importMedifPreferences = (json: string): MedifPreferences =>
  validateMedifPreferences(parseMedifPreferences(json));

export const exportMedifPreferences = (preferences: MedifPreferences): string =>
  JSON.stringify(validateMedifPreferences(preferences), null, 2);

export const migrateMedifPreferencesJson = (
  saved: string
): { preferences: MedifPreferences; migrated: boolean } => {
  const parsed = parseMedifPreferences(saved);
  const preferences = validateMedifPreferences(parsed);
  const version = (parsed as { version: number }).version;
  if (version === 4) return { preferences, migrated: false };
  // Apply requested UI removals once; later visibility choices remain untouched.
  const previousIds =
    version === 1
      ? [...MEDIF_DEFAULT_HIDDEN_SELECTION, ...preferences.hiddenFieldIds]
      : preferences.hiddenFieldIds;
  const migrated: MedifPreferences = {
    version: 4,
    hiddenFieldIds: normalizeHiddenFieldIds(
      [...previousIds, 'p2_prognosis', 'p3_firma_medico_texto'].filter(
        id => version >= 3 || (id !== 'p2_instrucciones_si' && id !== 'p2_instrucciones_no')
      )
    ),
  };
  return { preferences: migrated, migrated: true };
};

export const setMedifFieldHidden = (
  preferences: MedifPreferences,
  fieldId: string,
  hidden: boolean
): MedifPreferences => {
  const current = new Set(validateMedifPreferences(preferences).hiddenFieldIds);
  for (const id of getVisibilityUnit(fieldId)) {
    if (hidden) current.add(id);
    else current.delete(id);
  }
  return { version: 4, hiddenFieldIds: normalizeHiddenFieldIds([...current]) };
};

export const isMedifFieldHidden = (preferences: MedifPreferences, fieldId: string): boolean =>
  preferences.hiddenFieldIds.includes(fieldId);

/** Returns a new whitelist of visible values; the draft in memory is never modified. */
export const filterMedifExportValues = (
  values: MedifValues,
  preferences: MedifPreferences
): MedifValues => {
  const hidden = new Set(validateMedifPreferences(preferences).hiddenFieldIds);
  return Object.fromEntries(
    MEDIF_FIELDS.filter(field => !hidden.has(field.id)).map(field => [
      field.id,
      values[field.id] ?? '',
    ])
  );
};
