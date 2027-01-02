import { applyClinicalDayCarryover } from '@/services/repositories/clinicalDayCarryover';
import { normalizeMovementBedConsistency } from '@/services/repositories/clinicalMovementBedConsistencyPolicy';
import { preparePatientForCarryover } from '@/services/repositories/dailyRecordClinicalDomainService';
import { buildInitializedDayRecord } from '@/services/repositories/dailyRecordInitializationSupport';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientVitalSigns } from '@/types/domain/vitalSigns';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('clinicalCarryoverInitialization', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-19T16:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());
  const record = () =>
    DataFactory.createMockDailyRecord('2026-10-18', {
      beds: {
        R1: DataFactory.createMockPatient('R1', {
          clinicalEpisodeId: 'synthetic-episode',
          rut: '12345678-5',
          admissionDate: '2026-10-17',
          admissionTime: '08:00',
          vitalSigns: {
            recordedDate: '2026-10-18',
            recordedAt: '2026-10-18 10:30',
            heartRate: 72,
          } as PatientVitalSigns,
          devices: ['CUP'],
          deviceDetails: { CUP: { installationDate: '2026-10-17' } },
        }),
      },
    });
  describe('actual new-day copy entry point', () => {
    it('carries previous clinical evidence only into today and does not mutate yesterday', () => {
      const source = record();
      const before = structuredClone(source);
      const result = applyClinicalDayCarryover(
        buildInitializedDayRecord('2026-10-19', source),
        source
      );
      expect(result.beds.R1.vitalSigns?.heartRate).toBe(72);
      expect(result.beds.R1.clinicalCarryover?.sourceDate).toBe('2026-10-18');
      expect(result.beds.R1.devices).toEqual(['CUP']);
      expect(source).toEqual(before);
    });
    it('resolves a moved patient by identity and rejects ambiguous source episodes', () => {
      const source = record();
      const before = structuredClone(source);
      const destination = buildInitializedDayRecord('2026-10-19', source);
      destination.beds.R2 = { ...destination.beds.R1, bedId: 'R2' };
      delete destination.beds.R1;
      expect(applyClinicalDayCarryover(destination, source).beds.R2.vitalSigns?.heartRate).toBe(72);
      expect(source).toEqual(before);
      const ambiguous = record();
      ambiguous.beds.R2 = { ...ambiguous.beds.R1, bedId: 'R2' };
      const fresh = buildInitializedDayRecord('2026-10-19', source);
      expect(applyClinicalDayCarryover(fresh, ambiguous).beds.R1.clinicalCarryover).toBeUndefined();
    });
    it('resolves a moved crib independently without borrowing adult evidence', () => {
      const source = record();
      source.beds.R1.clinicalCrib = {
        ...source.beds.R1,
        rut: '22222222-2',
        clinicalEpisodeId: 'crib-episode',
        vitalSigns: { ...source.beds.R1.vitalSigns!, heartRate: 120 },
      };
      const destination = buildInitializedDayRecord('2026-10-19', source);
      destination.beds.R2 = { ...destination.beds.R1, bedId: 'R2' };
      delete destination.beds.R1;
      const result = applyClinicalDayCarryover(destination, source);
      expect(result.beds.R2.vitalSigns?.heartRate).toBe(72);
      expect(result.beds.R2.clinicalCrib?.vitalSigns?.heartRate).toBe(120);
    });
    it.each(['2026-10-18', '2026-10-20'])(
      'does not introduce clinical carryover on another day: %s',
      date => {
        const source = record();
        const result = applyClinicalDayCarryover(buildInitializedDayRecord(date, source), source);
        expect(result.beds.R1.vitalSigns).toBeUndefined();
        expect(result.beds.R1.clinicalCarryover).toBeUndefined();
      }
    );
    it('does not silently add clinical fields to the separate single-patient copy path', () => {
      expect(preparePatientForCarryover(record().beds.R1, 'R2').vitalSigns).toBeUndefined();
    });
    it('does not inherit maternal vitals into a crib lacking its own stable identity', () => {
      const source = record();
      source.beds.R1.clinicalCrib = DataFactory.createMockPatient('R1', {
        clinicalEpisodeId: undefined,
        rut: '',
        admissionDate: '2026-10-18',
        vitalSigns: source.beds.R1.vitalSigns,
      });
      const result = applyClinicalDayCarryover(
        buildInitializedDayRecord('2026-10-19', source),
        source
      );
      expect(result.beds.R1.vitalSigns).toBeDefined();
      expect(result.beds.R1.clinicalCrib?.vitalSigns).toBeUndefined();
    });
  });
});

describe('clinicalCribClosureConsistency', () => {
  const makeRecord = (lastUpdated: string): DailyRecord =>
    ({
      date: '2026-02-18',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      activeExtraBeds: [],
      lastUpdated,
    }) satisfies DailyRecord;

  describe('newborn occupancy during maternal closure normalization', () => {
    it('does not restore a departed crib while clearing residual data from the freed maternal bed', () => {
      const record = makeRecord('2026-02-18T10:00:00.000Z');
      const child = DataFactory.createMockPatient('R4', {
        patientName: 'RN sintético',
        rut: '',
        clinicalEpisodeId: 'child-1',
        bedMode: 'Cuna',
      });
      record.beds.R4 = DataFactory.createMockPatient('R4', {
        patientName: '',
        rut: '',
        pathology: 'Residuo de la madre',
        clinicalCrib: child,
      });
      record.discharges = [
        DataFactory.createMockDischarge({
          bedId: 'R4',
          patientName: child.patientName,
          rut: '',
          clinicalEpisodeId: child.clinicalEpisodeId,
          admissionDate: child.admissionDate,
          isNested: true,
        }),
      ];
      const normalized = normalizeMovementBedConsistency(record).record.beds.R4;
      expect(normalized.clinicalCrib).toBeUndefined();
      expect(normalized.pathology).toBe('');
      expect(normalized.hasCompanionCrib).toBe(false);
    });

    it('preserves an unresolved newborn when normalizing its already discharged mother', () => {
      const record = makeRecord('2026-02-18T10:00:00.000Z');
      const crib = DataFactory.createMockPatient('R4', {
        patientName: 'RN de Madre Sintética',
        clinicalEpisodeId: 'child-1',
        rut: '',
        bedMode: 'Cuna',
        handoffNoteNightShift: 'Nota neonatal conservada',
      });
      record.beds.R4 = DataFactory.createMockPatient('R4', {
        patientName: 'Madre Sintética',
        clinicalEpisodeId: 'mother-1',
        clinicalCrib: crib,
      });
      record.discharges = [
        DataFactory.createMockDischarge({
          bedId: 'R4',
          patientName: 'Madre Sintética',
          rut: record.beds.R4.rut,
          admissionDate: record.beds.R4.admissionDate,
          clinicalEpisodeId: 'mother-1',
        }),
      ];
      const normalized = normalizeMovementBedConsistency(record).record;
      expect(normalized.beds.R4.patientName).toBe('');
      expect(normalized.beds.R4.clinicalCrib).toEqual(crib);
      const closed = normalizeMovementBedConsistency({
        ...record,
        discharges: [
          ...record.discharges,
          DataFactory.createMockDischarge({
            bedId: 'R4',
            patientName: crib.patientName,
            rut: '',
            admissionDate: crib.admissionDate,
            clinicalEpisodeId: 'child-1',
            isNested: true,
          }),
        ],
      }).record;
      expect(closed.beds.R4.clinicalCrib).toBeUndefined();
    });
  });
});
