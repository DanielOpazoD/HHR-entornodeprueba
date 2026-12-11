import type { CMAData } from '@/types/domain/movements';
export interface CensusMovementTableHeader {
  label: string;
  className?: string;
}

export interface CensusMovementSectionModel<TItem> {
  isRenderable: boolean;
  isEmpty: boolean;
  items: TItem[];
}

export const buildCensusMovementTableHeaders = (
  detailLabels: readonly [string, string]
): readonly CensusMovementTableHeader[] => [
  { label: 'Cama', className: 'w-16' },
  { label: 'Paciente', className: 'w-[24%]' },
  { label: 'Diagnóstico' },
  ...detailLabels.map(label => ({ label, className: 'w-[12%]' })),
  { label: 'Fecha', className: 'w-32 text-center' },
  { label: 'Acciones', className: 'w-44 text-right print:hidden' },
];

export const CMA_TABLE_HEADERS: readonly CensusMovementTableHeader[] = [
  { label: 'Cama', className: 'w-16' },
  { label: 'Tipo Intervención', className: 'w-48' },
  { label: 'Paciente', className: 'min-w-48' },
  { label: 'Diagnóstico', className: 'min-w-[180px]' },
  { label: 'Fecha', className: 'w-36 text-center' },
  { label: 'Acciones', className: 'w-32 text-right print:hidden' },
] as const;

export const resolveCmaUndoButtonTitle = (item: Pick<CMAData, 'originalBedId'>): string =>
  item.originalBedId ? 'Deshacer: Restaurar paciente a la cama' : 'Deshacer (sin datos originales)';

export const resolveMovementSectionState = <TItem>(
  items: TItem[] | null | undefined
): CensusMovementSectionModel<TItem> => {
  if (items === null) {
    return {
      isRenderable: false,
      isEmpty: true,
      items: [],
    };
  }

  const safeItems = items || [];

  return {
    isRenderable: true,
    isEmpty: safeItems.length === 0,
    items: safeItems,
  };
};
