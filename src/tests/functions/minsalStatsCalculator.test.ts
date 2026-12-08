import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { BEDS, HOSPITAL_CAPACITY } from '@/constants/beds';
import { calculateMinsalStats } from '@/features/analytics/services/minsalStatsCalculator';
import { createEpisodeAdmissionTracker } from '@/services/calculations/minsal/episodeTracker';
import { PatientStatus, Specialty } from '@/types/domain/patientClassification';
import type { DailyRecordMovementState } from '@/types/domain/dailyRecordSlices';
import type { PatientData } from '@/types/domain/patient';

const require = createRequire(import.meta.url);
const {
  calculateMinsalStats: calculateServerMinsalStats,
  createEpisodeAdmissionTracker: createServerEpisodeAdmissionTracker,
} = require('../../../functions/lib/generated/sharedDailyRecordContracts.cjs');

const bed1 = BEDS[0];
const bed2 = BEDS[1];
const bed3 = BEDS[2];
const bed4 = BEDS[3];
const bed5 = BEDS[4];

const makePatient = (overrides: Partial<PatientData>): PatientData => ({
  bedId: bed1.id,
  isBlocked: false,
  bedMode: 'Cama',
  hasCompanionCrib: false,
  patientName: '',
  rut: '',
  age: '45',
  pathology: 'Diagnóstico',
  specialty: Specialty.CIRUGIA,
  status: PatientStatus.ESTABLE,
  admissionDate: '2026-03-01',
  hasWristband: true,
  devices: [],
  surgicalComplication: false,
  isUPC: false,
  ...overrides,
});

describe('shared server MINSAL bundle parity', () => {
  it('returns empty statistics with the requested hospitalCapacity when records are missing', () => {
    const result = calculateServerMinsalStats([], '2026-02-01', '2026-02-07', {
      hospitalCapacity: 12,
    });

    expect(result.totalDays).toBe(0);
    expect(result.camasDisponibles).toBe(12);
    expect(result.camasLibres).toBe(12);
    expect(result.egresosTotal).toBe(0);
    expect(result.porEspecialidad).toEqual([]);
  });

  it('produces identical output between UI and Cloud Functions bundle across all canonical formulas', () => {
    const records: DailyRecordMovementState[] = [
      {
        date: '2026-03-01',
        beds: {
          [bed1.id]: makePatient({
            bedId: bed1.id,
            patientName: 'Paciente Uno',
            rut: '11.111.111-1',
            pathology: 'Diagnóstico cama',
            specialty: 'Obstetricia',
            admissionDate: '2026-03-01',
            clinicalCrib: makePatient({
              bedId: `${bed1.id}-crib`,
              bedMode: 'Cuna',
              patientName: 'RN Anidado',
              rut: '99.111.222-3',
              pathology: 'Diagnóstico RN',
              specialty: Specialty.PEDIATRIA,
              admissionDate: '2026-03-01',
            }),
          }),
          [bed2.id]: makePatient({ bedId: bed2.id, isBlocked: true }),
        },
        discharges: [
          {
            id: 'd-fallecido',
            bedId: bed1.id,
            bedName: bed1.name,
            bedType: 'Básica',
            patientName: 'Paciente Fallecido',
            rut: '22.222.222-2',
            diagnosis: 'Diagnóstico egreso',
            time: '10:00',
            status: 'Fallecido',
            specialty: 'Obstetricia',
            admissionDate: '2026-02-27',
          },
          {
            id: 'd-crib-excluded',
            bedId: bed1.id,
            bedName: bed1.name,
            bedType: 'Cuna',
            patientName: 'RN Anidado',
            rut: '99.111.222-3',
            diagnosis: 'Diagnóstico RN',
            time: '11:00',
            status: 'Vivo',
            isNested: true,
            specialty: Specialty.PEDIATRIA,
            admissionDate: '2026-03-01',
          },
          {
            id: 'd-tombstone',
            bedId: bed1.id,
            bedName: bed1.name,
            bedType: 'Básica',
            patientName: 'Eliminado',
            rut: '88.888.888-8',
            diagnosis: 'Eliminado',
            time: '12:00',
            status: 'Vivo',
            deletedAt: '2026-03-01T12:00:00.000Z',
            specialty: Specialty.CIRUGIA,
            admissionDate: '2026-03-01',
          },
        ],
        transfers: [
          {
            id: 't-aero',
            bedId: bed1.id,
            bedName: bed1.name,
            bedType: 'Básica',
            patientName: 'Paciente Aero',
            rut: '33.333.333-3',
            diagnosis: 'Diagnóstico traslado',
            time: '13:00',
            evacuationMethod: 'Aerocardal',
            receivingCenter: 'Hospital Salvador',
            specialty: 'Obstetricia',
            admissionDate: '2026-02-28',
          },
          {
            id: 't-fach',
            bedId: bed1.id,
            bedName: bed1.name,
            bedType: 'Básica',
            patientName: 'Paciente FACH',
            rut: '44.444.444-4',
            diagnosis: 'Diagnóstico FACH',
            time: '14:00',
            evacuationMethod: 'Avión FACH',
            receivingCenter: 'Hospital Base',
            specialty: 'Obstetricia',
            admissionDate: '2026-03-01',
          },
        ],
        cma: [
          {
            id: 'cma-1',
            bedName: 'CMA 1',
            patientName: 'Paciente CMA',
            rut: '55.555.555-5',
            age: '30',
            diagnosis: 'Diagnóstico CMA',
            specialty: Specialty.TRAUMATOLOGIA,
            interventionType: 'Cirugía Mayor Ambulatoria',
          },
        ],
      },
      {
        date: '2026-03-02',
        beds: {
          [bed1.id]: makePatient({
            bedId: bed1.id,
            patientName: 'Paciente Uno',
            rut: '11.111.111-1',
            specialty: 'Obstetricia',
            admissionDate: '2026-03-01',
          }),
          [bed3.id]: makePatient({ bedId: bed3.id, isBlocked: true }),
          [bed4.id]: makePatient({ bedId: bed4.id, isBlocked: true }),
          [bed5.id]: makePatient({ bedId: bed5.id, isBlocked: true }),
        },
        discharges: [],
        transfers: [],
        cma: [],
      },
    ];

    const clientStats = calculateMinsalStats(records, '2026-03-01', '2026-03-05');
    const serverStats = calculateServerMinsalStats(records, '2026-03-01', '2026-03-05', {
      hospitalCapacity: HOSPITAL_CAPACITY,
    });

    expect(serverStats).toEqual(clientStats);
    // 2 days with data: (18 - 1) + (18 - 3) = 32 diasCamaDisponibles; 3 exits -> (3 * 30) / 32 = 2.81 -> 2.8
    expect(serverStats.diasCamaDisponibles).toBe(32);
    expect(serverStats.indiceRotacion).toBe(2.8);
    expect(serverStats.porEspecialidad[0]).toMatchObject({
      specialty: 'Ginecobstetricia',
      diasOcupados: 2,
      egresos: 1,
      fallecidos: 1,
      traslados: 2,
      aerocardal: 1,
      fach: 1,
    });
    expect(serverStats.porEspecialidad[0]?.tasaMortalidad).toBeCloseTo(33.33, 1);
    expect(serverStats.porEspecialidad[0]?.egresosList).toHaveLength(3);
  });

  it('tracks open, closed, reopened and canonical clinicalEpisodeId episodes identically across UI and server bundle', () => {
    const replay = (createTracker: typeof createEpisodeAdmissionTracker) => {
      const tracker = createTracker();
      tracker.observeBed(
        { patientName: 'Paciente Uno', rut: '11.111.111-1', admissionDate: '2025-01-01' },
        '2026-03-01'
      );
      tracker.observeBed(
        { patientName: 'Paciente Uno', rut: '11.111.111-1', admissionDate: '2026-03-02' },
        '2026-03-02'
      );
      const firstAdmission = tracker.resolveAdmissionDate('11.111.111-1', '2024-01-01');
      const episodeStart = tracker.resolveEpisodeStartDate('11.111.111-1', '2024-01-01');
      tracker.closeEpisode('11.111.111-1');
      tracker.observeBed(
        { patientName: 'Paciente Uno', rut: '11.111.111-1', admissionDate: '2026-03-18' },
        '2026-03-18'
      );
      const reopenedAdmission = tracker.resolveAdmissionDate('11.111.111-1', '2024-01-01');

      const morning = {
        clinicalEpisodeId: 'episode-morning',
        patientName: 'Paciente Uno',
        rut: '11.111.111-1',
        admissionDate: '2026-03-05',
      };
      const afternoon = {
        clinicalEpisodeId: 'episode-afternoon',
        patientName: 'Paciente Uno',
        rut: '11.111.111-1',
        admissionDate: '2026-03-05',
      };
      tracker.observeBed(morning, '2026-03-05');
      tracker.closeEpisode(morning);
      tracker.observeBed(afternoon, '2026-03-05');

      return {
        firstAdmission,
        episodeStart,
        reopenedAdmission,
        morningAdmission: tracker.resolveAdmissionDate(morning, '2024-01-01'),
        afternoonAdmission: tracker.resolveAdmissionDate(afternoon, '2024-01-01'),
      };
    };

    const frontend = replay(createEpisodeAdmissionTracker);
    const backend = replay(createServerEpisodeAdmissionTracker);
    expect(frontend).toEqual({
      firstAdmission: '2026-03-01',
      episodeStart: '2026-03-01',
      reopenedAdmission: '2026-03-18',
      morningAdmission: '2026-03-05',
      afternoonAdmission: '2026-03-05',
    });
    expect(backend).toEqual(frontend);
  });
});
