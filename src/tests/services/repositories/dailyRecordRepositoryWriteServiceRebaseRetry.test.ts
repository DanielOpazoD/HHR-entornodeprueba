import { beforeEach, describe, expect, it, vi } from 'vitest';
import './dailyRecordWriteServiceTestSupport';
import { captureAuthoringSession } from '@/services/session/authoringSession';
import { updatePartial } from '@/services/repositories/dailyRecordRepositoryWriteService';
import { getRecordFromFirestore } from '@/services/storage/firestore/firestoreRecordQueries';
import { updateRecordPartial as updateRecordPartialToFirestore } from '@/services/storage/firestore/firestoreRecordWrites';
import { getRecordForDateStrict as getRecordFromIndexedDB } from '@/services/storage/indexeddb/indexedDbRecordService';
import {
  buildPatient,
  buildRecord,
} from '@/tests/services/repositories/dailyRecordRepositoryWriteServiceFixtures';
import type { PatientData } from '@/types/domain/patient';
import { PatientStatus } from '@/types/domain/patientClassification';

const buildConcurrencyError = (): Error => {
  const error = new Error('Concurrency conflict');
  error.name = 'ConcurrencyError';
  return error;
};

describe('dailyRecordRepositoryWriteService · retry re-basado por versión vieja', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reintenta una vez con la versión fresca cuando el remoto no tocó los campos del patch', async () => {
    const current = buildRecord('2026-02-15');
    current.beds = { R1: buildPatient('R1', 'Paciente uno') };

    const remote = buildRecord('2026-02-15');
    remote.beds = { R1: buildPatient('R1', 'Paciente uno') };
    remote.lastUpdated = '2026-02-15T12:34:56.000Z';

    vi.mocked(getRecordFromIndexedDB).mockResolvedValueOnce(current);
    vi.mocked(updateRecordPartialToFirestore).mockRejectedValueOnce(buildConcurrencyError());
    vi.mocked(getRecordFromFirestore).mockResolvedValue(remote);

    await expect(
      updatePartial(
        '2026-02-15',
        { 'beds.R1.status': 'Grave' },
        { authoringSession: captureAuthoringSession() }
      )
    ).resolves.toBeUndefined();

    expect(updateRecordPartialToFirestore).toHaveBeenCalledTimes(2);
    const retryCall = vi.mocked(updateRecordPartialToFirestore).mock.calls[1];
    expect(retryCall[0]).toBe('2026-02-15');
    expect(retryCall[2]).toBe(remote.lastUpdated);
  });

  it('no reintenta cuando el remoto sí cambió el campo del patch (conflicto real)', async () => {
    const current = buildRecord('2026-02-15');
    current.beds = { R1: buildPatient('R1', 'Paciente uno') };

    const remote = buildRecord('2026-02-15');
    remote.beds = {
      R1: { ...buildPatient('R1', 'Paciente uno'), status: PatientStatus.DE_CUIDADO },
    };
    remote.lastUpdated = '2026-02-15T12:34:56.000Z';

    vi.mocked(getRecordFromIndexedDB).mockResolvedValueOnce(current);
    vi.mocked(updateRecordPartialToFirestore).mockRejectedValueOnce(buildConcurrencyError());
    vi.mocked(getRecordFromFirestore).mockResolvedValue(remote);

    await expect(
      updatePartial(
        '2026-02-15',
        { 'beds.R1.status': 'Grave' },
        { authoringSession: captureAuthoringSession() }
      )
    ).rejects.toThrow('Concurrency conflict');

    expect(updateRecordPartialToFirestore).toHaveBeenCalledTimes(1);
  });

  it('rebasa una edición demográfica disjunta y recompone el nombre completo', async () => {
    const current = buildRecord('2026-02-15');
    current.beds = {
      R1: {
        ...buildPatient('R1', 'Paciente Prueba Segunda'),
        clinicalEpisodeId: 'ep_same_patient',
        firstName: 'Paciente',
        lastName: 'Prueba',
        secondLastName: 'Segunda',
        admissionTime: '08:30',
        birthDate: '1990-01-01',
      },
    };

    const remote = buildRecord('2026-02-15');
    remote.beds = {
      R1: {
        ...buildPatient('R1', 'Concurrente Prueba Segunda'),
        clinicalEpisodeId: 'ep_same_patient',
        firstName: 'Concurrente',
        lastName: 'Prueba',
        secondLastName: 'Segunda',
        admissionTime: '08:30',
        birthDate: '1990-01-01',
      },
    };
    remote.lastUpdated = '2026-02-15T12:34:56.000Z';

    vi.mocked(getRecordFromIndexedDB).mockResolvedValueOnce(current);
    vi.mocked(updateRecordPartialToFirestore).mockRejectedValueOnce(buildConcurrencyError());
    vi.mocked(getRecordFromFirestore).mockResolvedValue(remote);

    await expect(
      updatePartial(
        '2026-02-15',
        {
          'beds.R1.lastName': 'Paralelo',
          'beds.R1.patientName': 'Paciente Paralelo Segunda',
          'beds.R1.birthDate': '1991-02-02',
        },
        { authoringSession: captureAuthoringSession() }
      )
    ).resolves.toBeUndefined();

    expect(updateRecordPartialToFirestore).toHaveBeenCalledTimes(2);
    expect(updateRecordPartialToFirestore).toHaveBeenLastCalledWith(
      '2026-02-15',
      expect.objectContaining({
        'beds.R1.lastName': 'Paralelo',
        'beds.R1.patientName': 'Concurrente Paralelo Segunda',
        'beds.R1.birthDate': '1991-02-02',
      }),
      remote.lastUpdated,
      expect.anything()
    );
  });

  it('no rebasa nombres demográficos entre episodios distintos', async () => {
    const current = buildRecord('2026-02-15');
    current.beds = {
      R1: {
        ...buildPatient('R1', 'Paciente Prueba Segunda'),
        clinicalEpisodeId: 'ep_original',
        firstName: 'Paciente',
        lastName: 'Prueba',
        secondLastName: 'Segunda',
      },
    };

    const remote = buildRecord('2026-02-15');
    remote.beds = {
      R1: {
        ...buildPatient('R1', 'Otra Persona Remota'),
        clinicalEpisodeId: 'ep_replacement',
        firstName: 'Otra',
        lastName: 'Persona',
        secondLastName: 'Remota',
      },
    };
    remote.lastUpdated = '2026-02-15T12:34:56.000Z';

    vi.mocked(getRecordFromIndexedDB).mockResolvedValueOnce(current);
    vi.mocked(updateRecordPartialToFirestore).mockRejectedValueOnce(buildConcurrencyError());
    vi.mocked(getRecordFromFirestore).mockResolvedValue(remote);

    await expect(
      updatePartial(
        '2026-02-15',
        {
          'beds.R1.lastName': 'Paralelo',
          'beds.R1.patientName': 'Paciente Paralelo Segunda',
        },
        { authoringSession: captureAuthoringSession() }
      )
    ).rejects.toThrow('Concurrency conflict');

    expect(updateRecordPartialToFirestore).toHaveBeenCalledTimes(1);
  });

  it('no rebasa un patientName remoto independiente de sus componentes', async () => {
    const current = buildRecord('2026-02-15');
    current.beds = {
      R1: {
        ...buildPatient('R1', 'Paciente Prueba Segunda'),
        clinicalEpisodeId: 'ep_same_patient',
        firstName: 'Paciente',
        lastName: 'Prueba',
        secondLastName: 'Segunda',
      },
    };

    const remote = buildRecord('2026-02-15');
    remote.beds = {
      R1: {
        ...buildPatient('R1', 'Alias remoto'),
        clinicalEpisodeId: 'ep_same_patient',
        firstName: 'Paciente',
        lastName: 'Prueba',
        secondLastName: 'Segunda',
      },
    };
    remote.lastUpdated = '2026-02-15T12:34:56.000Z';

    vi.mocked(getRecordFromIndexedDB).mockResolvedValueOnce(current);
    vi.mocked(updateRecordPartialToFirestore).mockRejectedValueOnce(buildConcurrencyError());
    vi.mocked(getRecordFromFirestore).mockResolvedValue(remote);

    await expect(
      updatePartial(
        '2026-02-15',
        {
          'beds.R1.lastName': 'Paralelo',
          'beds.R1.patientName': 'Paciente Paralelo Segunda',
        },
        { authoringSession: captureAuthoringSession() }
      )
    ).rejects.toThrow('Concurrency conflict');

    expect(updateRecordPartialToFirestore).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      slot: 'la cama',
      patch: { 'beds.R1.pathology': 'Diagnostico para el ocupante anterior' },
      replace: (bed: PatientData): PatientData => ({
        ...bed,
        patientName: 'Paciente nuevo',
        rut: '10.000.013-K',
        clinicalEpisodeId: 'ep_replacement',
      }),
    },
    {
      slot: 'la cuna',
      patch: { 'beds.R1.clinicalCrib.pathology': 'Diagnostico para el ocupante anterior' },
      replace: (bed: PatientData): PatientData => ({
        ...bed,
        clinicalCrib: {
          ...(bed.clinicalCrib as PatientData),
          patientName: 'RN nuevo',
          clinicalEpisodeId: 'ep_crib_replacement',
        },
      }),
    },
  ])('no rebasa una edición de $slot si cambió su ocupante', async ({ patch, replace }) => {
    const bed: PatientData = {
      ...buildPatient('R1', 'Paciente uno'),
      clinicalEpisodeId: 'ep_original',
      pathology: '',
      clinicalCrib: {
        ...buildPatient('R1', 'RN uno'),
        rut: '',
        clinicalEpisodeId: 'ep_crib_original',
        pathology: '',
      },
    };
    const current = buildRecord('2026-02-15');
    current.beds = { R1: bed };
    const remote = buildRecord('2026-02-15');
    remote.beds = { R1: replace(bed) };
    remote.lastUpdated = '2026-02-15T12:34:56.000Z';

    vi.mocked(getRecordFromIndexedDB).mockResolvedValueOnce(current);
    vi.mocked(updateRecordPartialToFirestore).mockRejectedValueOnce(buildConcurrencyError());
    vi.mocked(getRecordFromFirestore).mockResolvedValue(remote);

    await expect(
      updatePartial('2026-02-15', patch, { authoringSession: captureAuthoringSession() })
    ).rejects.toThrow('Concurrency conflict');

    expect(updateRecordPartialToFirestore).toHaveBeenCalledTimes(1);
  });

  it('omite el clinicalEpisodeId auto-generado al reintentar si otra pestaña ya asignó uno al mismo paciente', async () => {
    const legacyPatient: PatientData = {
      ...buildPatient('R1', 'Paciente sin episodio'),
      clinicalEpisodeId: undefined,
      firstSeenDate: '2026-02-10',
      admissionDate: '2026-02-10',
      admissionTime: '08:00',
      status: PatientStatus.ESTABLE,
    };
    const current = buildRecord('2026-02-15');
    current.beds = { R1: legacyPatient };

    const remote = buildRecord('2026-02-15');
    remote.beds = {
      R1: {
        ...legacyPatient,
        clinicalEpisodeId: 'ep_winner_from_tab_1',
        pathology: 'Diagnóstico guardado por pestaña 1',
      },
    };
    remote.lastUpdated = '2026-02-15T12:34:56.000Z';

    vi.mocked(getRecordFromIndexedDB).mockResolvedValueOnce(current);
    vi.mocked(updateRecordPartialToFirestore).mockRejectedValueOnce(buildConcurrencyError());
    vi.mocked(getRecordFromFirestore).mockResolvedValue(remote);

    await expect(
      updatePartial(
        '2026-02-15',
        { 'beds.R1.status': 'Grave' },
        { authoringSession: captureAuthoringSession() }
      )
    ).resolves.toBeUndefined();

    expect(updateRecordPartialToFirestore).toHaveBeenCalledTimes(2);
    const firstPatch = vi.mocked(updateRecordPartialToFirestore).mock.calls[0][1] as Record<
      string,
      unknown
    >;
    const retryPatch = vi.mocked(updateRecordPartialToFirestore).mock.calls[1][1] as Record<
      string,
      unknown
    >;
    expect(String(firstPatch['beds.R1.clinicalEpisodeId'])).toMatch(/^ep_/);
    expect(retryPatch).not.toHaveProperty('beds.R1.clinicalEpisodeId');
    expect(retryPatch['beds.R1.status']).toBe('Grave');
  });
});
