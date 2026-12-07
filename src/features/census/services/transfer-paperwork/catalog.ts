import { salvador } from './salvador';
import { torax, calvoMackenna, neurocirugia, asistenciaPublica } from './hospitalPacks';
import type { TransferPaperworkPack } from './model';
import { removeAccents } from '../../../../utils/stringUtils';
export * from './model';

export const transferPaperworkPacks: readonly TransferPaperworkPack[] = [
  salvador,
  torax,
  calvoMackenna,
  neurocirugia,
  asistenciaPublica,
];
const aliases: Record<string, TransferPaperworkPack> = {};
const normalize = (value: string) =>
  removeAccents(value).toLocaleLowerCase('es-CL').trim().replace(/\s+/g, ' ');
for (const [pack, names] of [
  [salvador, ['Hospital Salvador', 'Hospital del Salvador', 'HDS']],
  [torax, ['Instituto Nacional del Tórax', 'Instituto del Tórax', 'Hospital del Tórax', 'INT']],
  [
    calvoMackenna,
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
    neurocirugia,
    [
      'Instituto de Neurocirugía',
      'Instituto Neurocirugía',
      'Instituto de Neurocirugía Dr. Alfonso Asenjo',
      'INCA',
    ],
  ],
  [
    asistenciaPublica,
    [
      'Hospital de Urgencia Asistencia Pública',
      'Hospital Urgencia Asistencia Pública',
      'Asistencia Pública',
      'HUAP',
      'Posta Central',
    ],
  ],
] as const)
  for (const name of names) aliases[normalize(name)] = pack;

export const resolveTransferPaperworkPack = (center: string): TransferPaperworkPack | undefined =>
  aliases[normalize(center)];
