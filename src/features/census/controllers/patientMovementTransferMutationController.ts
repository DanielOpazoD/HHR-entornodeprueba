import type { PatientData } from '@/types/domain/patient';

import { TransferData } from '@/types/domain/movements';
import type { TransferCommandPayload } from '@/types/movements';
import type { MovementSource } from '@/features/census/controllers/patientMovementCreationSharedController';
import { ensurePatientClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import { buildMovementRow } from '@/application/census/movementRowBuilder';
import {
  getPreparedPaperworkForHospital,
  preferRecentTransferPaperwork,
} from './preTransferPaperworkController';
import { getTransferCenterLabel } from './censusTransfersTableController';
import { resolveTransferPaperworkPackSummary } from '@/features/census/services/transfer-paperwork/catalogSummary';

export const buildTransferEntries = (
  { patient, bedId, bedDef, stamp, createId, provenance }: MovementSource,
  payload: TransferCommandPayload
): TransferData[] => {
  const {
    evacuationMethod: method,
    evacuationMethodOther: methodOther,
    receivingCenter: center,
    receivingCenterOther: centerOther,
    transferEscort: escort,
  } = payload;
  const crib = patient.clinicalCrib?.patientName ? patient.clinicalCrib : undefined;
  const pack = resolveTransferPaperworkPackSummary(
    getTransferCenterLabel({ receivingCenter: center, receivingCenterOther: centerOther })
  );
  const transferRow = (person: PatientData, isNested: boolean): TransferData => {
    const draft = pack
      ? preferRecentTransferPaperwork(
          getPreparedPaperworkForHospital(person, pack.id),
          isNested ? undefined : payload.paperwork?.[pack.id]
        )
      : undefined;
    return {
      ...buildMovementRow({
        id: createId(),
        patient: person,
        bedId,
        bedDef,
        stamp,
        isNested,
        provenance,
      }),
      evacuationMethod: method,
      ...(methodOther ? { evacuationMethodOther: methodOther } : {}),
      receivingCenter: center,
      receivingCenterOther: centerOther,
      transferEscort: escort,
      ...(pack && draft ? { paperwork: { [pack.id]: draft } } : {}),
    };
  };

  // A manual transfer undoes the mother together with her crib, so her copy keeps it.
  const transfers = [transferRow(ensurePatientClinicalEpisodeId(patient), false)];
  if (crib) transfers.push(transferRow(ensurePatientClinicalEpisodeId(crib), true));

  return transfers;
};
