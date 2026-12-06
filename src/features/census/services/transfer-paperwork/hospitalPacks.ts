import type { TransferPaperworkPack } from './model';
import { torax } from './torax';
import {
  bedLetter,
  contacts,
  diagnosis,
  identity,
  institutional,
  organismFields,
  organisms,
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
  detail,
} from './commonFields';

export { torax };

const calvoOrganisms = [
  ['Acinetobacter', 'Acinetobacter spp'],
  ['Pseudomonas', 'Pseudomonas spp'],
  ['Samr', 'SAMR'],
  ['Vre', 'ERV'],
  ['Cdiff', 'Clostridium difficile'],
  ['Klebsiella', 'K. pneumoniae'],
  ['Enterobacter', 'Enterobacter spp'],
  ['Proteus', 'Proteus spp'],
  ['Ecoli', 'E. coli'],
  ['Serratia', 'Serratia spp'],
  ['Other', 'Otros'],
] as const;

export const calvoMackenna: TransferPaperworkPack = {
  id: 'hospital-calvo-mackenna',
  label: 'Hospital Dr. Luis Calvo Mackenna',
  documents: [
    bedLetter('calvo-bed'),
    {
      id: 'calvo-iaas',
      label: 'Ficha de traslado IAAS',
      format: 'xlsx',
      version: '1',
      note: 'Planilla con membrete de Salvador utilizada en los correos a Calvo Mackenna; se conserva ese formato recibido. Adjunta los cultivos con fecha y antibiograma cuando corresponda.',
      fields: [
        ...section('Identificación', [...person, requestDate]),
        ...section('Antecedentes clínicos', [
          yesNo('iaasMicrobiology', 'Se realizó estudio microbiológico'),
          ...precautions.filter(field => field.key !== 'iaasOtherPrecautions'),
          yesNo('iaasProtectedEnvironment', 'Requiere ambiente protegido'),
          text('iaasAgentSummary', 'Agentes identificados · resumen', 80),
        ]),
        ...organismFields(calvoOrganisms),
        ...contacts,
        ...section('Responsable', [responsible]),
      ],
    },
  ],
};

export const neurocirugia: TransferPaperworkPack = {
  id: 'instituto-neurocirugia',
  label: 'Instituto de Neurocirugía',
  documents: [
    bedLetter('inca-bed'),
    {
      id: 'inca-iaas',
      label: 'Formulario IAAS de Neurocirugía',
      format: 'docx',
      version: '1',
      note: 'Incluye el instructivo del formato recibido. Los cultivos, estudios y dispositivos se confirman para cada paciente.',
      fields: [
        ...section('Identificación', [
          ...identity,
          protectedText('age', 'Edad', 30),
          protectedText('sex', 'Sexo registrado', 20),
          text('patientCommune', 'Comuna de residencia', 70),
          requestDate,
          protectedText('admissionDate', 'Fecha de ingreso', 20),
          origin,
          sourceService,
          receiving,
          diagnosis,
        ]),
        ...section('Estudios y precauciones', [
          yesNo('covidTest', 'Se realizó PCR o antígeno SARS-CoV-2'),
          detail('covidTestDate', 'Fecha del examen COVID', 'covidTest', 20),
          detail('covidTestResult', 'Resultado del examen COVID', 'covidTest', 60),
          ...precautions,
          yesNo('iaasMicrobiology', 'Se realizó estudio microbiológico o de portación'),
          detail(
            'iaasCarbapenemaseSwab',
            'Hisopado de carbapenemasas · fecha',
            'iaasMicrobiology',
            40
          ),
        ]),
        ...organismFields(organisms.filter(([key]) => key !== 'Stenotrophomonas')),
        ...section(
          'Dispositivos invasivos',
          ['Cup', 'Cvc', 'Vmi', 'Tqt', 'Dve', 'Spinal', 'Other1', 'Other2'].flatMap((key, i) => [
            yesNo(
              'device' + key,
              [
                'CUP',
                'CVC',
                'VMI por TET',
                'Traqueostomía',
                'DVE',
                'Catéter espinal',
                'Otro dispositivo 1',
                'Otro dispositivo 2',
              ][i] ?? key
            ),
            detail(
              'device' + key + 'Detail',
              'Tipo, ubicación y fecha de instalación',
              'device' + key,
              90
            ),
          ])
        ),
        ...section('Responsable', [
          text('ambulancePhysician', 'Médico responsable del traslado', 70),
          responsible,
          institutional('originPhone', 'Teléfono institucional de origen', '328388', 24),
        ]),
      ],
    },
  ],
};

export const asistenciaPublica: TransferPaperworkPack = {
  id: 'hospital-asistencia-publica',
  label: 'Hospital de Urgencia Asistencia Pública',
  documents: [
    {
      id: 'huap-iaas',
      label: 'Antecedentes IAAS de la red SSMC',
      format: 'pdf',
      version: '1',
      note: 'PDF original de la red SSMC recibido para HUAP, con sus dos páginas. El directorio es parte del documento recibido y no se usa como configuración automática.',
      fields: [
        ...section('Identificación', [
          ...person,
          requestDate,
          text('formTime', 'Hora de llenado', 12),
          diagnosis,
          text(
            'huapDiagnosisSummary',
            'Diagnóstico para el formulario (si requiere resumir)',
            180,
            { multiline: true, summaryFor: 'diagnosis' }
          ),
          protectedText('admissionDate', 'Fecha de ingreso', 20),
          origin,
          sourceService,
        ]),
        ...section('Antecedentes epidemiológicos', [
          yesNo('iaasCritical30Days', 'Estadía en unidad crítica durante los últimos 30 días'),
          detail('iaasCriticalUnit', 'Unidad crítica', 'iaasCritical30Days'),
          ...precautions.filter(field => field.key !== 'iaasOtherPrecautions'),
          detail(
            'iaasPrecautionsDate',
            'Fecha de indicación de precauciones',
            'iaasPrecautions',
            20
          ),
          yesNo('iaasProtectedEnvironment', 'Requiere ambiente protegido'),
        ]),
        ...section(
          'Agentes identificados',
          [
            'Cdiff',
            'Samr',
            'Vre',
            'Other',
            'Blee',
            'CarbapenemResistant',
            'Carbapenemase',
            'Colistin',
          ].flatMap((key, i) => [
            ...(['Cdiff', 'Samr', 'Vre'].includes(key)
              ? []
              : [
                  text(
                    'ssmc' + key + 'Agent',
                    [
                      'Clostridioides difficile',
                      'SAMR',
                      'ERV',
                      'Otro agente',
                      'Bacilo Gram negativo productor de BLEE',
                      'Bacilo Gram negativo resistente a carbapenémicos',
                      'Enterobacterias productoras de carbapenemasas',
                      'Agente resistente a colistín',
                    ][i] + ' · agente',
                    60
                  ),
                ]),
            text('ssmc' + key + 'Status', 'Infección o colonización', 40),
            text('ssmc' + key + 'Date', 'Fecha de identificación', 20),
          ])
        ),
        ...section('SARS-CoV-2 y síntomas', [
          text('ssmcCovidTest', 'Examen SARS-CoV-2 realizado', 80),
          text('ssmcCovidSymptomsDate', 'Fecha de inicio de síntomas', 20),
          yesNo('ssmcCovidContactWeek', 'Contacto con caso positivo durante la última semana'),
          detail('ssmcCovidContactDate', 'Fecha del contacto', 'ssmcCovidContactWeek', 20),
          text('ssmcSymptoms', 'Sintomatología actual de relevancia epidemiológica', 200, {
            multiline: true,
          }),
        ]),
        ...section('Responsable', [responsible]),
      ],
    },
  ],
};
