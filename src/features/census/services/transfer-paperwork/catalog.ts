export interface TransferPaperworkField {
  key: string;
  label: string;
  required?: boolean;
  options?: readonly string[];
  multiline?: boolean;
  maxLength?: number;
  sharedKey?: 'preparedBy';
  configuration?: 'protected' | 'institutional';
}

export interface TransferPaperworkDocument {
  id: string;
  label: string;
  format: 'docx' | 'xlsx';
  version: string;
  fields: readonly TransferPaperworkField[];
}

export interface TransferPaperworkPack {
  id: string;
  label: string;
  documents: readonly TransferPaperworkDocument[];
}

export const transferPaperworkYesNo = ['Sí', 'No'] as const;

export const transferPaperworkSharedFields = [
  { key: 'preparedBy', label: 'Responsable de los formularios', maxLength: 56 },
] as const satisfies readonly TransferPaperworkField[];

export const getTransferPaperworkFieldValue = (
  field: TransferPaperworkField,
  values: Readonly<Record<string, string>>
): string => {
  const value = values[field.key] ?? '';
  return !value.trim() && field.sharedKey ? (values[field.sharedKey] ?? '') : value;
};

export const isTransferPaperworkYesNo = (field: TransferPaperworkField): boolean =>
  field.options?.length === transferPaperworkYesNo.length &&
  field.options[0] === transferPaperworkYesNo[0] &&
  field.options[1] === transferPaperworkYesNo[1];

const personFields: readonly TransferPaperworkField[] = [
  { key: 'patientName', label: 'Nombre del paciente', required: true, maxLength: 100 },
  { key: 'rut', label: 'RUN', maxLength: 20, configuration: 'protected' },
];

const yesNo = (key: string, label: string): TransferPaperworkField => ({
  key,
  label,
  options: transferPaperworkYesNo,
});

const contactFields = (
  key: string,
  label: string,
  configuration?: 'institutional'
): TransferPaperworkField[] => [
  { key: key + 'Name', label: label + ' · Nombre', maxLength: 44 },
  { key: key + 'Phone', label: label + ' · Teléfono', maxLength: 24, configuration },
  { key: key + 'Email', label: label + ' · Correo', maxLength: 70, configuration },
];

const salvador: TransferPaperworkPack = {
  id: 'hospital-salvador',
  label: 'Hospital del Salvador',
  documents: [
    {
      id: 'salvador-iaas',
      label: 'Formulario de traslado IAAS',
      format: 'xlsx',
      version: '1',
      fields: [
        ...personFields,
        {
          key: 'admissionDate',
          label: 'Fecha de ingreso a hospitalización',
          maxLength: 20,
          configuration: 'protected',
        },
        yesNo('iaasBasicBed', 'Estuvo en cama básica'),
        yesNo('iaasIntermediateIcu', 'Estuvo en intermedio o UCI'),
        yesNo('iaasMicrobiology', 'Se realizó estudio microbiológico'),
        {
          key: 'iaasMicrobiologySample1',
          label: 'Muestra 1 · Fecha, tipo y agente identificado',
          maxLength: 75,
        },
        {
          key: 'iaasMicrobiologySample2',
          label: 'Muestra 2 · Fecha, tipo y agente identificado',
          maxLength: 75,
        },
        {
          key: 'iaasMicrobiologySample3',
          label: 'Muestra 3 · Fecha, tipo y agente identificado',
          maxLength: 75,
        },
        yesNo('iaasCarriageStudy', 'Se realizó estudio de portación'),
        yesNo('iaasVre', 'Se identificó enterococo resistente a vancomicina'),
        yesNo('iaasCarbapenemase', 'Se identificaron bacilos productores de carbapenemasas'),
        { key: 'iaasOtherOrganisms', label: 'Otros agentes identificados', maxLength: 65 },
        yesNo('iaasPrecautions', 'Requiere precauciones adicionales a las estándar'),
        yesNo('iaasContactPrecautions', 'Precauciones de contacto'),
        yesNo('iaasAirbornePrecautions', 'Precauciones por vía aérea'),
        yesNo('iaasDropletPrecautions', 'Precauciones por gotitas'),
        yesNo('iaasProtectedEnvironment', 'Requiere ambiente protegido'),
        ...contactFields('iaasUgc', 'UGC', 'institutional'),
        ...contactFields('iaasInfectionControl', 'IAAS', 'institutional'),
        ...contactFields('iaasMicrobiology', 'Microbiología', 'institutional'),
        ...contactFields('iaasTreatingTeam', 'Equipo tratante'),
        {
          key: 'iaasPreparedBy',
          label: 'Nombre de la persona responsable',
          maxLength: 60,
          sharedKey: 'preparedBy',
        },
        { key: 'iaasPreparedDate', label: 'Fecha de emisión del formulario', maxLength: 20 },
      ],
    },
    {
      id: 'salvador-covid',
      label: 'Encuesta de COVID',
      format: 'docx',
      version: '1',
      fields: [
        ...personFields,
        yesNo('covidContact', 'Contacto en las últimas 48 horas según el formulario'),
        yesNo('covidCough', 'Tos'),
        yesNo('covidFever', 'Fiebre'),
        yesNo('covidTasteSmellLoss', 'Ausencia de gusto u olfato'),
        yesNo('covidHeadache', 'Cefalea'),
        {
          key: 'covidPreparedBy',
          label: 'Responsable de la encuesta',
          maxLength: 56,
          sharedKey: 'preparedBy',
        },
        {
          key: 'covidPreparedRole',
          label: 'Cargo de la persona responsable',
          maxLength: 30,
          configuration: 'institutional',
        },
      ],
    },
    {
      id: 'salvador-ambulance',
      label: 'Solicitud de ambulancia',
      format: 'docx',
      version: '1',
      fields: [
        ...personFields,
        {
          key: 'diagnosis',
          label: 'Diagnóstico registrado',
          multiline: true,
          configuration: 'protected',
        },
        {
          key: 'ambulanceDiagnosisSummary',
          label: 'Diagnóstico para la solicitud (si requiere resumir)',
          multiline: true,
          maxLength: 240,
          configuration: 'protected',
        },
        { key: 'ambulancePhysician', label: 'Médico tratante', maxLength: 70 },
        {
          key: 'hospitalOrigin',
          label: 'Hospital solicitante',
          maxLength: 70,
          configuration: 'protected',
        },
        { key: 'ambulanceReceivingService', label: 'Unidad o servicio de destino', maxLength: 70 },
        yesNo('ambulanceLying', 'Viaja acostado'),
        yesNo('ambulanceSeated', 'Viaja sentado'),
        yesNo('ambulanceAccompanied', 'Viaja acompañado'),
        yesNo('ambulanceOxygen', 'Requiere oxígeno'),
        {
          key: 'ambulanceOtherConditions',
          label: 'Otras condiciones del traslado',
          multiline: true,
          maxLength: 180,
        },
        { key: 'ambulanceAirline', label: 'Línea aérea', maxLength: 28 },
        { key: 'ambulanceFlightOrigin', label: 'Origen del vuelo', maxLength: 28 },
        { key: 'ambulanceFlightDestination', label: 'Destino del vuelo', maxLength: 28 },
        { key: 'ambulanceDepartureTime', label: 'Hora de despegue', maxLength: 12 },
        { key: 'ambulanceArrivalTime', label: 'Hora de arribo', maxLength: 12 },
        { key: 'escort', label: 'Acompañante en vuelo', maxLength: 70, configuration: 'protected' },
        { key: 'ambulanceContactPhone', label: 'Celular de contacto', maxLength: 24 },
        { key: 'ambulanceNotes', label: 'Observaciones', multiline: true, maxLength: 240 },
        {
          key: 'ambulancePreparedBy',
          label: 'Responsable de la solicitud',
          maxLength: 60,
          sharedKey: 'preparedBy',
        },
      ],
    },
  ],
};

const salvadorNames = new Set(['hospital salvador', 'hospital del salvador', 'hds']);

export const transferPaperworkPacks: readonly TransferPaperworkPack[] = [salvador];

export const resolveTransferPaperworkPack = (center: string): TransferPaperworkPack | undefined => {
  const normalized = center.normalize('NFC').toLocaleLowerCase('es-CL').trim().replace(/\s+/g, ' ');
  return salvadorNames.has(normalized) ? salvador : undefined;
};
