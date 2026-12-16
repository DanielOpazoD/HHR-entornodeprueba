import { describe, expect, it } from 'vitest';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { buildConsolidatedMasterSyncEntries as prepare } from '@/services/repositories/dailyRecordMasterSyncController';
import type { DailyRecord } from '@/types/domain/dailyRecord';

const date = '2026-04-14',
  admissionDate = '2026-04-10';
const bed = {
  ...createEmptyPatient('R1'),
  biologicalSex: undefined,
  rut: '11.111.111-1',
  patientName: 'Alfa',
  admissionDate,
  pathology: 'Dx',
  clinicalEpisodeId: 'demo',
};
const movement = {
  id: 'd',
  bedId: 'R1',
  bedName: 'R1',
  bedType: 'basica',
  patientName: 'Alfa',
  rut: '111111111',
  diagnosis: 'Dx',
  time: '13:00',
  admissionDate,
};
const discharge = { ...movement, insurance: 'Fonasa', status: 'Fallecido' as const };
const transfer = { ...movement, evacuationMethod: 'Avión', receivingCenter: 'Base' };
const day = (overrides: Partial<DailyRecord>): DailyRecord => ({
  date,
  beds: {},
  discharges: [],
  transfers: [],
  cma: [],
  lastUpdated: date + 'T12:00:00Z',
  nurses: [],
  nursesDayShift: [],
  nursesNightShift: [],
  tensDayShift: [],
  tensNightShift: [],
  activeExtraBeds: [],
  ...overrides,
});
const admission = {
  id: admissionDate + '-ingreso-rt',
  type: 'Ingreso',
  date: admissionDate,
  diagnosis: 'Dx',
  bedName: 'R1',
};
describe('dailyRecordMasterSyncController', () => {
  it('includes an identified crib even when its parent lacks a document', () => {
    const record = day({
      beds: {
        R1: {
          ...bed,
          rut: ' ',
          clinicalCrib: { ...bed, patientName: 'RN', clinicalEpisodeId: 'crib' },
        },
      },
    });
    expect(prepare(record).map(entry => entry.fullName)).toEqual(['RN']);
  });

  it('merges demographics and episode into one admission', () => {
    expect(
      prepare(
        day({
          beds: {
            R1: { ...bed, birthDate: '2000-01-01', insurance: 'Fonasa', biologicalSex: 'Femenino' },
          },
        })
      )
    ).toEqual([
      {
        rut: bed.rut,
        fullName: 'Alfa',
        birthDate: '2000-01-01',
        forecast: 'Fonasa',
        gender: 'Femenino',
        lastClinicalEpisodeId: 'demo',
        lastAdmission: admissionDate,
        events: [admission],
      },
    ]);
  });
  it('preserves a late episode without inventing an admission', () => {
    expect(prepare(day({ beds: { R1: { ...bed, admissionDate: '' } } }))).toEqual([
      { rut: bed.rut, fullName: 'Alfa', lastClinicalEpisodeId: 'demo', events: [] },
    ]);
  });
  it('omits missing fields and defaults an absent diagnosis', () => {
    expect(
      prepare(day({ beds: { R1: { ...bed, pathology: '', clinicalEpisodeId: undefined } } }))
    ).toEqual([
      {
        rut: bed.rut,
        fullName: 'Alfa',
        lastAdmission: admissionDate,
        events: [{ ...admission, diagnosis: 'S/D' }],
      },
    ]);
  });
  it('backfills a missing admission on discharge and records death', () => {
    expect(prepare(day({ discharges: [discharge] }))).toEqual([
      {
        rut: bed.rut,
        fullName: 'Alfa',
        forecast: 'Fonasa',
        lastAdmission: admissionDate,
        lastDischarge: date,
        vitalStatus: 'Fallecido',
        events: [
          { id: date + '-egreso-rt', type: 'Egreso', date, diagnosis: 'Dx', bedName: 'R1' },
          admission,
        ],
      },
    ]);
  });
  it('includes transfer destination and recovers a missing admission', () => {
    expect(prepare(day({ transfers: [transfer] }))).toEqual([
      {
        rut: bed.rut,
        fullName: 'Alfa',
        lastAdmission: admissionDate,
        events: [
          {
            id: date + '-traslado-rt',
            type: 'Traslado',
            date,
            diagnosis: 'Dx',
            bedName: 'R1',
            receivingCenter: 'Base',
          },
          admission,
        ],
      },
    ]);
  });
  it.each([{ discharges: [discharge] }, { transfers: [transfer] }])(
    'avoids duplicate admissions across RUT spellings for %j',
    exits => {
      for (const [bedRut, exitRut] of [
        [bed.rut, movement.rut],
        [movement.rut, bed.rut],
      ]) {
        const entries = prepare(
          day({
            beds: { R1: { ...bed, rut: bedRut } },
            ...('discharges' in exits
              ? { discharges: [{ ...discharge, rut: exitRut }] }
              : { transfers: [{ ...transfer, rut: exitRut }] }),
          })
        );
        expect(entries).toHaveLength(1);
        expect(entries[0].lastClinicalEpisodeId).toBe('demo');
        expect(entries[0].events?.map(e => e.type)).toEqual([
          'Ingreso',
          'discharges' in exits ? 'Egreso' : 'Traslado',
        ]);
      }
    }
  );
  it('skips invalid identities and deleted movements', () => {
    expect(
      prepare(
        day({
          beds: { R1: { ...bed, rut: '' } },
          discharges: [{ ...discharge, rut: 'P111111111' }],
          transfers: [{ ...transfer, deletedAt: date }],
        })
      )
    ).toEqual([]);
  });
  it('does not backfill when admission date is missing', () => {
    expect(
      prepare(day({ transfers: [{ ...transfer, admissionDate: undefined }] }))[0].events
    ).toHaveLength(1);
  });
});
