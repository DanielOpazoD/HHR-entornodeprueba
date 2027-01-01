import { describe, expect, it } from 'vitest';
import {
  resolveDailyRecordWriteIntent,
  type DailyRecordWriteIntentOptions,
} from '@/services/repositories/contracts/dailyRecordWriteIntent';

const bedClear = {
  bedId: 'R1',
  confirmedLastUpdated: '2026-04-03T10:00:00.000Z',
  confirmedOccupant: { patientName: 'Paciente Sintetico Prueba', rut: '12345678-5' },
} as NonNullable<DailyRecordWriteIntentOptions['intentionalBedClear']>;
const cribCreate = {
  bedId: 'R1',
  confirmedLastUpdated: '2026-04-03T10:00:00.000Z',
  confirmedParent: { patientName: 'Paciente Sintetico Prueba', rut: '12345678-5' },
} as NonNullable<DailyRecordWriteIntentOptions['clinicalCribCreate']>;
const specialty = { kind: 'manual' } as NonNullable<
  DailyRecordWriteIntentOptions['specialtyIntent']
>;

describe('resolveDailyRecordWriteIntent', () => {
  // One row per combination that production code sends today.
  it.each<
    [
      string,
      DailyRecordWriteIntentOptions | undefined,
      ReturnType<typeof resolveDailyRecordWriteIntent>,
    ]
  >([
    [
      'edición corriente del censo',
      undefined,
      {
        kind: 'local_first',
        exactCommand: false,
        remoteAuthorityFirst: false,
        startsFromVisibleCensus: false,
      },
    ],
    [
      'traslado o papeleo con versión exacta',
      { requireAtomicCas: true },
      {
        kind: 'local_first',
        exactCommand: false,
        remoteAuthorityFirst: false,
        startsFromVisibleCensus: false,
      },
    ],
    [
      'ronda UPC o evaluación firmada',
      { requireRemoteAuthorityFirst: true, requireAtomicCas: true },
      {
        kind: 'authority_first',
        exactCommand: false,
        remoteAuthorityFirst: true,
        startsFromVisibleCensus: false,
      },
    ],
    [
      'corrección histórica que el servidor confirma primero',
      { requireRemoteAuthorityFirst: true },
      {
        kind: 'authority_first',
        exactCommand: false,
        remoteAuthorityFirst: true,
        startsFromVisibleCensus: false,
      },
    ],
    [
      'liberar cama desde el censo',
      {
        requireRemoteAuthorityFirst: true,
        optimisticRemoteConfirmed: true,
        intentionalBedClear: bedClear,
      },
      {
        kind: 'bed_clear',
        exactCommand: true,
        remoteAuthorityFirst: true,
        startsFromVisibleCensus: true,
      },
    ],
    [
      'alta histórica de Rayen que libera la cama',
      { requireRemoteAuthorityFirst: true, intentionalBedClear: bedClear },
      {
        kind: 'bed_clear',
        exactCommand: true,
        remoteAuthorityFirst: true,
        startsFromVisibleCensus: true,
      },
    ],
    [
      'crear cuna clínica',
      {
        requireRemoteAuthorityFirst: true,
        requireAtomicCas: true,
        optimisticRemoteConfirmed: true,
        clinicalCribCreate: cribCreate,
      },
      {
        kind: 'crib_create',
        exactCommand: true,
        remoteAuthorityFirst: true,
        startsFromVisibleCensus: true,
      },
    ],
    [
      'decisión de especialidad',
      { requireRemoteAuthorityFirst: true, requireAtomicCas: true, specialtyIntent: specialty },
      {
        kind: 'specialty',
        exactCommand: true,
        remoteAuthorityFirst: true,
        startsFromVisibleCensus: false,
      },
    ],
  ])('%s', (_name, options, expected) => {
    expect(resolveDailyRecordWriteIntent(options)).toEqual(expected);
  });

  it('un comando exacto exige al servidor aunque no traiga la bandera', () => {
    for (const options of [
      { intentionalBedClear: bedClear },
      { clinicalCribCreate: cribCreate },
      { specialtyIntent: specialty },
    ]) {
      expect(resolveDailyRecordWriteIntent(options)).toMatchObject({
        exactCommand: true,
        remoteAuthorityFirst: true,
      });
    }
  });

  it('coincide con las reglas anteriores en las 64 combinaciones de banderas', () => {
    const toggles = [false, true];
    let checked = 0;
    for (const requireAtomicCas of toggles)
      for (const requireRemoteAuthorityFirst of toggles)
        for (const optimisticRemoteConfirmed of toggles)
          for (const withBedClear of toggles)
            for (const withCribCreate of toggles)
              for (const withSpecialty of toggles) {
                const options: DailyRecordWriteIntentOptions = {
                  ...(requireAtomicCas && { requireAtomicCas }),
                  ...(requireRemoteAuthorityFirst && { requireRemoteAuthorityFirst }),
                  ...(optimisticRemoteConfirmed && { optimisticRemoteConfirmed }),
                  ...(withBedClear && { intentionalBedClear: bedClear }),
                  ...(withCribCreate && { clinicalCribCreate: cribCreate }),
                  ...(withSpecialty && { specialtyIntent: specialty }),
                };
                const intent = resolveDailyRecordWriteIntent(options);
                const exact = withBedClear || withCribCreate || withSpecialty;
                expect(intent.exactCommand).toBe(exact);
                expect(intent.remoteAuthorityFirst).toBe(requireRemoteAuthorityFirst || exact);
                expect(intent.startsFromVisibleCensus).toBe(
                  withBedClear ||
                    (optimisticRemoteConfirmed && requireRemoteAuthorityFirst && requireAtomicCas)
                );
                // Starting from the visible census is only ever allowed for a server-first write.
                if (intent.startsFromVisibleCensus) expect(intent.remoteAuthorityFirst).toBe(true);
                expect(intent.kind === 'local_first').toBe(!intent.remoteAuthorityFirst);
                checked += 1;
              }
    expect(checked).toBe(64);
  });
});
