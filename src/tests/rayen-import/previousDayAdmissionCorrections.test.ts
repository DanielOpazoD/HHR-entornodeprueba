import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import { captureAuthoringSession } from '@/services/session/authoringSession';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_PATIENT } from '@/constants/patient';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import {
  computePreviousDayEdits,
  fileCrossDayCorrections,
} from '@/features/rayen-import/workflow/previousDayCorrections';
import {
  historicalRecord,
  motherAndNewbornDiff,
  repository,
  resetPreviousDayAdmissionFixtures,
} from './previousDayAdmissionCorrections.fixtures';

describe('previous clinical-day admission corrections', () => {
  beforeEach(() => {
    resetPreviousDayAdmissionFixtures();
    vi.mocked(repository.updatePartial).mockImplementation(async date => ({
      date,
      savedHere: true,
      state: 'local',
      cause: 'stored',
    }));
  });

  afterEach(() => vi.useRealTimers());

  it('keeps a blocked historical bed unavailable to both mother and newborn', async () => {
    const blocked = { ...EMPTY_PATIENT, bedId: 'H4C1', isBlocked: true };
    vi.mocked(repository.getForDate).mockResolvedValueOnce({
      ...historicalRecord,
      beds: { H4C1: blocked },
    });
    const plan = await computePreviousDayEdits(
      repository,
      motherAndNewbornDiff,
      '2026-07-26',
      false
    );
    expect(plan.edits).toEqual([]);
  });

  it('does not plan a duplicate discharge already durable in the active outbox', async () => {
    vi.mocked(repository.getLocalForDateWithMeta).mockResolvedValue({
      record: {
        ...historicalRecord,
        discharges: [
          {
            id: 'pending-discharge',
            bedName: 'R1',
            bedId: 'R1',
            bedType: 'Básica',
            patientName: 'Paciente pendiente',
            rut: '10.000.120-9',
            diagnosis: '',
            time: '20:54',
            status: 'Vivo',
          },
        ],
        lastUpdated: 'pending-version',
      },
      hasPendingWrites: true,
      hasPendingWritesForDate: true,
      writeState: 'active',
    });
    const diff: CensusImportDiff = {
      ...motherAndNewbornDiff,
      admissions: [],
      discharges: [
        {
          bedId: 'R1',
          rut: '10.000.120-9',
          patientName: 'Paciente pendiente',
          kind: 'alta',
          status: 'Vivo',
          reason: 'administrative-discharge',
          correctedDay: '2026-07-25',
          correctedTime: '20:54',
        },
      ],
      summary: { ...motherAndNewbornDiff.summary, admissions: 0, discharges: 1 },
    };

    const plan = await computePreviousDayEdits(repository, diff, '2026-07-26', false);

    expect(plan.edits).toEqual([]);
  });

  it.each(['failed', 'conflict'] as const)(
    'blocks previous-day planning when the exact local version is %s',
    async writeState => {
      vi.mocked(repository.getLocalForDateWithMeta).mockResolvedValue({
        record: {
          ...historicalRecord,
          discharges: [
            {
              id: 'unresolved-discharge',
              bedName: 'R1',
              bedId: 'R1',
              bedType: 'Básica',
              patientName: 'Paciente pendiente',
              rut: '10.000.120-9',
              diagnosis: '',
              time: '20:54',
              status: 'Vivo',
            },
          ],
          lastUpdated: 'unresolved-version',
        },
        hasPendingWrites: false,
        hasPendingWritesForDate: false,
        writeState,
      });
      const diff: CensusImportDiff = {
        ...motherAndNewbornDiff,
        admissions: [],
        discharges: [
          {
            bedId: 'R1',
            rut: '10.000.120-9',
            patientName: 'Paciente pendiente',
            kind: 'alta',
            status: 'Vivo',
            reason: 'administrative-discharge',
            correctedDay: '2026-07-25',
            correctedTime: '20:54',
          },
        ],
        summary: { ...motherAndNewbornDiff.summary, admissions: 0, discharges: 1 },
      };

      await expect(computePreviousDayEdits(repository, diff, '2026-07-26', false)).rejects.toThrow(
        'El censo del 2026-07-25 tiene cambios locales que no pudieron guardarse'
      );
    }
  );

  it('offers one confirmed correction containing both mother and clinical crib', async () => {
    const plan = await computePreviousDayEdits(
      repository,
      motherAndNewbornDiff,
      '2026-07-26',
      false
    );

    expect(plan.edits).toEqual([
      expect.objectContaining({
        day: '2026-07-25',
        reason: 'admission-night-shift-correction',
        patientNames: ['Miduc Enudovur Mopef Tinu Genavi', 'RN de Miduc Tinu Genavi'],
        recordExists: true,
        withinEditingWindow: true,
      }),
    ]);
  });

  it('rejects a different census date before proposing historical admissions', async () => {
    vi.mocked(repository.getAuthoritativeForDate).mockResolvedValueOnce({
      ...historicalRecord,
      date: '2026-07-24',
    });
    await expect(
      computePreviousDayEdits(repository, motherAndNewbornDiff, '2026-07-26', false)
    ).rejects.toThrow('fecha recibida');
  });

  it.each(['sesión', 'fecha recibida'])(
    'detiene el ingreso histórico si cambia la %s durante la lectura',
    async reason => {
      const plan = await computePreviousDayEdits(
        repository,
        motherAndNewbornDiff,
        '2026-07-26',
        false
      );
      vi.mocked(repository.getAuthoritativeForDate).mockImplementationOnce(async () => {
        if (reason === 'fecha recibida') return { ...historicalRecord, date: '2026-07-24' };
        setSessionGeneration('another-session');
        setSessionGeneration(null);
        return historicalRecord;
      });

      await expect(
        fileCrossDayCorrections(
          repository,
          { ...historicalRecord, date: '2026-07-26' },
          { ...motherAndNewbornDiff, previousDayEdits: plan.edits },
          '2026-07-26',
          false,
          () => 'movement-id',
          { syncRunId: 'test' }
        )
      ).rejects.toThrow(reason);
      expect(repository.updatePartial).not.toHaveBeenCalled();
    }
  );

  it('writes mother and clinical crib atomically into the preceding night census', async () => {
    const plan = await computePreviousDayEdits(
      repository,
      motherAndNewbornDiff,
      '2026-07-26',
      false
    );
    const result = await fileCrossDayCorrections(
      repository,
      {
        ...historicalRecord,
        date: '2026-07-26',
      },
      { ...motherAndNewbornDiff, previousDayEdits: plan.edits },
      '2026-07-26',
      false,
      () => 'movement-id',
      { actor: 'Enfermera prueba', syncRunId: 'sync-run' }
    );

    expect(repository.updatePartial).toHaveBeenCalledWith(
      '2026-07-25',
      expect.objectContaining({
        'beds.H4C1.clinicalEpisodeId': '143100',
        'beds.H4C1.clinicalCrib.clinicalEpisodeId': '143101',
      }),
      { authoringSession: captureAuthoringSession(), baseRecord: historicalRecord }
    );
    expect(result).toEqual({ confirmed: 1, durablyQueued: 0, omitted: [] });
  });

  it('does not backdate a newborn admitted after the clinical-day handoff', async () => {
    const lateNewbornDiff: CensusImportDiff = {
      ...motherAndNewbornDiff,
      admissions: motherAndNewbornDiff.admissions.map(admission => ({
        ...admission,
        patient: {
          ...admission.patient,
          clinicalCrib: admission.patient.clinicalCrib
            ? { ...admission.patient.clinicalCrib, admissionTime: '10:10' }
            : undefined,
        },
      })),
    };
    const plan = await computePreviousDayEdits(repository, lateNewbornDiff, '2026-07-26', false);

    expect(plan.edits).toEqual([
      expect.objectContaining({
        day: '2026-07-25',
        patientNames: ['Miduc Enudovur Mopef Tinu Genavi'],
        admissionSubjects: [expect.objectContaining({ kind: 'principal' })],
      }),
    ]);

    await fileCrossDayCorrections(
      repository,
      { ...historicalRecord, date: '2026-07-26' },
      { ...lateNewbornDiff, previousDayEdits: plan.edits },
      '2026-07-26',
      false,
      () => 'movement-id',
      { actor: 'Enfermera prueba', syncRunId: 'sync-run' }
    );

    expect(repository.updatePartial).toHaveBeenCalledWith(
      '2026-07-25',
      expect.objectContaining({
        'beds.H4C1.clinicalEpisodeId': '143100',
        'beds.H4C1.clinicalCrib': undefined,
      }),
      { authoringSession: captureAuthoringSession(), baseRecord: historicalRecord }
    );
  });

  it('offers and applies a crib-only correction when the mother already exists', async () => {
    const recordWithMother: DailyRecord = {
      ...historicalRecord,
      beds: {
        H4C1: {
          ...motherAndNewbornDiff.admissions[0].patient,
          clinicalCrib: undefined,
        },
      },
    };
    vi.mocked(repository.getForDate).mockImplementation(async day =>
      day === '2026-07-25' ? recordWithMother : null
    );

    const plan = await computePreviousDayEdits(
      repository,
      motherAndNewbornDiff,
      '2026-07-26',
      false
    );

    expect(plan.edits).toEqual([
      expect.objectContaining({
        patientNames: ['RN de Miduc Tinu Genavi'],
        admissionSubjects: [expect.objectContaining({ kind: 'clinical-crib' })],
      }),
    ]);

    await fileCrossDayCorrections(
      repository,
      { ...historicalRecord, date: '2026-07-26' },
      { ...motherAndNewbornDiff, previousDayEdits: plan.edits },
      '2026-07-26',
      false,
      () => 'movement-id',
      { actor: 'Enfermera prueba', syncRunId: 'sync-run' }
    );

    expect(repository.updatePartial).toHaveBeenCalledWith(
      '2026-07-25',
      expect.objectContaining({
        'beds.H4C1.clinicalEpisodeId': '143100',
        'beds.H4C1.clinicalCrib.clinicalEpisodeId': '143101',
      }),
      { authoringSession: captureAuthoringSession(), baseRecord: recordWithMother }
    );
  });

  it('never writes a raw admission that was not included in the confirmed preview edits', async () => {
    await fileCrossDayCorrections(
      repository,
      { ...historicalRecord, date: '2026-07-26' },
      {
        ...motherAndNewbornDiff,
        previousDayEdits: [
          {
            day: '2026-07-25',
            reason: 'discharge-day-correction',
            patientNames: ['Otro paciente'],
            recordExists: true,
            withinEditingWindow: true,
            isSigned: false,
          },
        ],
      },
      '2026-07-26',
      false,
      () => 'movement-id',
      { actor: 'Enfermera prueba', syncRunId: 'sync-run' }
    );

    expect(repository.updatePartial).not.toHaveBeenCalled();
  });

  it('validates every affected day before writing any cross-day correction', async () => {
    const plan = await computePreviousDayEdits(
      repository,
      motherAndNewbornDiff,
      '2026-07-26',
      true
    );
    const dischargedPatient = {
      ...EMPTY_PATIENT,
      bedId: 'H1C1',
      patientName: 'Paciente de alta',
      rut: '11.111.111-1',
    };
    const unsignedEarlierDay: DailyRecord = {
      ...historicalRecord,
      date: '2026-07-24',
      beds: { H1C1: dischargedPatient },
    };
    const signedLaterDay: DailyRecord = {
      ...historicalRecord,
      medicalSignature: {
        doctorName: 'Médico prueba',
        signedAt: '2026-07-26T12:00:00.000Z',
      },
    };
    vi.mocked(repository.getForDate).mockImplementation(async day => {
      if (day === '2026-07-24') return unsignedEarlierDay;
      if (day === '2026-07-25') return signedLaterDay;
      return null;
    });
    const multiDayDiff: CensusImportDiff = {
      ...motherAndNewbornDiff,
      discharges: [
        {
          bedId: 'H1C1',
          rut: dischargedPatient.rut,
          patientName: dischargedPatient.patientName,
          kind: 'alta',
          status: 'Vivo',
          reason: 'administrative-discharge',
          correctedDay: '2026-07-24',
        },
      ],
      previousDayEdits: [
        {
          day: '2026-07-24',
          reason: 'discharge-day-correction',
          patientNames: [dischargedPatient.patientName],
          recordExists: true,
          withinEditingWindow: true,
          isSigned: false,
        },
        ...plan.edits,
      ],
    };

    await expect(
      fileCrossDayCorrections(
        repository,
        { ...historicalRecord, date: '2026-07-26', beds: { H1C1: dischargedPatient } },
        multiDayDiff,
        '2026-07-26',
        true,
        () => 'movement-id',
        { actor: 'Enfermera prueba', syncRunId: 'sync-run' }
      )
    ).rejects.toThrow('fue firmado después de la revisión');

    expect(repository.updatePartial).not.toHaveBeenCalled();
  });

  it('does not infer a previous-day crib admission when its time is unknown', async () => {
    const unknownCribTimeDiff: CensusImportDiff = {
      ...motherAndNewbornDiff,
      admissions: motherAndNewbornDiff.admissions.map(admission => ({
        ...admission,
        patient: {
          ...admission.patient,
          clinicalCrib: admission.patient.clinicalCrib
            ? { ...admission.patient.clinicalCrib, admissionTime: '' }
            : undefined,
        },
      })),
    };

    const plan = await computePreviousDayEdits(
      repository,
      unknownCribTimeDiff,
      '2026-07-26',
      false
    );

    expect(plan.edits).toEqual([
      expect.objectContaining({
        patientNames: ['Miduc Enudovur Mopef Tinu Genavi'],
        admissionSubjects: [expect.objectContaining({ kind: 'principal' })],
      }),
    ]);
  });

  it('stores a crib under the historical bed occupied by its mother', async () => {
    const historicalMotherInAnotherBed: DailyRecord = {
      ...historicalRecord,
      beds: {
        H4C2: {
          ...motherAndNewbornDiff.admissions[0].patient,
          bedId: 'H4C2',
          clinicalCrib: undefined,
        },
      },
    };
    vi.mocked(repository.getForDate).mockImplementation(async day =>
      day === '2026-07-25' ? historicalMotherInAnotherBed : null
    );
    const plan = await computePreviousDayEdits(
      repository,
      motherAndNewbornDiff,
      '2026-07-26',
      false
    );

    await fileCrossDayCorrections(
      repository,
      { ...historicalRecord, date: '2026-07-26' },
      { ...motherAndNewbornDiff, previousDayEdits: plan.edits },
      '2026-07-26',
      false,
      () => 'movement-id',
      { actor: 'Enfermera prueba', syncRunId: 'sync-run' }
    );

    expect(repository.updatePartial).toHaveBeenCalledWith(
      '2026-07-25',
      expect.objectContaining({
        'beds.H4C2.clinicalCrib.clinicalEpisodeId': '143101',
        'beds.H4C2.clinicalCrib.bedId': 'H4C2',
      }),
      { authoringSession: captureAuthoringSession(), baseRecord: historicalMotherInAnotherBed }
    );
  });
});
