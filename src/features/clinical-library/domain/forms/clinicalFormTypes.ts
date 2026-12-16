export const CLINICAL_FORM_IDS = [
  'denuncia-accidente-trabajo-diat',
  'solicitud-interconsulta-hhr',
  'solicitud-laboratorio-policlinico',
  'solicitud-imagenologia',
  'encuesta-contraste',
  'consentimiento-informado',
  'solicitud-transfusion-hemocomponentes',
  'notificacion-ira-grave',
  'solicitud-tuberculosis',
  'solicitud-vdrl-mha-tp',
  'solicitud-serologia-hepatitis-chagas',
  'pauta-braden-lpp',
  'planilla-monitorizacion-ventilatoria',
  'informe-traslado-hospital-salvador',
] as const;

export type ClinicalFormId = (typeof CLINICAL_FORM_IDS)[number];
export type ClinicalFormValue = string | boolean | null;
export type ClinicalFormValues = Record<string, ClinicalFormValue>;

export interface ClinicalFormTarget {
  /** Zero based page; rectangle in PDF points, measured from the top left. */
  page: number;
  rect: [number, number, number, number];
  equals?: string | boolean;
  format?:
    | 'date_dmy'
    | 'date_day'
    | 'date_month'
    | 'date_year'
    | 'sex_initial'
    | 'time_12h'
    | 'time_period';
  fontSize?: number;
  align?: 'left' | 'center';
  /** Baseline from the page top and spacing between preprinted writing rules, in PDF points. */
  firstBaseline?: number;
  lineHeight?: number;
}

export interface ClinicalFormField {
  /** Canonical variable ID, or a form-specific ID. One control, several print targets. */
  id: string;
  label: string;
  section: string;
  kind: 'text' | 'date' | 'time' | 'boolean' | 'choice' | 'check';
  multiline?: boolean;
  /** Institutional constants cannot be edited or suppressed by a draft/preference. */
  fixedValue?: string;
  options?: Array<{ value: string; label: string }>;
  targets: ClinicalFormTarget[];
  /** Matrix coordinates for the VMI observation grid. No calculated clinical values. */
  row?: number;
  column?: string;
}

export interface ClinicalFormSignatureArea {
  /** Zero-based page; rectangle in PDF points, measured from the top left. */
  page: number;
  rect: [number, number, number, number];
  /** Optional dedicated rectangle for stamp when placed separately from signature. */
  stampRect?: [number, number, number, number];
}

export interface ClinicalFormDefinition {
  id: ClinicalFormId;
  title: string;
  revision: number;
  catalogVersion: string;
  templateUrl: string;
  sourceUrl: string;
  templateSha256: string;
  sourceSha256: string;
  /** A standalone, manual form without a patient or census context. */
  internalOnly?: boolean;
  /** Whether the editor exposes Word (.docx) export alongside PDF. */
  supportsDocxExport?: boolean;
  /** Measured area for optional physician signature and/or stamp image overlay. */
  signatureArea?: ClinicalFormSignatureArea;
  pages: Array<{ width: number; height: number }>;
  fields: ClinicalFormField[];
}

export interface ClinicalFormProvenance {
  source: 'hhr';
  sourcePath: string;
  recordDate: string;
  sourceLastUpdated: string;
  transformation: string;
}

export interface ClinicalFormPatientOption {
  key: string;
  label: string;
  values: ClinicalFormValues;
  provenance: Record<string, ClinicalFormProvenance>;
  context: {
    recordDate: string;
    bedId: string;
    location: 'bed' | 'clinicalCrib';
    episodeId: string;
    identity: string;
    sourceLastUpdated: string;
    isUpc?: boolean;
  };
}
