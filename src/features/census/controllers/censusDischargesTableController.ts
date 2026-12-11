import type { DischargeData } from '@/types/domain/movements';
import { buildCensusMovementTableHeaders } from './censusMovementTableHeaders';
import type { CensusMovementActionDescriptor } from '@/features/census/types/censusMovementActionTypes';
import { buildMovementRowActions } from '@/features/census/controllers/censusMovementRowActionsController';
import { canReclassifyHomeDischarge } from '@/features/census/controllers/movementTypeConversionPolicy';
import { isClinicalCribDischarge } from '@/domain/movements/movementTombstonePolicy';
import {
  resolveAccreditedClinicalEpisodeId,
  type AccreditedEpisodeId,
} from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';

export const DISCHARGES_TABLE_HEADERS = buildCensusMovementTableHeaders(['Tipo Alta', 'Estado']);

export const getDischargeStatusBadgeClassName = (status: DischargeData['status']): string => {
  return status === 'Fallecido' ? 'bg-slate-900 text-white' : 'bg-emerald-50 text-emerald-700';
};

interface DischargeRowActionHandlers {
  undoDischarge: (id: string) => void;
  viewClinicalDocuments: (discharge: DischargeData) => void;
  editDischarge: (discharge: DischargeData) => void;
  deleteDischarge: (id: string) => void;
  convertDischargeToCma: (id: string) => void;
  convertDischargeToTransfer?: (id: string) => void;
  markDischargeInvalid?: (discharge: DischargeData, clinicalEpisodeId: AccreditedEpisodeId) => void;
}

export const buildDischargeRowActions = (
  discharge: DischargeData,
  handlers: DischargeRowActionHandlers
): CensusMovementActionDescriptor[] => {
  const [undoAction, editAction, deleteAction] = buildMovementRowActions(discharge, {
    onUndo: handlers.undoDischarge,
    onEdit: handlers.editDischarge,
    onDelete: handlers.deleteDischarge,
  });
  const actions: CensusMovementActionDescriptor[] = [
    undoAction,
    {
      kind: 'viewDocuments',
      title: 'Documentos clínicos',
      onClick: () => handlers.viewClinicalDocuments(discharge),
    },
    editAction,
  ];

  if (canReclassifyHomeDischarge(discharge)) {
    if (handlers.convertDischargeToTransfer) {
      actions.push({
        kind: 'convert',
        title: 'Convertir a traslado',
        onClick: () => {
          void handlers.convertDischargeToTransfer?.(discharge.id);
        },
      });
    }
    actions.push({
      kind: 'convert',
      title: 'Convertir a CMA',
      onClick: () => {
        void handlers.convertDischargeToCma(discharge.id);
      },
    });
  }

  // An Eloísa episode created by mistake, never a legacy hash two patients can share (ID-01); a
  // newborn's alta goes with its mother's row (ID-03).
  const invalidEpisodeId = isClinicalCribDischarge(discharge)
    ? undefined
    : resolveAccreditedClinicalEpisodeId(discharge);
  const { markDischargeInvalid } = handlers;
  if (markDischargeInvalid && invalidEpisodeId) {
    actions.push({
      kind: 'invalid',
      title: 'Paciente no válido',
      onClick: () => markDischargeInvalid(discharge, invalidEpisodeId),
    });
  }
  actions.push(deleteAction);
  return actions;
};
