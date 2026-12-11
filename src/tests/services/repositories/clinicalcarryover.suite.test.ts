import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { applyClinicalDayCarryover } from '@/services/repositories/clinicalDayCarryover';
import { normalizeMovementBedConsistency } from '@/services/repositories/clinicalMovementBedConsistencyPolicy';
import {
  buildConflictAuditSummary,
  buildConflictAutoMergeAuditDetails,
} from '@/services/repositories/conflictResolutionAuditSummary';
import { resolveDailyRecordConflictWithTrace } from '@/services/repositories/conflictResolutionMatrix';
import { preparePatientForCarryover } from '@/services/repositories/dailyRecordClinicalDomainService';
import { buildInitializedDayRecord } from '@/services/repositories/dailyRecordInitializationSupport';
import { asStoredDailyRecordShape, DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { PatientStatus, Specialty } from '@/types/domain/patientClassification';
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

describe('clinicalCensusFieldConflictPolicy', () => {
  const makeRecord = (date: string, lastUpdated: string): DailyRecord =>
    ({
      date,
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated,
      nurses: [],
      activeExtraBeds: [],
    }) satisfies DailyRecord;

  describe('clinical census field conflict policy', () => {
    it('prioritizes Firebase census fields over stale local diagnosis and specialty', () => {
      const remote = makeRecord('2026-02-18', '2026-02-18T10:00:00.000Z');
      remote.beds = {
        R1: asStoredDailyRecordShape<DailyRecord['beds'][string]>({
          bedId: 'R1',
          clinicalEpisodeId: 'ep_same-patient-r1',
          patientName: 'Paciente Censo Remoto',
          rut: '11.111.111-1',
          documentType: 'RUT',
          age: '67a',
          biologicalSex: 'Femenino',
          insurance: 'Fonasa',
          pathology: 'Neumonia adquirida en la comunidad',
          cie10Code: 'J18.9',
          cie10Description: 'Neumonia, no especificada',
          diagnosisComments: 'CURB-65 elevado',
          specialty: Specialty.MEDICINA,
          secondarySpecialty: Specialty.CIRUGIA,
          status: 'Estable',
          ginecobstetriciaType: 'Obstétrica',
          deliveryRoute: 'Cesárea',
          deliveryDate: '2026-02-17',
          deliveryCesareanLabor: 'Trabajo de parto',
          isUPC: true,
          upcChecklist: {
            uciCriteria: ['uci_vmi'],
            utiCriteria: [],
            classification: 'UPC_UCI',
            evaluatedAt: '2026-02-18T10:00:00.000Z',
          },
          handoffNote: 'Nota localizable no censal remota',
        }),
      };

      const local = makeRecord('2026-02-18', '2026-02-18T09:55:00.000Z');
      local.beds = {
        R1: {
          ...createEmptyPatient('R1'),
          clinicalEpisodeId: 'ep_same-patient-r1',
          patientName: 'Paciente Censo Local Cache',
          rut: '22.222.222-2',
          documentType: 'Pasaporte',
          age: '66a',
          biologicalSex: 'Masculino',
          insurance: 'Isapre',
          pathology: 'Diagnostico cache antiguo',
          cie10Code: 'A09',
          cie10Description: 'Gastroenteritis cache',
          diagnosisComments: 'Comentario cache antiguo',
          specialty: Specialty.PEDIATRIA,
          secondarySpecialty: '',
          status: PatientStatus.GRAVE,
          ginecobstetriciaType: undefined,
          deliveryRoute: undefined,
          deliveryDate: undefined,
          deliveryCesareanLabor: undefined,
          isUPC: false,
          upcChecklist: {
            uciCriteria: [],
            utiCriteria: [],
            classification: null,
            evaluatedAt: '2026-02-18T09:00:00.000Z',
          },
          handoffNote: 'Nota local de turno debe preservarse',
        },
      };

      const result = resolveDailyRecordConflictWithTrace(remote, local, { changedPaths: ['*'] });

      expect(result.record.beds.R1.patientName).toBe('Paciente Censo Remoto');
      expect(result.record.beds.R1.rut).toBe('11.111.111-1');
      expect(result.record.beds.R1.documentType).toBe('RUT');
      expect(result.record.beds.R1.age).toBe('67a');
      expect(result.record.beds.R1.biologicalSex).toBe('Femenino');
      expect(result.record.beds.R1.insurance).toBe('Fonasa');
      expect(result.record.beds.R1.pathology).toBe('Neumonia adquirida en la comunidad');
      expect(result.record.beds.R1.cie10Code).toBe('J18.9');
      expect(result.record.beds.R1.cie10Description).toBe('Neumonia, no especificada');
      expect(result.record.beds.R1.diagnosisComments).toBe('CURB-65 elevado');
      expect(result.record.beds.R1.specialty).toBe(Specialty.MEDICINA);
      expect(result.record.beds.R1.secondarySpecialty).toBe(Specialty.CIRUGIA);
      expect(result.record.beds.R1.status).toBe('Estable');
      expect(result.record.beds.R1.ginecobstetriciaType).toBe('Obstétrica');
      expect(result.record.beds.R1.deliveryRoute).toBe('Cesárea');
      expect(result.record.beds.R1.deliveryDate).toBe('2026-02-17');
      expect(result.record.beds.R1.isUPC).toBe(true);
      expect(result.record.beds.R1.upcChecklist).toMatchObject({
        classification: 'UPC_UCI',
        uciCriteria: ['uci_vmi'],
      });
      expect(result.record.beds.R1.handoffNote).toBe('Nota local de turno debe preservarse');
      expect(result.trace.entries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path: 'beds.R1.pathology',
            winner: 'remote',
            reason: 'clinical_census_remote_priority',
          }),
          expect.objectContaining({
            path: 'beds.R1.handoffNote',
            winner: 'local',
            reason: 'handoff_local_priority',
          }),
        ])
      );
    });

    it('keeps local narrative notes without letting a newer local snapshot override remote canonical census fields', () => {
      const remote = makeRecord('2026-02-18', '2026-02-18T10:00:00.000Z');
      remote.beds = {
        R1: {
          ...createEmptyPatient('R1'),
          clinicalEpisodeId: 'ep_same-patient-r1',
          patientName: 'Paciente Remoto',
          rut: '11.111.111-1',
          pathology: 'Diagnostico Firebase vigente',
          specialty: Specialty.MEDICINA,
          handoffNote: 'Nota remota antigua',
        },
      };

      const local = makeRecord('2026-02-18', '2026-02-18T10:05:00.000Z');
      local.beds = {
        R1: {
          ...createEmptyPatient('R1'),
          clinicalEpisodeId: 'ep_same-patient-r1',
          patientName: 'Paciente Local Cache',
          rut: '22.222.222-2',
          pathology: 'Diagnostico local stale',
          specialty: Specialty.PEDIATRIA,
          handoffNote: 'Nota local nueva aun pendiente de sincronizar',
        },
      };

      const result = resolveDailyRecordConflictWithTrace(remote, local, { changedPaths: ['*'] });

      expect(result.record.beds.R1.patientName).toBe('Paciente Remoto');
      expect(result.record.beds.R1.rut).toBe('11.111.111-1');
      expect(result.record.beds.R1.pathology).toBe('Diagnostico Firebase vigente');
      expect(result.record.beds.R1.specialty).toBe(Specialty.MEDICINA);
      expect(result.record.beds.R1.handoffNote).toBe(
        'Nota local nueva aun pendiente de sincronizar'
      );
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

describe('conflictResolutionAuditSummary', () => {
  describe('conflictResolutionAuditSummary', () => {
    it('builds strategy/winner/reason breakdown for trace entries', () => {
      const summary = buildConflictAuditSummary(['beds.R1.pathology'], '2026-03-v3', [
        {
          path: 'beds.R1.pathology',
          strategy: 'scalar_policy',
          winner: 'local',
          reason: 'clinical_local_priority',
        },
        {
          path: 'beds.R1.location',
          strategy: 'scalar_policy',
          winner: 'remote',
          reason: 'admin_remote_priority',
        },
      ]);

      expect(summary.policyVersion).toBe('2026-03-v3');
      expect(summary.impactedContexts).toEqual(['clinical']);
      expect(summary.entryCount).toBe(2);
      expect(summary.strategyBreakdown.scalar_policy).toBe(2);
      expect(summary.winnerBreakdown.local).toBe(1);
      expect(summary.winnerBreakdown.remote).toBe(1);
      expect(summary.reasonBreakdown.clinical_local_priority).toBe(1);
      expect(summary.reasonBreakdown.admin_remote_priority).toBe(1);
      expect(summary.sampleDecisions).toEqual([
        {
          path: 'beds.R1.pathology',
          strategy: 'scalar_policy',
          winner: 'local',
          reason: 'clinical_local_priority',
        },
        {
          path: 'beds.R1.location',
          strategy: 'scalar_policy',
          winner: 'remote',
          reason: 'admin_remote_priority',
        },
      ]);
      expect(summary.assessment.riskLevel).toBe('low');
      expect(summary.assessment.reviewRecommended).toBe(false);
    });

    it('flags wildcard merges that preserve remote-protected paths for review', () => {
      const summary = buildConflictAuditSummary(['*'], '2026-03-v3', [
        {
          path: 'beds.R1.pathology',
          strategy: 'scalar_policy',
          winner: 'local',
          reason: 'clinical_local_priority',
        },
        {
          path: 'beds.R1.location',
          strategy: 'scalar_policy',
          winner: 'remote',
          reason: 'admin_remote_priority',
        },
      ]);

      expect(summary.assessment.riskLevel).toBe('high');
      expect(summary.impactedContexts).toEqual([
        'clinical',
        'staffing',
        'movements',
        'handoff',
        'metadata',
      ]);
      expect(summary.assessment.reviewRecommended).toBe(true);
      expect(summary.assessment.reviewReasons).toContain('remote_protected_fields_preserved');
      expect(summary.assessment.reviewReasons).toContain(
        'wildcard_merge_with_remote_protected_fields'
      );
      expect(summary.assessment.remoteProtectedPaths).toContain('beds.R1.location');
    });

    it('tracks staffing and metadata contexts explicitly in audit summaries', () => {
      const summary = buildConflictAuditSummary(['nursesDayShift', 'schemaVersion'], '2026-03-v3', [
        {
          path: 'nursesDayShift',
          strategy: 'merge_unique_primitive_array',
          winner: 'merged',
          reason: 'staffing_union_prefer_local_order',
        },
        {
          path: 'schemaVersion',
          strategy: 'scalar_policy',
          winner: 'remote',
          reason: 'metadata_remote_priority',
        },
      ]);

      expect(summary.impactedContexts).toEqual(['staffing', 'metadata']);
      expect(summary.assessment.remoteProtectedPaths).toContain('schemaVersion');
    });

    it('builds conflict auto-merge audit details with recovery evidence', () => {
      const details = buildConflictAutoMergeAuditDetails({
        changedPaths: ['discharges'],
        policyVersion: '2026-03-v3',
        traceEntries: [
          {
            path: 'discharges',
            strategy: 'merge_array_by_id',
            winner: 'merged',
            reason: 'remote_snapshot_priority_preserve_local_movements',
          },
        ],
        conflictId: 'c_2026-07-01_remote_local',
        snapshotRecovery: {
          status: 'saved',
          snapshotIds: ['cid__remote_premerge', 'cid__incoming_premerge'],
          origins: ['remote_premerge', 'incoming_premerge'],
          ttlMs: 172800000,
        },
        syncContract: {
          mutationId: 'mutation-visible-123',
          clientId: 'client-real-browser-id',
          tabId: 'tab-real-browser-id',
          changedPaths: ['discharges'],
        },
      });

      expect(details).toMatchObject({
        conflictId: 'c_2026-07-01_remote_local',
        changedPaths: ['discharges'],
        entryCount: 1,
        sampleDecisions: [
          expect.objectContaining({
            path: 'discharges',
            winner: 'merged',
          }),
        ],
        snapshotRecovery: expect.objectContaining({
          status: 'saved',
          snapshotIds: ['cid__remote_premerge', 'cid__incoming_premerge'],
        }),
        conflictResolutionSummary: expect.objectContaining({
          truthSource: 'authority_intent_invariants',
          lastWriteWins: false,
          mergedPaths: ['discharges'],
          blockedPaths: [],
          invariantChecks: expect.arrayContaining([
            'movement_visible_after_merge',
            'no_duplicate_active_patient',
            'movement_tombstone_not_revived',
          ]),
          mutation: expect.objectContaining({
            mutationId: 'mutation-visible-123',
            clientId: expect.stringMatching(/^anon_/),
            tabId: expect.stringMatching(/^anon_/),
          }),
        }),
      });
      expect(JSON.stringify(details.conflictResolutionSummary)).not.toContain(
        'client-real-browser-id'
      );
      expect(JSON.stringify(details.conflictResolutionSummary)).not.toContain(
        'tab-real-browser-id'
      );
    });
  });
});
