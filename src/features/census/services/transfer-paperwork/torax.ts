import type { TransferPaperworkPack } from './model';
import {
  contactFields,
  detail,
  institutional,
  organismFields,
  origin,
  person,
  precautions,
  protectedText,
  receiving,
  requestDate,
  responsible,
  section,
  sourceService,
  text,
  yesNo,
} from './commonFields';

export const torax: TransferPaperworkPack = {
  id: 'instituto-nacional-torax',
  label: 'Instituto Nacional del Tórax',
  documents: [
    {
      id: 'torax-bed',
      label: 'Solicitud de cama INT',
      format: 'docx',
      version: '1',
      note: 'El formato recibido pide informe médico actualizado (máximo 48 horas), IAAS de INT y exámenes. Los adjuntos se incorporan al envío por separado.',
      fields: [
        ...section('Identificación', [
          ...person,
          requestDate,
          origin,
          protectedText('age', 'Edad', 30),
          sourceService,
          protectedText('admissionDate', 'Fecha de ingreso', 20),
          text('familyPhone', 'Teléfono de familiar responsable', 50),
        ]),
        ...section('Cama solicitada', [
          text('toraxReason', 'Motivo de traslado', 40, {
            options: ['Tratamiento médico', 'Tratamiento quirúrgico', 'Manejo por especialidad'],
          }),
          text('toraxBedType', 'Tipo de cama requerida', 20, {
            options: ['UCI', 'UTI', 'Media', 'Básica'],
          }),
          text('toraxCudyr', 'CUDYR confirmado para la solicitud', 20),
          text('toraxGlasgow', 'Glasgow confirmado para la solicitud', 20),
        ]),
        ...section('Requerimientos actuales', [
          yesNo('iaasPrecautions', 'Requiere precauciones adicionales'),
          detail('toraxPrecautionsType', 'Tipo de precauciones adicionales', 'iaasPrecautions'),
          yesNo('ambulanceOxygen', 'Requiere oxígeno'),
          detail('toraxOxygenType', 'Tipo de apoyo de oxígeno', 'ambulanceOxygen', 40),
          detail('toraxFio2', 'FiO₂', 'ambulanceOxygen', 20),
          yesNo('toraxVasoactive', 'Drogas vasoactivas'),
          detail('toraxVasoactiveDetail', 'Drogas vasoactivas utilizadas', 'toraxVasoactive'),
          yesNo('toraxDialysis', 'Requiere diálisis', {
            help: 'El formato solicita marcadores virales e informe de la última diálisis cuando corresponde.',
          }),
          yesNo('toraxParenteral', 'Nutrición parenteral'),
          detail('toraxParenteralDays', 'Días de nutrición parenteral', 'toraxParenteral', 20),
          yesNo('toraxRestraints', 'Uso de contenciones físicas'),
          detail('toraxRestraintsDetail', 'Contenciones utilizadas', 'toraxRestraints'),
          yesNo('toraxMonitor', 'Requiere monitor'),
        ]),
        ...section(
          'Elementos invasivos',
          [
            'Cvc',
            'Cup',
            'Irrigation',
            'Sny',
            'Sng',
            'Arterial',
            'Reservoir',
            'Vvp',
            'Ostomy',
            'Other',
          ].flatMap((key, i) => [
            yesNo(
              'toraxDevice' + key,
              [
                'CVC',
                'CUP',
                'Irrigación vesical',
                'SNY',
                'SNG',
                'Línea arterial',
                'Catéter con reservorio',
                'VVP',
                'Ostomía',
                'Otros elementos invasivos',
              ][i] ?? key
            ),
            detail('toraxDevice' + key + 'Days', 'Número de días de uso', 'toraxDevice' + key, 16),
          ])
        ),
        ...section(
          'Heridas o úlceras',
          ['Sacral', 'Legs', 'Arms', 'Occipital', 'Other'].flatMap((key, i) => [
            yesNo(
              'toraxWound' + key,
              [
                'Sacra',
                'Extremidades inferiores',
                'Extremidades superiores',
                'Occipital',
                'Otra herida o úlcera',
              ][i] ?? key
            ),
            detail(
              'toraxWound' + key + 'Detail',
              'Descripción, extensión y profundidad',
              'toraxWound' + key,
              70
            ),
          ])
        ),
        ...section('Virosis respiratoria', [
          yesNo('toraxCovidContact', 'Contacto con persona con PCR o antígeno SARS-CoV-2 positivo'),
          yesNo('covidCough', 'Tos'),
          yesNo('toraxDyspnea', 'Disnea'),
          yesNo('covidFever', 'Fiebre'),
          yesNo('toraxAnosmia', 'Anosmia'),
          yesNo('toraxAgeusia', 'Ageusia'),
          yesNo('covidHeadache', 'Cefalea'),
          text('toraxOtherSymptoms', 'Otros síntomas', 80),
        ]),
        ...section('Adjuntos y responsable', [
          text('toraxExams', 'Exámenes adjuntos y fecha de envío', 140),
          responsible,
          institutional('originPhone', 'Teléfono institucional de origen', '328388', 24),
        ]),
      ],
    },
    {
      id: 'torax-iaas',
      label: 'Formulario IAAS INT',
      format: 'pdf',
      version: '1',
      note: 'PDF original de INT. Se completan sus casillas sin modificar el diseño. El documento indica adjuntar cultivos, antibiograma, urocultivo e hisopados para KPC y ERV.',
      fields: [
        ...section('Identificación', [
          ...person,
          requestDate,
          origin,
          sourceService,
          receiving,
          text('hospitalizationDays', 'Días de hospitalización confirmados', 10),
        ]),
        ...section('Contactos del centro que deriva', [
          ...contactFields('iaasInfectionControl', 'IAAS'),
          ...contactFields('iaasMicrobiology', 'Microbiología'),
          ...contactFields('iaasTreatingTeam', 'Médico que deriva', false),
        ]),
        ...section('Estudios y precauciones', [
          yesNo('iaasMicrobiology', 'Se realizó estudio microbiológico'),
          ...precautions,
        ]),
        ...organismFields().map(field =>
          /(?:Colonization|Infection)$/.test(field.key)
            ? {
                ...field,
                // A checkbox is a different answer from the dates requested by Calvo/INCA.
                key: field.key + 'Status',
                options: ['Sí', 'No'],
                label: field.key.endsWith('Colonization') ? 'Colonización' : 'Infección activa',
              }
            : field
        ),
        ...section('Responsable', [
          text('ambulancePhysician', 'Médico jefe responsable del traslado', 70),
        ]),
      ],
    },
    {
      id: 'torax-ambulance',
      label: 'Solicitud de ambulancia INT',
      format: 'docx',
      version: '1',
      note: 'HHR completa la solicitud. La entrega, recepción, chequeo de sujeción y firma se completan por el personal responsable en el traslado.',
      fields: [
        ...section('Identificación', [
          ...person,
          requestDate,
          protectedText('insurance', 'Previsión', 30),
          sourceService,
          institutional('originPhone', 'Teléfono institucional de origen', '328388', 24),
          text('ambulancePhysician', 'Médico tratante', 70),
          responsible,
          protectedText('transferDate', 'Fecha de traslado', 20),
          protectedText('transferTime', 'Hora de traslado', 12),
        ]),
        ...section('Transporte terrestre', [
          text('intAmbulanceType', 'Tipo de ambulancia', 30, {
            options: ['Básica', 'Media', 'Avanzada'],
          }),
          text('intAmbulanceFrom', 'Lugar de retiro', 80),
          receiving,
          text('intAmbulanceCommune', 'Comuna de destino', 50),
          text('intAmbulanceReason', 'Motivo del traslado terrestre', 70, {
            options: ['Exámenes', 'Diálisis', 'Radioterapia', 'Alta', 'Otro'],
          }),
          text('intAmbulanceOtherReason', 'Otro motivo de traslado terrestre', 70, {
            showWhen: { key: 'intAmbulanceReason', value: 'Otro' },
          }),
          yesNo('ambulanceOxygen', 'Requiere oxígeno'),
          detail('intOxygenFlow', 'Flujo de oxígeno (L/min)', 'ambulanceOxygen', 20),
          yesNo('ambulanceLying', 'Viaja en camilla'),
          yesNo('ambulanceSeated', 'Viaja sentado'),
        ]),
        ...section('Autorización médica', [
          text('intAuthorizingPhysician', 'Médico que autoriza el traslado', 70),
          text('intAuthorizingRut', 'RUN del médico que autoriza', 20),
        ]),
      ],
    },
  ],
};
