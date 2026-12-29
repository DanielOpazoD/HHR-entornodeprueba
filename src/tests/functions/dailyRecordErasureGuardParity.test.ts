import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { findPatientErasures as clientFindPatientErasures } from '@/services/repositories/dailyRecordErasureGuard';

// The server guard (functions/lib/daily-record/dailyRecordErasureGuard.js) is a hand-written mirror of the
// client one. This test runs a shared battery through BOTH and fails on any behavioural drift.
const require = createRequire(import.meta.url);
const { findPatientErasures: serverFindPatientErasures } =
  require('../../../functions/lib/generated/sharedDailyRecordContracts.cjs') as {
    findPatientErasures: (
      remote: Record<string, unknown>,
      local: Record<string, unknown>
    ) => { bedId: string; remotePatientName: string }[];
  };

const bed = (patientName: string, cribName?: string) =>
  ({
    patientName,
    ...(cribName ? { clinicalCrib: { patientName: cribName } } : {}),
  }) as never;

const record = (
  beds: Record<string, unknown>,
  movements: { discharges?: unknown[]; transfers?: unknown[]; cma?: unknown[] } = {}
): DailyRecord =>
  ({
    date: '2026-06-26',
    beds,
    discharges: movements.discharges ?? [],
    transfers: movements.transfers ?? [],
    cma: movements.cma ?? [],
  }) as DailyRecord;

const fixtures: { name: string; remote: DailyRecord; local: DailyRecord }[] = [
  {
    name: 'simple erasure with no movement',
    remote: record({ R1: bed('Uno'), R2: bed('Dos') }),
    local: record({ R1: bed('Uno') }),
  },
  {
    name: 'accounted for by a same-bed discharge',
    remote: record({ R2: bed('Dos') }),
    local: record({}, { discharges: [{ patientName: 'Dos', bedId: 'R2' }] }),
  },
  {
    name: 'same-name discharge on a different bed still flags',
    remote: record({ R2: bed('Dos') }),
    local: record({}, { discharges: [{ patientName: 'Dos', bedId: 'R9' }] }),
  },
  {
    name: 'bed-reuse: same-bed discharge with a different name flags',
    remote: record({ R1: bed('Juan') }),
    local: record({}, { discharges: [{ patientName: 'Otro', bedId: 'R1' }] }),
  },
  {
    name: 'CMA accounted for by originalBedId',
    remote: record({ R2: bed('Dos') }),
    local: record({}, { cma: [{ patientName: 'Dos', originalBedId: 'R2' }] }),
  },
  {
    name: 'transfer accounted for by bedId',
    remote: record({ R3: bed('Tres') }),
    local: record({}, { transfers: [{ patientName: 'Tres', bedId: 'R3' }] }),
  },
  {
    name: 'erased clinical crib',
    remote: record({ R1: bed('Madre', 'Recién Nacido') }),
    local: record({ R1: bed('Madre') }),
  },
  {
    name: 'crib not masked by a main-occupant discharge',
    remote: record({ R1: bed('Madre', 'Bebé') }),
    local: record({ R1: bed('Madre') }, { discharges: [{ patientName: 'Madre', bedId: 'R1' }] }),
  },
  {
    name: 'no erasure: both copies hold the patient',
    remote: record({ R1: bed('Uno') }),
    local: record({ R1: bed('Uno') }),
  },
  {
    name: 'multiple erasures preserve bed order',
    remote: record({ R1: bed('Uno'), R2: bed('Dos'), R3: bed('Tres') }),
    local: record({ R1: bed('Uno') }),
  },
  {
    name: 'empty beds on both sides',
    remote: record({}),
    local: record({}),
  },
  {
    name: 'internal move: relocated patient (by name) is not an erasure',
    remote: record({ R4: bed('Kisib') }),
    local: record({ R3: bed('Kisib') }),
  },
  {
    name: 'internal move: relocated patient (by stable episode) is not an erasure',
    remote: record({
      R4: {
        patientName: 'Kisib V.',
        rut: '10.000.118-7',
        clinicalEpisodeId: 'ep_same_admission',
      } as never,
    }),
    local: record({
      R3: {
        patientName: 'Kisib Vodamavit',
        rut: '10000118-7',
        clinicalEpisodeId: 'ep_same_admission',
      } as never,
    }),
  },
  {
    name: 'real erasure still flags when a different patient reused the census',
    remote: record({ R4: bed('Kisib') }),
    local: record({ R3: bed('Otro') }),
  },
  {
    name: 'same-bed replacement by a different episode without a movement flags as erasure',
    remote: record({
      R4: {
        patientName: 'Paciente Anterior',
        rut: '11.111.111-1',
        clinicalEpisodeId: '141001',
      } as never,
    }),
    local: record({
      R4: {
        patientName: 'Paciente Nuevo',
        rut: '22.222.222-2',
        clinicalEpisodeId: '149999',
      } as never,
    }),
  },
  {
    name: 'same-bed replacement by a different episode is allowed when the prior patient has a movement',
    remote: record({
      R4: {
        patientName: 'Paciente Anterior',
        rut: '11.111.111-1',
        clinicalEpisodeId: '141001',
      } as never,
    }),
    local: record(
      {
        R4: {
          patientName: 'Paciente Nuevo',
          rut: '22.222.222-2',
          clinicalEpisodeId: '149999',
        } as never,
      },
      { discharges: [{ patientName: 'Paciente Anterior', bedId: 'R4' }] }
    ),
  },
  {
    name: 'same-bed manual episode adoption for the same person and admission is not an erasure',
    remote: record({
      R4: {
        patientName: 'RN de Madre',
        rut: '22.222.222-2',
        clinicalEpisodeId: 'ep_manual_1',
        admissionDate: '2026-07-08',
        admissionTime: '10:00',
      } as never,
    }),
    local: record({
      R4: {
        patientName: 'Lucas Perez Oficial',
        rut: '22.222.222-2',
        clinicalEpisodeId: '149999',
        admissionDate: '2026-07-08',
        admissionTime: '10:00',
      } as never,
    }),
  },
  {
    name: 'in-place typo edit without accredited episodes is not an erasure',
    remote: record({
      R4: {
        patientName: 'Juan Perez',
        rut: '11.111.111-1',
      } as never,
    }),
    local: record({
      R4: {
        patientName: 'Juan Pérez González',
        rut: '11.111.111-1',
      } as never,
    }),
  },
  {
    name: 'explicitly reviewed manual ep_ crib adoption without document is allowed on client and server',
    remote: record({
      H5C1: {
        patientName: 'Madre Uno',
        rut: '10.000.131-4',
        clinicalEpisodeId: '5001',
        clinicalCrib: {
          patientName: 'RN de Madre Uno',
          rut: '',
          clinicalEpisodeId: 'ep_manual_rn_1',
          bedMode: 'Cuna',
          admissionDate: '2026-07-22',
        },
      } as never,
    }),
    local: record({
      H5C1: {
        patientName: 'Madre Uno',
        rut: '10.000.131-4',
        clinicalEpisodeId: '5001',
        clinicalCrib: {
          patientName: 'Rn De Madre Uno',
          rut: '',
          clinicalEpisodeId: '987654',
          bedMode: 'Cuna',
          admissionDate: '2026-07-22',
          neonatalPlacementDecision: {
            clinicalEpisodeId: '987654',
            kind: 'mother',
            bedId: 'H5C1',
            parentEpisodeId: '5001',
            adoptedManualEpisodeId: 'ep_manual_rn_1',
            effectiveAt: '2026-07-22T12:00:00-06:00',
            reviewedAt: '2026-07-22T12:00:00-06:00',
            reviewedBy: 'Nurse',
          },
        },
      } as never,
    }),
  },
  {
    name: 'manual ep_ crib adoption across beds when mother relocates in the same sync is allowed on client and server',
    remote: record({
      H5C1: {
        patientName: 'Madre Uno',
        rut: '10.000.131-4',
        clinicalEpisodeId: '5001',
        clinicalCrib: {
          patientName: 'RN de Madre Uno',
          rut: '',
          clinicalEpisodeId: 'ep_manual_rn_2',
          bedMode: 'Cuna',
          admissionDate: '2026-07-22',
        },
      } as never,
    }),
    local: record({
      R3: {
        patientName: 'Madre Uno',
        rut: '10.000.131-4',
        clinicalEpisodeId: '5001',
        clinicalCrib: {
          patientName: 'Rn De Madre Uno',
          rut: '',
          clinicalEpisodeId: '987655',
          bedMode: 'Cuna',
          admissionDate: '2026-07-22',
          neonatalPlacementDecision: {
            clinicalEpisodeId: '987655',
            kind: 'mother',
            bedId: 'R3',
            parentEpisodeId: '5001',
            adoptedManualEpisodeId: 'ep_manual_rn_2',
            effectiveAt: '2026-07-22T12:00:00-06:00',
            reviewedAt: '2026-07-22T12:00:00-06:00',
            reviewedBy: 'Nurse',
          },
        },
      } as never,
    }),
  },
];

describe('findPatientErasures client/server parity', () => {
  it.each(fixtures)('produces identical results: $name', ({ remote, local }) => {
    const client = clientFindPatientErasures(remote, local);
    const server = serverFindPatientErasures(
      remote as unknown as Record<string, unknown>,
      local as unknown as Record<string, unknown>
    );
    expect(server).toEqual(client);
  });

  it('flags same-bed replacement without movement and permits movement-backed or manual adoption', () => {
    const replaced = fixtures.find(f => f.name.includes('without a movement flags'))!;
    const withMovement = fixtures.find(f =>
      f.name.includes('when the prior patient has a movement')
    )!;
    const manualAdoption = fixtures.find(f => f.name.includes('manual episode adoption'))!;
    const manualCribAdoption = fixtures.find(f => f.name.includes('manual ep_ crib adoption'))!;
    const typoEdit = fixtures.find(f => f.name.includes('typo edit'))!;

    expect(clientFindPatientErasures(replaced.remote, replaced.local)).toEqual([
      { bedId: 'R4', remotePatientName: 'Paciente Anterior' },
    ]);
    expect(clientFindPatientErasures(withMovement.remote, withMovement.local)).toEqual([]);
    expect(clientFindPatientErasures(manualAdoption.remote, manualAdoption.local)).toEqual([]);
    expect(clientFindPatientErasures(manualCribAdoption.remote, manualCribAdoption.local)).toEqual(
      []
    );
    expect(clientFindPatientErasures(typoEdit.remote, typoEdit.local)).toEqual([]);
  });
});
