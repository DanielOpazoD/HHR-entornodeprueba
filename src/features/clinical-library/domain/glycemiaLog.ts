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

export const hasGlycemiaLogPatientData = (log: GlycemiaLogPatientData): boolean =>
  [log.patientName, log.rut, log.insulinotherapy, log.notes, ...Object.values(log.goals)].some(
    value => Boolean(value.trim())
  ) ||
  Object.values(log.readings).some(row => Object.values(row).some(value => Boolean(value.trim())));
