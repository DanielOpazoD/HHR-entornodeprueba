import type { TableColumnConfig } from '@/context/TableConfigContext';
import type { CensusAccessProfile } from '@/shared/access/censusAccessProfile';
import { isSpecialistCensusAccessProfile } from '@/shared/access/censusAccessProfile';

/**
 * Columnas ocultas para todos los perfiles (rediseño censo 2026):
 * - rut / age: integradas a la columna única "Paciente" (PatientIdentityCell).
 * - cqx: oculta sin borrar el campo surgicalComplication del registro.
 * - type: "Tipo de cama" oculta; su lugar lo ocupa ahora el Estado clínico (círculo).
 * Las claves siguen existiendo en TableColumnConfig para no romper configuraciones
 * guardadas ni fixtures; solo dejan de renderizarse y aportan ancho 0.
 */
export const HIDDEN_CENSUS_COLUMNS: readonly (keyof TableColumnConfig)[] = [
  'rut',
  'age',
  'cqx',
  'type',
  // Especialidad: ya no es columna propia; se muestra como etiqueta de texto junto a la fecha de
  // ingreso en la celda "Paciente" (PatientIdentityCell). Se sigue editando desde el editor de
  // Diagnóstico. La clave se mantiene por compatibilidad.
  'specialty',
] as const;

export const SPECIALIST_HIDDEN_CENSUS_COLUMNS: readonly (keyof TableColumnConfig)[] = [
  'status',
  'dmi',
  'scores',
  'cqx',
  'upc',
] as const;

// Presentation only. Keep saved widths intact, including wider custom columns.
const MINIMUM_WIDTHS = {
  actions: 40,
  bed: 70,
  status: 32,
  name: 246,
  access: 64,
  diagnosis: 280,
  admission: 128, // Keep three-digit pressure readings separate from the heart rate.
  dmi: 96,
  scores: 138,
  upc: 48,
} satisfies Partial<TableColumnConfig>;
const sizedColumns = Object.keys(MINIMUM_WIDTHS) as (keyof typeof MINIMUM_WIDTHS)[];

export const hasCustomCensusWidths = (columns: TableColumnConfig): boolean =>
  sizedColumns.some(key => columns[key] > MINIMUM_WIDTHS[key]);

export const isVisibleCensusColumn = (
  column: keyof TableColumnConfig,
  accessProfile: CensusAccessProfile = 'default'
): boolean =>
  !HIDDEN_CENSUS_COLUMNS.includes(column) &&
  (!isSpecialistCensusAccessProfile(accessProfile) ||
    !SPECIALIST_HIDDEN_CENSUS_COLUMNS.includes(column));

export const resolveVisibleCensusColumnKeys = (
  columns: TableColumnConfig,
  accessProfile: CensusAccessProfile = 'default'
): Array<keyof TableColumnConfig> =>
  (Object.keys(columns) as Array<keyof TableColumnConfig>).filter(column =>
    isVisibleCensusColumn(column, accessProfile)
  );

export const resolveVisibleCensusColumns = (
  columns: TableColumnConfig,
  accessProfile: CensusAccessProfile = 'default'
): TableColumnConfig => {
  const projected = { ...columns };
  for (const key of HIDDEN_CENSUS_COLUMNS) projected[key] = 0;
  for (const key of sizedColumns) projected[key] = Math.max(columns[key], MINIMUM_WIDTHS[key]);
  if (isSpecialistCensusAccessProfile(accessProfile)) {
    for (const key of SPECIALIST_HIDDEN_CENSUS_COLUMNS) projected[key] = 0;
  }
  return projected;
};

export const resolveVisibleCensusColumnCount = (
  columns: TableColumnConfig,
  accessProfile: CensusAccessProfile = 'default'
): number => resolveVisibleCensusColumnKeys(columns, accessProfile).length;

export const resolveVisibleCensusTotalWidth = (
  columns: TableColumnConfig,
  accessProfile: CensusAccessProfile = 'default'
): number =>
  (
    Object.entries(resolveVisibleCensusColumns(columns, accessProfile)) as Array<
      [keyof TableColumnConfig, number]
    >
  ).reduce(
    (sum, [column, width]) => (isVisibleCensusColumn(column, accessProfile) ? sum + width : sum),
    0
  );
