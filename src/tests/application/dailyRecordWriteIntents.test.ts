import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { dailyRecordWrite } from '@/application/shared/dailyRecordCoreContracts';
import { censusPatchOptions } from '@/hooks/useDailyRecordSyncQuery';
import { resolveDailyRecordWriteIntent } from '@/services/repositories/contracts/dailyRecordWriteIntent';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { AuthoringSession } from '@/services/session/authoringSession';
import type {
  ClinicalCribCreateRequest,
  IntentionalBedClearRequest,
} from '@/types/domain/intentionalBedClear';
import type { SpecialtyManualIntent } from '@/types/domain/specialtyDecision';

const session = { uid: 'synthetic-author' } as unknown as AuthoringSession;
const record = DataFactory.createMockDailyRecord('2026-04-03');
const bedClear = {
  bedId: 'R1',
  confirmedLastUpdated: '2026-04-03T10:00:00.000Z',
  confirmedOccupant: { patientName: 'Paciente Sintetico Prueba', rut: '12345678-5' },
} as IntentionalBedClearRequest;
const cribCreate = {
  bedId: 'R1',
  confirmedLastUpdated: '2026-04-03T10:00:00.000Z',
  confirmedParent: { patientName: 'Paciente Sintetico Prueba', rut: '12345678-5' },
} as ClinicalCribCreateRequest;
const specialty = { kind: 'manual' } as unknown as SpecialtyManualIntent;

describe('dailyRecordWrite', () => {
  it('writes the options of each server-confirmed write once', () => {
    expect(dailyRecordWrite.signedRevision()).toEqual({
      consistency: 'remote_confirmed',
      requireAtomicCas: true,
    });
    expect(dailyRecordWrite.signedRevision(record)).toEqual({
      consistency: 'remote_confirmed',
      requireAtomicCas: true,
      baseRecord: record,
    });
    expect(dailyRecordWrite.specialtyDecision(specialty)).toEqual({
      consistency: 'remote_confirmed',
      requireAtomicCas: true,
      specialtyIntent: specialty,
    });
    expect(dailyRecordWrite.bedClear(bedClear)).toEqual({
      consistency: 'remote_confirmed',
      optimisticRemoteConfirmed: true,
      intentionalBedClear: bedClear,
    });
    expect(dailyRecordWrite.cribCreate(cribCreate)).toEqual({
      consistency: 'remote_confirmed',
      optimisticRemoteConfirmed: true,
      clinicalCribCreate: cribCreate,
    });
  });

  // What the caller names is what the write boundary understands.
  it.each([
    ['an ordinary edit', undefined, 'local_first', false, false],
    ['a signed revision', dailyRecordWrite.signedRevision(record), 'authority_first', false, false],
    [
      'a specialty decision',
      dailyRecordWrite.specialtyDecision(specialty),
      'specialty',
      true,
      false,
    ],
    ['a bed clear', dailyRecordWrite.bedClear(bedClear), 'bed_clear', true, true],
    ['a crib creation', dailyRecordWrite.cribCreate(cribCreate), 'crib_create', true, true],
  ] as const)(
    '%s reaches the repository as the same intent',
    (_name, options, kind, exactCommand, startsFromVisibleCensus) => {
      const flags = censusPatchOptions(session, options);
      expect(flags.authoringSession).toBe(session);
      expect(resolveDailyRecordWriteIntent(flags)).toEqual({
        kind,
        exactCommand,
        remoteAuthorityFirst: kind !== 'local_first',
        startsFromVisibleCensus,
      });
      // Every server-confirmed write waits for the confirmed record; an ordinary edit does not.
      expect(flags.requireConfirmedRecord === true).toBe(kind !== 'local_first');
    }
  );

  it('keeps the signed revision bound to the census it was prepared on', () => {
    expect(censusPatchOptions(session, dailyRecordWrite.signedRevision(record))).toMatchObject({
      requireAtomicCas: true,
      baseRecord: record,
    });
  });
});

describe('census actions name their write', () => {
  const ROOT = process.cwd();
  const productionSources = (directory: string): string[] =>
    fs.readdirSync(path.join(ROOT, directory), { withFileTypes: true }).flatMap(entry => {
      const file = `${directory}/${entry.name}`;
      if (entry.isDirectory()) return entry.name === 'tests' ? [] : productionSources(file);
      return /\.tsx?$/.test(file) && !/\.(test|spec|d)\./.test(file) ? [file] : [];
    });

  // `consistency` exists only on this layer's options, so a literal anywhere else is a caller
  // spelling out the flags instead of naming the write.
  it('no caller spells out the options by hand', () => {
    const spelledOut = productionSources('src').filter(
      file =>
        file !== 'src/application/shared/dailyRecordCoreContracts.ts' &&
        /consistency:\s*'(?:remote_confirmed|eventual)'/.test(
          fs.readFileSync(path.join(ROOT, file), 'utf8')
        )
    );
    expect(spelledOut).toEqual([]);
  });
});
