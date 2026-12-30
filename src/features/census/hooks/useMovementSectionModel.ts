import type { ControllerConfirmDescriptor } from '@/shared/contracts/controllers/confirmDescriptor';
import type { CensusMovementSectionModel } from '@/features/census/controllers/censusMovementTableHeaders';
import { resolveMovementSectionState } from '@/features/census/controllers/censusMovementTableHeaders';
import { useMovementSectionActions } from './useMovementSectionActions';

interface UseMovementSectionModelParams<TItem> {
  items: TItem[] | null | undefined;
  undoDialog?: ControllerConfirmDescriptor;
  undoErrorTitle: string;
  undoSuccessTitle?: string;
  undoSuccessMessage?: string;
  onUndo: (id: string) => void | boolean | Promise<void | boolean>;
  deleteDialog: ControllerConfirmDescriptor;
  deleteErrorTitle: string;
  onDelete: (id: string) => void | boolean | Promise<void | boolean>;
}

interface UseMovementSectionModelResult<TItem> extends CensusMovementSectionModel<TItem> {
  handleUndo: (id: string) => Promise<void>;
  handleDelete: (id: string) => Promise<void>;
}

export const useMovementSectionModel = <TItem>({
  items,
  undoDialog,
  undoErrorTitle,
  undoSuccessTitle,
  undoSuccessMessage,
  onUndo,
  deleteDialog,
  deleteErrorTitle,
  onDelete,
}: UseMovementSectionModelParams<TItem>): UseMovementSectionModelResult<TItem> => {
  const sectionState = resolveMovementSectionState(items);
  const actions = useMovementSectionActions({
    undoDialog,
    undoErrorTitle,
    undoSuccessTitle,
    undoSuccessMessage,
    onUndo,
    deleteDialog,
    deleteErrorTitle,
    onDelete,
  });

  return { ...sectionState, ...actions };
};
