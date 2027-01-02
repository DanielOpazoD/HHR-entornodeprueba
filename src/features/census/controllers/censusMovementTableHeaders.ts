import type { CMAData } from '@/types/domain/movements';
import type { CensusMovementActionDescriptor } from '@/features/census/types/censusMovementActionTypes';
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
  { label: 'Cama', className: 'w-20' },
  { label: 'Paciente', className: 'w-[24%]' },
  { label: 'Diagnóstico' },
  ...detailLabels.map(label => ({ label, className: 'w-[12%]' })),
  { label: 'Fecha', className: 'w-32 text-center' },
  { label: 'Acciones', className: 'w-44 text-right print:hidden' },
];

export const CMA_TABLE_HEADERS: readonly CensusMovementTableHeader[] = [
  { label: 'Cama', className: 'w-20' },
  { label: 'Paciente', className: 'w-[24%]' },
  { label: 'Diagnóstico' },
  { label: 'Fecha', className: 'w-32 text-center' },
  { label: 'Acciones', className: 'w-44 text-right print:hidden' },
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

interface MovementRowActionHandlers<TItem extends { id: string }> {
  onUndo: (id: string) => void | Promise<void>;
  onEdit: (item: TItem) => void | Promise<void>;
  onDelete: (id: string) => void | Promise<void>;
}

interface MovementRowActionTitles {
  undo: string;
  edit: string;
  delete: string;
}

const DEFAULT_ACTION_TITLES: MovementRowActionTitles = {
  undo: 'Deshacer (Restaurar a Cama)',
  edit: 'Editar',
  delete: 'Eliminar Registro',
};

export const buildMovementRowActions = <TItem extends { id: string }>(
  item: TItem,
  handlers: MovementRowActionHandlers<TItem>,
  titles: MovementRowActionTitles = DEFAULT_ACTION_TITLES
): [
  CensusMovementActionDescriptor,
  CensusMovementActionDescriptor,
  CensusMovementActionDescriptor,
] => [
  {
    kind: 'undo',
    title: titles.undo,
    onClick: () => {
      void handlers.onUndo(item.id);
    },
  },
  {
    kind: 'edit',
    title: titles.edit,
    onClick: () => {
      void handlers.onEdit(item);
    },
  },
  {
    kind: 'delete',
    title: titles.delete,
    onClick: () => {
      void handlers.onDelete(item.id);
    },
  },
];
