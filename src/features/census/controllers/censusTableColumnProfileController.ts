import type { TableColumnConfig } from '@/context/TableConfigContext';
import {
  isSpecialistCensusAccessProfile,
  type CensusAccessProfile,
} from '@/shared/access/censusAccessProfile';

interface CensusHeaderColumn {
  key: Exclude<keyof TableColumnConfig, 'actions'>;
  label: string;
  minWidth: number;
  title?: string;
  className?: string;
  hideForSpecialist?: boolean;
}

const ACTIONS_MIN_WIDTH = 40;
const HEADER_COLUMNS: readonly CensusHeaderColumn[] = [
  { key: 'bed', label: 'Cama', minWidth: 70 },
  { key: 'status', label: '', minWidth: 32, hideForSpecialist: true },
  { key: 'name', label: 'Paciente', minWidth: 246 },
  // En impresión se colapsa el ancho de los accesos, pero cuentan para el colSpan.
  {
    key: 'access',
    label: '',
    minWidth: 64,
    title: 'Ficha clínica, laboratorio, imágenes y documentos del paciente',
  },
  { key: 'diagnosis', label: 'Diagnóstico', minWidth: 280 },
  // Signos conserva la clave histórica de las preferencias guardadas.
  {
    key: 'admission',
    label: 'Signos',
    minWidth: 128,
    title: 'Signos vitales (PA · FC · SatO₂ · T°)',
  },
  {
    key: 'dmi',
    label: 'DMI',
    minWidth: 96,
    title: 'Dispositivos médicos invasivos',
    hideForSpecialist: true,
  },
  {
    key: 'scores',
    label: 'Scores',
    minWidth: 138,
    title: 'Escalas de enfermería (Braden UPP · Downton caídas)',
    hideForSpecialist: true,
  },
  { key: 'upc', label: 'UPC', minWidth: 48, className: 'border-r-0', hideForSpecialist: true },
];
const SPECIALIST_HEADERS = HEADER_COLUMNS.filter(column => !column.hideForSpecialist);

export const getCensusHeaderColumns = (profile: CensusAccessProfile = 'default') =>
  isSpecialistCensusAccessProfile(profile) ? SPECIALIST_HEADERS : HEADER_COLUMNS;

export const hasCustomCensusWidths = (columns: TableColumnConfig): boolean =>
  columns.actions > ACTIONS_MIN_WIDTH ||
  HEADER_COLUMNS.some(({ key, minWidth }) => columns[key] > minWidth);

export const resolveCensusTableProjection = (
  columns: TableColumnConfig,
  profile: CensusAccessProfile = 'default'
) => {
  const headers = getCensusHeaderColumns(profile);
  // Las claves antiguas y las ocultas mantienen ancho cero solo en la vista.
  const projectedColumns: TableColumnConfig = {
    actions: Math.max(columns.actions, ACTIONS_MIN_WIDTH),
    bed: 0,
    type: 0,
    name: 0,
    access: 0,
    rut: 0,
    age: 0,
    diagnosis: 0,
    specialty: 0,
    status: 0,
    admission: 0,
    dmi: 0,
    scores: 0,
    cqx: 0,
    upc: 0,
  };
  let visibleTotalWidth = projectedColumns.actions;
  for (const { key, minWidth } of headers) {
    const width = Math.max(columns[key], minWidth);
    projectedColumns[key] = width;
    visibleTotalWidth += width;
  }
  return { projectedColumns, visibleColumnCount: 1 + headers.length, visibleTotalWidth };
};
