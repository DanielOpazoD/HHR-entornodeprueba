// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import type { ApplyDailyRecordPatch } from '@/application/shared/dailyRecordCoreContracts';
import {
  findPreviousTransferPaperwork,
  getPreparedPaperworkForHospital,
  preferRecentTransferPaperwork,
  savePreTransferPaperwork,
} from '@/features/census/controllers/preTransferPaperworkController';
import { getTransferPaperworkSubject } from '@/features/census/controllers/transferPaperworkController';
import { resolveAddTransferMovement } from '@/features/census/controllers/patientMovementCreationController';
import { preparePatientForCarryover } from '@/services/repositories/dailyRecordClinicalDomainService';
import { TransferDataSchema } from '@/schemas/zod/movements';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { TransferPaperworkDraft } from '@/types/domain/movements';
import type { PatientData } from '@/types/domain/patient';

const hospitalId = 'hospital-salvador';
const recordDate = '2026-12-05';
const patient = DataFactory.createMockPatient('R1', {
  patientName: 'Caso sintético',
  clinicalEpisodeId: 'ep-pilot-01',
});
const draft: TransferPaperworkDraft = {
  version: 1,
  updatedAt: '2026-12-05T15:30:00.000Z',
  templateVersions: { 'salvador-iaas': '1' },
  values: { assessmentNote: 'Observación de una prueba', covidCough: 'No' },
  documents: {
    'salvador-iaas': {
      review: { revision: 'revision-1', reviewedAt: '2026-12-05T15:30:00.000Z' },
      sent: {
        revision: 'revision-1',
        reviewedAt: '2026-12-05T15:30:00.000Z',
        sentAt: '2026-12-05T15:33:00.000Z',
      },
    },
  },
};
const withDraft = (target: PatientData, value: TransferPaperworkDraft): PatientData => ({
  ...target,
  transferPaperwork: {
    [hospitalId]: { subject: getTransferPaperworkSubject(target), draft: value },
  },
});
const recordWith = (target: PatientData) =>
  DataFactory.createMockDailyRecord(recordDate, { beds: { [target.bedId]: target } });

afterEach(() => {
  localStorage.removeItem('hhr_e2e_force_local_only_sync');
  vi.unstubAllEnvs();
});

describe('Preparación previa al traslado en el censo', () => {
  it('waits for the narrow acknowledged CAS and keeps other destinations untouched', async () => {
    const otherHospital = { subject: getTransferPaperworkSubject(patient), draft };
    const currentPatient = { ...patient, transferPaperwork: { otro: otherHospital } };
    const record = recordWith(currentPatient);
    const patchRecord = vi.fn<ApplyDailyRecordPatch>().mockResolvedValue(undefined);

    await expect(
      savePreTransferPaperwork({
        record,
        bedId: patient.bedId,
        subject: getTransferPaperworkSubject(patient),
        hospitalId,
        expectedCurrent: undefined,
        draft,
        patchRecord,
      })
    ).resolves.toBe(true);
    expect(patchRecord).toHaveBeenCalledWith(
      {
        [`beds.${patient.bedId}.transferPaperwork`]: {
          otro: otherHospital,
          [hospitalId]: { subject: getTransferPaperworkSubject(patient), draft },
        },
      },
      { consistency: 'remote_confirmed', requireAtomicCas: true, baseRecord: record }
    );
  });

  it('rejects a stale draft and a replaced bed occupant before any write', async () => {
    const patchRecord = vi.fn<ApplyDailyRecordPatch>().mockResolvedValue(undefined);
    const nextDraft = { ...draft, updatedAt: '2026-12-05T16:30:00.000Z' };
    const update = {
      bedId: patient.bedId,
      subject: getTransferPaperworkSubject(patient),
      hospitalId,
      expectedCurrent: draft,
      draft: nextDraft,
      patchRecord,
    };

    await expect(
      savePreTransferPaperwork({ ...update, record: recordWith(withDraft(patient, nextDraft)) })
    ).resolves.toBe(false);
    await expect(
      savePreTransferPaperwork({
        ...update,
        record: recordWith({ ...patient, clinicalEpisodeId: 'ep-pilot-02' }),
      })
    ).resolves.toBe(false);
    expect(patchRecord).not.toHaveBeenCalled();
  });

  it('uses the normal local patch only when the synthetic harness explicitly disables remote sync', async () => {
    vi.stubEnv('VITE_E2E_MODE', 'true');
    localStorage.setItem('hhr_e2e_force_local_only_sync', 'true');
    const patchRecord = vi.fn<ApplyDailyRecordPatch>().mockResolvedValue(undefined);

    await savePreTransferPaperwork({
      record: recordWith(patient),
      bedId: patient.bedId,
      subject: getTransferPaperworkSubject(patient),
      hospitalId,
      expectedCurrent: undefined,
      draft,
      patchRecord,
    });

    expect(patchRecord.mock.calls).toHaveLength(1);
    expect(patchRecord.mock.calls[0]).toHaveLength(1);
  });

  it('retains review and sending evidence across a normal carryover, even after a name correction', () => {
    const prior = withDraft(patient, draft);
    const corrected = {
      ...preparePatientForCarryover(prior, 'R2'),
      patientName: 'Caso de prueba corregido',
      rut: '11.111.111-1',
    };
    const earlierDay = recordWith(prior);

    expect(getPreparedPaperworkForHospital(corrected, hospitalId)).toEqual(draft);
    expect(findPreviousTransferPaperwork(earlierDay, corrected, hospitalId)).toEqual(draft);
    expect(
      findPreviousTransferPaperwork(
        earlierDay,
        { ...corrected, clinicalEpisodeId: 'ep-new-admission' },
        hospitalId
      )
    ).toBeUndefined();
    expect(
      findPreviousTransferPaperwork(
        earlierDay,
        { ...corrected, clinicalEpisodeId: 'legacy_ep_not-accredited' },
        hospitalId
      )
    ).toBeUndefined();
    expect(preferRecentTransferPaperwork(draft, { ...draft, updatedAt: '2026-12-04' })).toEqual(
      draft
    );
  });

  it('attaches the draft for the actual destination without carrying the parent form to the newborn', () => {
    const crib = DataFactory.createMockPatient('R1', {
      patientName: 'Cuna de prueba',
      clinicalEpisodeId: 'ep-pilot-rn',
    });
    const transfer = (receivingCenter: string) => {
      const record = DataFactory.createMockDailyRecord(recordDate);
      record.beds[patient.bedId] = { ...withDraft(patient, draft), clinicalCrib: crib };
      const result = resolveAddTransferMovement({
        record,
        bedId: patient.bedId,
        bedsCatalog: [],
        createEmptyPatient,
        payload: {
          evacuationMethod: 'Avión comercial',
          receivingCenter,
          receivingCenterOther: '',
          transferEscort: '',
          time: '12:30',
        },
      });
      if (!result.ok) throw new Error(result.error.code);
      return result.value.updatedRecord.transfers;
    };
    const [parent, newborn] = transfer('Hospital Salvador');

    expect(TransferDataSchema.parse(parent).paperwork?.[hospitalId]).toEqual(draft);
    expect(newborn.paperwork).toBeUndefined();
    expect(transfer('Otro destino')[0].paperwork).toBeUndefined();
  });
});
