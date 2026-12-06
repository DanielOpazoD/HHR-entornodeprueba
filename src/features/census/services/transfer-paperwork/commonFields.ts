import {
  transferPaperworkYesNo,
  type TransferPaperworkField as Field,
  type TransferPaperworkDocument,
} from './model';

export const text = (
  key: string,
  label: string,
  maxLength = 70,
  extra: Partial<Field> = {}
): Field => ({ key, label, maxLength, ...extra });
export const yesNo = (key: string, label: string, extra: Partial<Field> = {}): Field => ({
  key,
  label,
  options: transferPaperworkYesNo,
  ...extra,
});
export const detail = (key: string, label: string, parent: string, maxLength = 80): Field =>
  text(key, label, maxLength, { showWhen: { key: parent, value: 'Sí' } });
export const protectedText = (key: string, label: string, maxLength = 70): Field =>
  text(key, label, maxLength, { configuration: 'protected' });
export const institutional = (
  key: string,
  label: string,
  suggestedValue?: string,
  maxLength = 70
): Field => text(key, label, maxLength, { configuration: 'institutional', suggestedValue });
export const section = (label: string, fields: readonly Field[]): Field[] =>
  fields.map(field => ({ ...field, section: label }));
export const person = [
  text('patientName', 'Nombre del paciente', 100, { required: true }),
  protectedText('rut', 'RUN', 20),
] as const;
export const identity = [person[0], protectedText('patientDocument', 'RUN o pasaporte', 25)];
export const requestDate = protectedText('requestDate', 'Fecha del formulario (día del Censo)', 20);
export const origin = protectedText('hospitalOrigin', 'Hospital solicitante');
export const receiving = protectedText('receivingCenter', 'Centro de destino', 100);
export const sourceService = institutional('sourceService', 'Servicio de origen', 'Hospitalizados');
export const diagnosis = text('diagnosis', 'Diagnóstico registrado', undefined, {
  multiline: true,
  maxLength: undefined,
  configuration: 'protected',
});
export const responsible = text('preparedBy', 'Responsable de los formularios', 56);
export const contactFields = (prefix: string, label: string, fixed = true): Field[] => [
  text(prefix + 'Name', label + ' · Nombre', 44, {
    configuration: fixed ? 'institutional' : undefined,
  }),
  text(prefix + 'Phone', label + ' · Teléfono', 24, {
    configuration: fixed ? 'institutional' : undefined,
  }),
  text(prefix + 'Email', label + ' · Correo', 70, {
    configuration: fixed ? 'institutional' : undefined,
  }),
];
export const contacts = section('Contactos del centro que deriva', [
  ...contactFields('iaasUgc', 'UGC'),
  ...contactFields('iaasInfectionControl', 'IAAS'),
  ...contactFields('iaasMicrobiology', 'Microbiología'),
  ...contactFields('iaasTreatingTeam', 'Equipo tratante', false),
]);
export const precautions = [
  yesNo('iaasPrecautions', 'Requiere precauciones adicionales'),
  ...['Contact', 'Droplet', 'Airborne'].map((kind, i) =>
    yesNo(
      'iaas' + kind + 'Precautions',
      ['Precauciones de contacto', 'Precauciones por gotitas', 'Precauciones por vía aérea'][i] ??
        kind,
      { showWhen: { key: 'iaasPrecautions', value: 'Sí' } }
    )
  ),
  detail('iaasOtherPrecautions', 'Otras precauciones', 'iaasPrecautions'),
];
export const organisms = [
  ['Samr', 'Staphylococcus aureus MR'],
  ['Vre', 'ERV'],
  ['Cdiff', 'Clostridium difficile'],
  ['Acinetobacter', 'Acinetobacter MR'],
  ['Klebsiella', 'Klebsiella BLEE'],
  ['Enterobacter', 'Enterobacter cloacae'],
  ['Pseudomonas', 'Pseudomonas MR'],
  ['Serratia', 'Serratia marcescens'],
  ['Stenotrophomonas', 'Stenotrophomonas maltophilia'],
  ['Carbapenemase', 'KPC u otra carbapenemasa'],
  ['Other', 'Otro agente'],
] as const;
export const organismFields = (
  items: readonly (readonly [string, string])[] = organisms
): Field[] =>
  items.flatMap(([key, label]) =>
    section('Microorganismos', [
      ...(key === 'Other' ? [text('organismOtherName', 'Nombre del otro agente', 50)] : []),
      text('organism' + key + 'Colonization', 'Colonización · fecha', 32),
      text('organism' + key + 'Infection', 'Infección activa · fecha', 32),
      text('organism' + key + 'Site', 'Localización', 50),
      text('organism' + key + 'Treatment', 'Antibiótico y días', 70),
    ]).map(field => ({ ...field, subsection: label }))
  );

export const bedLetter = (id: string): TransferPaperworkDocument => ({
  id,
  label: 'Solicitud de cama',
  format: 'docx',
  version: '1',
  note: 'Completa el motivo y el responsable de este traslado. La fecha se toma del día del Censo; la firma queda para el profesional.',
  fields: [
    ...section('Identificación', [
      ...identity,
      requestDate,
      protectedText('birthDate', 'Fecha de nacimiento', 20),
      protectedText('age', 'Edad', 30),
      diagnosis,
      text('patientAddress', 'Dirección del paciente', 100),
      protectedText('insurance', 'Previsión', 30),
      text('insuranceDetail', 'Tramo o detalle de previsión', 30),
    ]),
    ...section('Solicitud y contactos', [
      origin,
      ...(id === 'salvador-bed' ? [] : [receiving]),
      sourceService,
      text('bedRequestReason', 'Motivo de la solicitud de cama', 200, { multiline: true }),
      text('bedRequestPriority', 'Prioridad de la solicitud', 20, {
        options: ['Urgente', 'Programada'],
      }),
      text('bedRequestRecipient', 'Responsable receptor (si se conoce)', 70),
      institutional('bedRequestUnit', 'Unidad receptora', 'Gestión de Camas'),
      responsible,
      institutional('formPreparedRole', 'Cargo de quien solicita', undefined, 40),
      institutional('originPhone', 'Teléfono institucional de origen', '328388', 24),
      institutional(
        'originEmail',
        'Correo institucional de origen',
        'hospitalizados@hospitalhangaroa.cl'
      ),
    ]),
  ],
});
