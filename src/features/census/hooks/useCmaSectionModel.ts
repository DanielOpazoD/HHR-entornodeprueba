import type { PatientData } from '@/types/domain/patient';

import type { CMAData } from '@/types/domain/movements';

import { resolveMovementSectionState } from '@/features/census/controllers/censusMovementSectionController';
import type { ControllerConfirmDescriptor } from '@/shared/contracts/controllers/confirmDescriptor';
import { useCmaSectionActions } from '@/features/census/hooks/useCmaSectionActions';
import type { CensusMovementSectionModel } from '@/features/census/controllers/censusMovementTableHeaders';

interface UseCmaSectionModelParams {
  cma: CMAData[] | null | undefined;
  confirm: (options: ControllerConfirmDescriptor) => Promise<boolean>;
  notifyError: (title: string, message: string) => void;
  updateCMA: (id: string, fields: Partial<CMAData>) => void;
  updatePatientMultiple: (bedId: string, fields: Partial<PatientData>) => void;
  deleteCMA: (id: string) => void;
  undoCMA?: (item: CMAData) => void;
  convertCmaToHomeDischarge: (id: string) => void;
  convertCmaToTransfer?: (id: string) => void;
}

interface UseCmaSectionModelResult extends CensusMovementSectionModel<CMAData> {
  handleUpdate: (id: string, updates: Partial<CMAData>) => void;
  handleUndo: (item: CMAData) => Promise<void>;
  handleDelete: (item: CMAData) => Promise<void>;
  handleConvertToDischarge: (item: CMAData) => Promise<void>;
  handleConvertToTransfer: (item: CMAData) => Promise<void>;
}

export const useCmaSectionModel = ({
  cma,
  confirm,
  notifyError,
  updateCMA,
  updatePatientMultiple,
  deleteCMA,
  undoCMA,
  convertCmaToHomeDischarge,
  convertCmaToTransfer,
}: UseCmaSectionModelParams): UseCmaSectionModelResult => {
  const sectionState = resolveMovementSectionState(cma);
  const {
    handleUpdate,
    handleUndo,
    handleDelete,
    handleConvertToDischarge,
    handleConvertToTransfer,
  } = useCmaSectionActions({
    confirm,
    notifyError,
    updateCMA,
    updatePatientMultiple,
    deleteCMA,
    undoCMA,
    convertCmaToHomeDischarge,
    convertCmaToTransfer,
  });

  return {
    isRenderable: sectionState.isRenderable,
    isEmpty: sectionState.isEmpty,
    items: sectionState.items,
    handleUpdate,
    handleUndo,
    handleDelete,
    handleConvertToDischarge,
    handleConvertToTransfer,
  };
};
