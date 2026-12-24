export const GLYCEMIA_LOG_TITLE = 'Registro de automonitoreo de glicemia';
export const GLYCEMIA_LOG_DEFAULT_ROWS = 30;
export const GLYCEMIA_LOG_MAX_ROWS = 120;
export const GLYCEMIA_LOG_MAX_COLUMNS = 8;

export const GLYCEMIA_LOG_GOALS = [
  { id: 'hba1c', label: 'Hb glicosilada' },
  { id: 'fasting', label: 'Glicemia de ayuno' },
  { id: 'premeal', label: 'Glicemias precomidas' },
  { id: 'bloodPressure', label: 'Presión arterial' },
  { id: 'note', label: 'Nota' },
] as const;

export interface GlycemiaLogColumn {
  id: string;
  label: string;
}

export interface GlycemiaLogPatientData {
  patientName: string;
  rut: string;
  insulinotherapy: string;
  goals: Record<string, string>;
  readings: Record<number, Record<string, string>>;
  notes: string;
}

export type GlycemiaLogIdentity = Pick<GlycemiaLogPatientData, 'patientName' | 'rut'>;

export interface GlycemiaLog extends GlycemiaLogPatientData {
  columns: GlycemiaLogColumn[];
  rowCount: number;
  showGoals: boolean;
}

export const emptyGlycemiaLogPatient = (): GlycemiaLogPatientData => ({
  patientName: '',
  rut: '',
  insulinotherapy: '',
  goals: {},
  readings: {},
  notes: '',
});

export const emptyGlycemiaLog = (): GlycemiaLog => ({
  ...emptyGlycemiaLogPatient(),
  columns: [
    { id: 'fasting', label: 'Glicemia ayuno' },
    { id: 'lunch', label: 'Antes de almuerzo' },
    { id: 'tea', label: 'Antes de once' },
    { id: 'dinner', label: 'Antes de cena' },
    { id: '2200', label: '22:00' },
  ],
  rowCount: GLYCEMIA_LOG_DEFAULT_ROWS,
  showGoals: false,
});

const NAME_CONNECTORS = new Set(['DE', 'DEL', 'EL', 'LA', 'LAS', 'LOS', 'Y']);

const normalizeName = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();

const tokenizeName = (normalizedName: string): string[] =>
  normalizedName
    .split(/[^A-Z0-9]+/)
    .filter(token => token.length >= 2 && !NAME_CONNECTORS.has(token));

const normalizeRut = (value: string): string => value.replace(/[.\s-]/g, '').toUpperCase();

const hasSameRutBody = (baseRut: string, nextRut: string): boolean =>
  baseRut.length >= 2 && nextRut.length >= 2 && baseRut.slice(0, -1) === nextRut.slice(0, -1);

export const hasGlycemiaLogIdentity = (identity: GlycemiaLogIdentity): boolean =>
  Boolean(identity.patientName.trim() || identity.rut.trim());

export const hasGlycemiaLogClinicalData = (log: GlycemiaLogPatientData): boolean =>
  [log.insulinotherapy, log.notes, ...Object.values(log.goals)].some(value =>
    Boolean(value.trim())
  ) ||
  Object.values(log.readings).some(row => Object.values(row).some(value => Boolean(value.trim())));

export const hasGlycemiaLogPatientData = (log: GlycemiaLogPatientData): boolean =>
  hasGlycemiaLogIdentity(log) || hasGlycemiaLogClinicalData(log);

export const hasGlycemiaLogIdentityConflict = (
  baseline: GlycemiaLogIdentity,
  current: GlycemiaLogIdentity
): boolean => {
  const baseName = normalizeName(baseline.patientName);
  const baseRut = normalizeRut(baseline.rut);
  if (!baseName && !baseRut) return false;

  const nextName = normalizeName(current.patientName);
  const nextRut = normalizeRut(current.rut);

  const nameMatches = !baseName || baseName === nextName;
  const rutMatches = !baseRut || baseRut === nextRut;
  if (nameMatches && rutMatches) return false;

  if (baseRut && baseRut === nextRut && baseName && nextName) {
    const nextTokens = new Set(tokenizeName(nextName));
    if (tokenizeName(baseName).some(token => nextTokens.has(token))) return false;
  }

  if (baseName && baseName === nextName && baseRut && nextRut && hasSameRutBody(baseRut, nextRut)) {
    return false;
  }

  return true;
};
