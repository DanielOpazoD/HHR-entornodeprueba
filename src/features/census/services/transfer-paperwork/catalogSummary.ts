export interface TransferPaperworkPackSummary {
  id: string;
  label: string;
  documentCount: number;
}

const summaries: readonly [TransferPaperworkPackSummary, readonly string[]][] = [
  [
    { id: 'hospital-salvador', label: 'Hospital del Salvador', documentCount: 4 },
    ['Hospital Salvador', 'Hospital del Salvador', 'HDS'],
  ],
  [
    { id: 'instituto-nacional-torax', label: 'Instituto Nacional del Tórax', documentCount: 3 },
    ['Instituto Nacional del Tórax', 'Instituto del Tórax', 'Hospital del Tórax', 'INT'],
  ],
  [
    {
      id: 'hospital-calvo-mackenna',
      label: 'Hospital Dr. Luis Calvo Mackenna',
      documentCount: 2,
    },
    [
      'Hospital Dr. Luis Calvo Mackenna',
      'Hospital Luis Calvo Mackenna',
      'Hospital Calvo Mackenna',
      'Calvo Mackenna',
      'Calvo Mackena',
      'HLCM',
    ],
  ],
  [
    { id: 'instituto-neurocirugia', label: 'Instituto de Neurocirugía', documentCount: 2 },
    [
      'Instituto de Neurocirugía',
      'Instituto Neurocirugía',
      'Instituto de Neurocirugía Dr. Alfonso Asenjo',
      'INCA',
    ],
  ],
  [
    {
      id: 'hospital-asistencia-publica',
      label: 'Hospital de Urgencia Asistencia Pública',
      documentCount: 1,
    },
    [
      'Hospital de Urgencia Asistencia Pública',
      'Hospital Urgencia Asistencia Pública',
      'Asistencia Pública',
      'HUAP',
      'Posta Central',
    ],
  ],
];

const normalizeCenterName = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('es-CL')
    .trim()
    .replace(/\s+/g, ' ');

const summaryAliases: Record<string, TransferPaperworkPackSummary> = {};
for (const [summary, names] of summaries) {
  for (const name of names) {
    summaryAliases[normalizeCenterName(name)] = summary;
  }
}

export const transferPaperworkPackSummaries: readonly TransferPaperworkPackSummary[] =
  summaries.map(([summary]) => summary);

export const resolveTransferPaperworkPackSummary = (
  center: string
): TransferPaperworkPackSummary | undefined => summaryAliases[normalizeCenterName(center)];
