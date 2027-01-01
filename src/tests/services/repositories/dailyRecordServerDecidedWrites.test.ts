import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { updateHistoricalPatient } from '@/application/daily-record/commands/updateHistoricalPatient';
import type { AccreditedEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import { cleanInvalidEpisodeFromPreviousDay } from '@/features/census/controllers/invalidEpisodePreviousDayCleanup';
import {
  rayenCheckpointOptions,
  rayenStructuralSaveOptions,
} from '@/features/rayen-import/workflow/rayenCensusPersistenceGuard';
import {
  resolveDailyRecordWriteIntent,
  serverDecidedWrite,
} from '@/services/repositories/contracts/dailyRecordWriteIntent';
import type { AuthoringSessionGuard } from '@/services/session/authoringSession';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import type { IntentionalBedClearRequest } from '@/types/domain/intentionalBedClear';
import type { SpecialtyManualIntent } from '@/types/domain/specialtyDecision';

const bedClear = {
  bedId: 'R1',
  confirmedLastUpdated: '2026-04-03T10:00:00.000Z',
  confirmedOccupant: { patientName: 'Paciente Sintetico Prueba', rut: '12345678-5' },
} as IntentionalBedClearRequest;
const specialty = { kind: 'manual' } as unknown as SpecialtyManualIntent;

describe('serverDecidedWrite', () => {
  it.each([
    ['confirmed', serverDecidedWrite.confirmed(), {}, 'authority_first', false],
    [
      'exactRevision',
      serverDecidedWrite.exactRevision(),
      { requireAtomicCas: true },
      'authority_first',
      false,
    ],
    [
      'bedClear',
      serverDecidedWrite.bedClear(bedClear),
      { intentionalBedClear: bedClear },
      'bed_clear',
      true,
    ],
    [
      'bedClearShownAtOnce',
      serverDecidedWrite.bedClearShownAtOnce(bedClear),
      { intentionalBedClear: bedClear, optimisticRemoteConfirmed: true },
      'bed_clear',
      true,
    ],
    [
      'specialtyDecision',
      serverDecidedWrite.specialtyDecision(specialty),
      { specialtyIntent: specialty, requireAtomicCas: true },
      'specialty',
      true,
    ],
  ] as const)(
    '%s adds only its own options to a confirmed write',
    (_name, options, own, kind, exact) => {
      expect(options).toEqual({
        requireConfirmedRecord: true,
        requireRemoteAuthorityFirst: true,
        ...own,
      });
      expect(resolveDailyRecordWriteIntent(options)).toMatchObject({
        kind,
        exactCommand: exact,
        remoteAuthorityFirst: true,
      });
    }
  );

  // Each flag is written in one place, so a literal anywhere else is a caller spelling the write
  // out instead of naming it. The Rayen engine's save has no test of its own: this is its guard.
  it.each([
    [
      'requireRemoteAuthorityFirst',
      'src/services/repositories/contracts/dailyRecordWriteIntent.ts',
    ],
    [
      'rayenStructuralWriteGuard',
      'src/features/rayen-import/workflow/rayenCensusPersistenceGuard.ts',
    ],
  ])('only its contract writes %s: true', (flag, contract) => {
    const ROOT = process.cwd();
    const productionSources = (directory: string): string[] =>
      fs.readdirSync(path.join(ROOT, directory), { withFileTypes: true }).flatMap(entry => {
        const file = `${directory}/${entry.name}`;
        if (entry.isDirectory()) return entry.name === 'tests' ? [] : productionSources(file);
        return /\.tsx?$/.test(file) && !/\.(test|spec|d)\./.test(file) ? [file] : [];
      });
    const literal = new RegExp(`${flag}:\\s*true`);
    const writers = productionSources('src').filter(file =>
      literal.test(fs.readFileSync(path.join(ROOT, file), 'utf8'))
    );
    expect(writers).toEqual([contract]);
  });
});

/**
 * What each server-decided write asks of the repository, pinned at the caller. These callers go
 * straight to the repository, so nothing else translates their options on the way.
 */
describe('writes that go straight to the repository', () => {
  const EPISODE = '900200' as AccreditedEpisodeId;
  // 13:00 in Rapa Nui on 2026-11-05: today's census day is 2026-11-05.
  const now = new Date('2026-11-05T18:00:00Z');
  const yesterday = DataFactory.createMockDailyRecord('2026-11-04', {
    lastUpdated: '2026-11-04T23:00:00.000Z',
    beds: {
      BOX2: DataFactory.createMockPatient('BOX2', {
        patientName: 'Paciente Sintetico Prueba',
        clinicalEpisodeId: EPISODE,
      }),
    },
    discharges: [DataFactory.createMockDischarge({ id: 'd-dup', clinicalEpisodeId: EPISODE })],
  });

  it('cleaning an invalid episode clears the bed at once and then removes its movement', async () => {
    const updatePartial = vi.fn(async () => ({
      date: '2026-11-04',
      savedHere: true,
      state: 'confirmed',
      localCopy: 'current',
    }));
    const outcome = await cleanInvalidEpisodeFromPreviousDay({
      repository: { getAuthoritativeForDate: vi.fn(async () => yesterday), updatePartial } as never,
      censusDate: '2026-11-05',
      clinicalEpisodeId: EPISODE,
      now,
    });

    expect(outcome).toEqual({ status: 'cleaned', day: '2026-11-04' });
    const [bedClear, movement] = (updatePartial.mock.calls as unknown as unknown[][]).map(
      call => call[2]
    );
    expect(bedClear).toEqual({
      requireConfirmedRecord: true,
      requireRemoteAuthorityFirst: true,
      optimisticRemoteConfirmed: true,
      intentionalBedClear: {
        bedId: 'BOX2',
        confirmedLastUpdated: '2026-11-04T23:00:00.000Z',
        confirmedOccupant: expect.objectContaining({ clinicalEpisodeId: EPISODE }),
      },
    });
    expect(movement).toEqual({ requireConfirmedRecord: true, requireRemoteAuthorityFirst: true });
  });

  it('a Rayen checkpoint is an exact revision of its base, without a history snapshot', () => {
    expect(rayenCheckpointOptions(yesterday)).toEqual({
      baseRecord: yesterday,
      historyPolicy: 'skip',
      requireAtomicCas: true,
      requireConfirmedRecord: true,
      requireRemoteAuthorityFirst: true,
    });
  });

  it('a structural Rayen save is decided by the server and returns the record it accepted', () => {
    expect(rayenStructuralSaveOptions).toEqual({
      rayenStructuralWriteGuard: true,
      requireConfirmedRecord: true,
    });
  });

  // The one write that stays spelled out: a background correction may wait in its author's queue,
  // and resolving a conflict needs the server first; neither reads the confirmed record back.
  it.each([
    ['background', false],
    ['resolve', true],
  ] as const)('a historical correction in %s mode', async (mode, serverFirst) => {
    const session = { uid: 'synthetic-author' };
    const author = { session, check: vi.fn() } as unknown as AuthoringSessionGuard;
    const updatePartial = vi.fn(async () => ({
      date: yesterday.date,
      savedHere: true,
      state: 'confirmed',
      localCopy: 'current',
    }));
    const patch = { 'beds.BOX2.pathology': 'Diagnostico sintetico' } as DailyRecordPatch;

    await updateHistoricalPatient({ updatePartial } as never, author, yesterday, patch, mode);

    expect(updatePartial).toHaveBeenCalledWith(yesterday.date, patch, {
      baseRecord: yesterday,
      authoringSession: session,
      requireAtomicCas: true,
      requireRemoteAuthorityFirst: serverFirst,
    });
  });
});
