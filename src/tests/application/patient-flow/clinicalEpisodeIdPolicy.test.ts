import { describe, expect, it, vi } from 'vitest';
import {
  buildDailyRecordClinicalEpisodeIdPatches,
  ensureDailyRecordClinicalEpisodeIds,
  ensurePatientClinicalEpisodeId,
  LEGACY_EPISODE_ID_PREFIX,
  resolveAccreditedClinicalEpisodeId,
  resolveClinicalEpisodeIdForAdmission,
} from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import { DataFactory } from '@/tests/factories/DataFactory';

describe('clinicalEpisodeIdPolicy', () => {
  it('preserves an explicit clinicalEpisodeId when admitting a patient', () => {
    const createId = vi.fn(() => 'generated-id');

    expect(
      resolveClinicalEpisodeIdForAdmission({ clinicalEpisodeId: ' ep-existing ' }, createId)
    ).toBe('ep-existing');
    expect(createId).not.toHaveBeenCalled();
  });

  it('generates a new canonical clinicalEpisodeId for a fresh admission', () => {
    expect(resolveClinicalEpisodeIdForAdmission({}, () => 'admission-123')).toBe(
      'ep_admission-123'
    );
  });

  it('mints accredited ep_ identifiers for occupied patients lacking one and preserves existing ids', () => {
    const minted = ensurePatientClinicalEpisodeId(
      DataFactory.createMockPatient('R1', {
        patientName: 'Paciente Activo',
        rut: '11.111.111-1',
        admissionDate: '2026-05-13',
        clinicalEpisodeId: '',
      }),
      { createId: () => 'minted-1' }
    );
    expect(minted.clinicalEpisodeId).toBe('ep_minted-1');
    expect(resolveAccreditedClinicalEpisodeId(minted)).toBe('ep_minted-1');

    const preservedLegacy = ensurePatientClinicalEpisodeId(
      DataFactory.createMockPatient('R1', {
        patientName: 'Paciente Historico',
        rut: '11.111.111-1',
        admissionDate: '2026-05-13',
        clinicalEpisodeId: `${LEGACY_EPISODE_ID_PREFIX}stored`,
      })
    );
    expect(preservedLegacy.clinicalEpisodeId).toBe('legacy_ep_stored');
    expect(resolveAccreditedClinicalEpisodeId(preservedLegacy)).toBeUndefined();
  });

  it('rejects legacy_ep_ ids on read-side accreditation while accepting canonical ids', () => {
    expect(resolveAccreditedClinicalEpisodeId({ clinicalEpisodeId: 'legacy_ep_abc' })).toBe(
      undefined
    );
    expect(resolveAccreditedClinicalEpisodeId({ clinicalEpisodeId: ' legacy_ep_abc ' })).toBe(
      undefined
    );
    expect(resolveAccreditedClinicalEpisodeId({ clinicalEpisodeId: 'ep_abc' })).toBe('ep_abc');
    expect(resolveAccreditedClinicalEpisodeId({ clinicalEpisodeId: ' 900200 ' })).toBe('900200');
  });

  it('backfills accredited ep_ ids for active beds and clinical cribs without touching empty beds', () => {
    const record = DataFactory.createMockDailyRecord('2026-05-13');
    record.beds.R1 = DataFactory.createMockPatient('R1', {
      patientName: 'Paciente Activo',
      rut: '11.111.111-1',
      admissionDate: '2026-05-13',
      admissionTime: '08:00',
      clinicalEpisodeId: '',
      clinicalCrib: DataFactory.createMockPatient('R1', {
        patientName: 'RN Activo',
        rut: '22.222.222-2',
        admissionDate: '2026-05-13',
        admissionTime: '09:00',
        clinicalEpisodeId: '',
      }),
    });

    const normalized = ensureDailyRecordClinicalEpisodeIds(record);
    const patches = buildDailyRecordClinicalEpisodeIdPatches(record);

    expect(normalized.beds.R1.clinicalEpisodeId).toMatch(/^ep_/);
    expect(normalized.beds.R1.clinicalCrib?.clinicalEpisodeId).toMatch(/^ep_/);
    expect(normalized.beds.R1.clinicalEpisodeId).not.toBe(
      normalized.beds.R1.clinicalCrib?.clinicalEpisodeId
    );
    expect(normalized.beds.R2.clinicalEpisodeId).toBeUndefined();
    expect(patches['beds.R1.clinicalEpisodeId']).toMatch(/^ep_/);
    expect(patches['beds.R1.clinicalCrib.clinicalEpisodeId']).toMatch(/^ep_/);
    expect(patches['beds.R2.clinicalEpisodeId']).toBeUndefined();
  });
});
