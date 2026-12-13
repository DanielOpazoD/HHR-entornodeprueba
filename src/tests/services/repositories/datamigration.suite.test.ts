import { hasSamePatientEpisodeIdentity } from '@/domain/clinical-episode/patientEpisodeIdentityPolicy';
import {
  createBulkUpsertPatientsCommand,
  createUpsertPatientCommand,
  normalizeMasterPatientRut,
  normalizePatientSearchTerm,
  sanitizePatientQueryLimit,
} from '@/services/repositories/contracts/patientMasterContracts';
import { findPatientErasures } from '@/services/repositories/dailyRecordErasureGuard';
import {
  consumeRecentMigrationReport,
  migrateLegacyData,
  migrateLegacyDataWithReport,
} from '@/services/repositories/dataMigration';
import { isSameEpisodeForExplicitCensusPatch } from '@/services/repositories/explicitLocalCensusPatchPolicy';
import { CLINICAL_AUTHORITY_BED_FIELDS } from '@/services/storage/dailyRecordAuthorityContract';
import { buildInvariantRepairReviewContext } from '@/services/repositories/invariantRepairReviewContext';
import { asStoredDailyRecordShape, DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import type { MasterPatient } from '@/types/domain/patientMaster';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

describe('dataMigration', () => {
  type LegacyDailyRecord = DailyRecord & {
    nurseName?: string;
    tens?: string[];
  };

  describe('Data Migration Service - Staff Fields', () => {
    const mockDate = '2025-01-01';
    const createBaseRecord = (overrides: Partial<LegacyDailyRecord>): LegacyDailyRecord =>
      ({
        ...DataFactory.createMockDailyRecord(mockDate),
        ...overrides,
      }) as LegacyDailyRecord;

    it('should migrate legacy nurses array to nursesDayShift', () => {
      const legacyRecord = createBaseRecord({
        nurses: ['Nurse A', 'Nurse B'],
        beds: {},
      });

      const migrated = migrateLegacyData(legacyRecord, mockDate);

      expect(migrated.nursesDayShift).toEqual(['Nurse A', 'Nurse B']);
      expect(migrated.nurses).toEqual(['Nurse A', 'Nurse B']);
    });

    it('should migrate legacy nurseName to first element of nursesDayShift', () => {
      const legacyRecord = createBaseRecord({
        nurseName: 'Nurse Single',
        beds: {},
      });

      const migrated = migrateLegacyData(legacyRecord, mockDate);

      expect(migrated.nursesDayShift?.[0]).toBe('Nurse Single');
      expect(migrated.nurses?.[0]).toBe('Nurse Single');
    });

    it('should migrate legacy tens array to tensDayShift', () => {
      const legacyRecord = createBaseRecord({
        tens: ['TENS 1', 'TENS 2'],
        beds: {},
      });

      const migrated = migrateLegacyData(legacyRecord, mockDate);

      expect(migrated.tensDayShift).toEqual(['TENS 1', 'TENS 2', '']);
    });

    it('should not overwrite existing nursesDayShift with legacy data', () => {
      const record = createBaseRecord({
        nurses: ['Old Nurse'],
        nursesDayShift: ['New Nurse', 'Second Nurse'],
        beds: {},
      });

      const migrated = migrateLegacyData(record, mockDate);

      expect(migrated.nursesDayShift).toEqual(['New Nurse', 'Second Nurse']);
    });

    it('should handle empty/missing staff fields gracefully', () => {
      const record = createBaseRecord({
        beds: {},
      });

      const migrated = migrateLegacyData(record, mockDate);

      expect(migrated.nursesDayShift).toEqual(['', '']);
      expect(migrated.nursesNightShift).toEqual(['', '']);
      expect(migrated.tensDayShift).toEqual([]);
      expect(migrated.tensNightShift).toEqual([]);
    });

    it('should normalize sparse legacy records to the current schema floor', () => {
      const record = createBaseRecord({
        beds: {
          R1: {
            ...DataFactory.createMockPatient('R1'),
            patientName: 'Paciente Legacy',
          },
        },
        schemaVersion: 0,
      });

      const migrated = migrateLegacyData(record, mockDate);

      expect(migrated.schemaVersion).toBe(1);
      expect(migrated.beds.R1.patientName).toBe('Paciente Legacy');
      expect(Object.keys(migrated.beds).length).toBeGreaterThan(1);
    });

    it('reconciles mismatched split name fields when the source is legacy bridge data', () => {
      const record = createBaseRecord({
        beds: {
          R1: {
            ...DataFactory.createMockPatient('R1'),
            patientName: 'Paciente Nuevo Real',
            firstName: 'Paciente',
            lastName: 'Antiguo',
            secondLastName: 'Persistente',
          },
        },
        schemaVersion: 0,
      });

      const migrated = migrateLegacyData(record, mockDate);

      expect(migrated.beds.R1.patientName).toBe('Paciente Nuevo Real');
      expect(migrated.beds.R1.firstName).toBe('Paciente');
      expect(migrated.beds.R1.lastName).toBe('Nuevo');
      expect(migrated.beds.R1.secondLastName).toBe('Real');
    });

    it('reconciles legacy identity metadata before the record reaches the runtime', () => {
      const record = createBaseRecord({
        beds: {
          R1: {
            ...DataFactory.createMockPatient('R1'),
            patientName: 'Paciente Pasaporte',
            rut: 'AB1234567',
            documentType: 'RUT',
            identityStatus: 'provisional',
          },
          R2: {
            ...DataFactory.createMockPatient('R2'),
            patientName: 'Paciente Sin Documento',
            rut: 'null',
            documentType: 'Pasaporte',
            identityStatus: 'official',
          },
        },
        schemaVersion: 0,
      });

      const migrated = migrateLegacyDataWithReport(record, mockDate);

      expect(migrated.record.beds.R1.documentType).toBe('Pasaporte');
      expect(migrated.record.beds.R1.identityStatus).toBe('official');
      expect(migrated.record.beds.R2.rut).toBe('');
      expect(migrated.record.beds.R2.identityStatus).toBe('provisional');
      expect(migrated.recoveredIssues).toEqual(
        expect.arrayContaining([
          'document_type_reconciled:R1',
          'identity_status_reconciled:R1',
          'identity_value_normalized:R2',
          'identity_status_reconciled:R2',
        ])
      );
    });

    it('should report the legacy compatibility rules that were applied', () => {
      const record = createBaseRecord({
        nurseName: 'Nurse Legacy',
        tens: ['TENS 1'],
        beds: {
          R1: {
            ...DataFactory.createMockPatient('R1'),
            patientName: 'Paciente Legacy',
          },
        },
        schemaVersion: 0,
      });

      const migrated = migrateLegacyDataWithReport(record, mockDate);

      expect(migrated.record.schemaVersion).toBe(1);
      expect(migrated.appliedRules).toContain('schema_defaults_applied');
      expect(migrated.appliedRules).toContain('record_invariants_normalized');
      expect(migrated.appliedRules).toContain('legacy_single_nurse_promoted');
      expect(migrated.appliedRules).toContain('legacy_tens_promoted_to_day_shift');
      expect(migrated.appliedRules).toContain('schema_version_floor_enforced');
      expect(migrated.compatibilityIntensity).toBe('legacy_schema_bridge');
      expect(migrated.compatibilityDisposition).toBe('legacy_bridge');
      expect(migrated.schemaPlan.appliedSteps).toContain('v0->v1');
    });

    it('classifies normalized current records as normalized_only compatibility', () => {
      const record = createBaseRecord({
        beds: {},
        schemaVersion: 1,
      });

      const migrated = migrateLegacyDataWithReport(record, mockDate);

      expect(migrated.compatibilityIntensity).toBe('normalized_only');
      expect(migrated.compatibilityDisposition).toBe('current');
    });

    it('reports null normalization and patient fallback when legacy records are malformed', () => {
      const record = createBaseRecord({
        beds: {
          R1: asStoredDailyRecordShape<DailyRecord['beds'][string]>({
            patientName: 'Paciente Legacy',
            status: 'ESTADO_INVALIDO',
            clinicalEvents: [null],
          }),
        },
        discharges: asStoredDailyRecordShape<DailyRecord['discharges']>([null]),
        schemaVersion: 1,
      });

      const migrated = migrateLegacyDataWithReport(record, mockDate);

      expect(migrated.appliedRules).toContain('legacy_nulls_normalized');
      expect(migrated.appliedRules).toContain('salvage_patient_fallback_applied');
      expect(migrated.record.beds.R1.patientName).toBe('Paciente Legacy');
      expect(migrated.compatibilityIntensity).toBe('normalized_only');
    });

    it('hands off the migration report once for the exact freshly migrated record instance', () => {
      const raw = createBaseRecord({ beds: {}, schemaVersion: 1 });
      const migrated = migrateLegacyData(raw, mockDate);

      // Date mismatch must never consume the report.
      expect(consumeRecentMigrationReport(migrated, '2025-01-02')).toBeNull();

      // First matching consumption returns the exact report.
      const report = consumeRecentMigrationReport(migrated, mockDate);
      expect(report?.record).toBe(migrated);
      expect(report?.appliedRules).toContain('schema_defaults_applied');

      // One-shot: a second consumption returns null so subsequent callers re-validate cleanly.
      expect(consumeRecentMigrationReport(migrated, mockDate)).toBeNull();
    });
  });
});

describe('explicitLocalCensusPatchPolicy', () => {
  type Patient = DailyRecord['beds'][string];

  const patient = (overrides: Partial<Patient>): Patient =>
    ({
      bedId: 'R1',
      patientName: 'Paciente Test',
      rut: '11.111.111-1',
      admissionDate: '2026-02-18',
      admissionTime: '08:00',
      ...overrides,
    }) as Patient;

  describe('explicitLocalCensusPatchPolicy', () => {
    it('keeps the explicit and pending clinical census field lists aligned', () => {
      const expectedClinicalFields = [
        'pathology',
        'diagnosisManualOverride',
        'diagnosisManualOverrideBase',
        'diagnosisComments',
        'snomedCode',
        'cie10Code',
        'cie10Description',
        'specialty',
        'secondarySpecialty',
        'status',
        'ginecobstetriciaType',
        'deliveryRoute',
        'deliveryDate',
        'deliveryCesareanLabor',
        'isUPC',
        'upcChecklist',
        'surgicalComplication',
      ];

      expect([...CLINICAL_AUTHORITY_BED_FIELDS].sort()).toEqual([...expectedClinicalFields].sort());
    });

    it('matches the same persisted clinical episode id', () => {
      expect(
        isSameEpisodeForExplicitCensusPatch(
          patient({ clinicalEpisodeId: 'episode-r1' }),
          patient({ clinicalEpisodeId: ' episode-r1 ' })
        )
      ).toBe(true);
    });

    it('falls back to the episode tuple when only one side has a clinical episode id', () => {
      expect(
        isSameEpisodeForExplicitCensusPatch(
          patient({ clinicalEpisodeId: 'ep_episode-r1' }),
          patient({ clinicalEpisodeId: undefined })
        )
      ).toBe(true);
    });

    it('falls back to the episode tuple when a canonical id meets a deterministic legacy id', () => {
      expect(
        isSameEpisodeForExplicitCensusPatch(
          patient({ clinicalEpisodeId: 'ep_remote-canonical' }),
          patient({ clinicalEpisodeId: 'legacy_ep_localhash' })
        )
      ).toBe(true);
    });

    it('does not treat a shared legacy identifier as proof of the same admission', () => {
      expect(
        isSameEpisodeForExplicitCensusPatch(
          patient({ clinicalEpisodeId: 'legacy_ep_old', admissionTime: '08:00' }),
          patient({ clinicalEpisodeId: 'legacy_ep_old', admissionTime: '17:00' })
        )
      ).toBe(false);
    });

    it('rejects different persisted canonical episode ids before tuple fallback', () => {
      expect(
        isSameEpisodeForExplicitCensusPatch(
          patient({ clinicalEpisodeId: 'ep_remote-canonical' }),
          patient({ clinicalEpisodeId: 'ep_local-canonical' })
        )
      ).toBe(false);
    });

    it('rejects a one-sided clinical episode id when the fallback tuple belongs to another same-day admission', () => {
      expect(
        isSameEpisodeForExplicitCensusPatch(
          patient({ clinicalEpisodeId: 'ep_episode-r1', admissionTime: '15:30' }),
          patient({ clinicalEpisodeId: undefined, admissionTime: '08:00' })
        )
      ).toBe(false);
    });

    it('matches legacy episodes by rut, admission date and admission time', () => {
      expect(
        isSameEpisodeForExplicitCensusPatch(
          patient({ clinicalEpisodeId: undefined }),
          patient({ clinicalEpisodeId: undefined })
        )
      ).toBe(true);
    });

    it('rejects same-rut same-day re-admissions with different admission time', () => {
      expect(
        isSameEpisodeForExplicitCensusPatch(
          patient({ clinicalEpisodeId: undefined, admissionTime: '15:30' }),
          patient({ clinicalEpisodeId: undefined, admissionTime: '08:00' })
        )
      ).toBe(false);
    });

    it('rejects different accredited numeric Rayen episode ids before tuple fallback', () => {
      expect(
        isSameEpisodeForExplicitCensusPatch(
          patient({ clinicalEpisodeId: '141180' }),
          patient({ clinicalEpisodeId: '141181' })
        )
      ).toBe(false);
    });

    it('matches RUT formatting variants while separating Pasaporte from RUT documents', () => {
      expect(
        isSameEpisodeForExplicitCensusPatch(
          patient({ clinicalEpisodeId: undefined, rut: '11.111.111-1' }),
          patient({ clinicalEpisodeId: undefined, rut: '11111111-1' })
        )
      ).toBe(true);
      expect(
        isSameEpisodeForExplicitCensusPatch(
          patient({ clinicalEpisodeId: undefined, rut: '11111111', documentType: 'Pasaporte' }),
          patient({ clinicalEpisodeId: undefined, rut: '11.111.11-1', documentType: 'RUT' })
        )
      ).toBe(false);
    });

    it('uses name and admission anchor only when rut is unavailable on both sides', () => {
      expect(
        isSameEpisodeForExplicitCensusPatch(
          patient({ clinicalEpisodeId: undefined, rut: '', patientName: 'Paciente Sin Rut' }),
          patient({ clinicalEpisodeId: undefined, rut: '', patientName: ' paciente sin rut ' })
        )
      ).toBe(true);
    });
  });
});

describe('invariantRepairReviewContext', () => {
  describe('invariantRepairReviewContext', () => {
    it('marks broad clinical invariant repairs as high risk and reviewable', () => {
      const repairPaths = Array.from({ length: 11 }, (_, index) => `beds.R${index + 1}`);

      const context = buildInvariantRepairReviewContext({
        date: '2026-04-19',
        operation: 'updatePartial',
        repairPaths,
        touchedPaths: ['beds.R1.patientName'],
      });

      expect(context).toMatchObject({
        date: '2026-04-19',
        operation: 'updatePartial',
        patches: repairPaths,
        repairPaths,
        touchedPaths: ['beds.R1.patientName'],
        impactedContexts: ['clinical'],
        assessment: {
          riskLevel: 'high',
          reviewRecommended: true,
          reviewReasons: [
            'clinical_invariant_repair',
            'clinical_patch_with_structural_repair',
            'broad_invariant_repair',
          ],
          runbookActions: ['Validar que el merge preserve camas y pacientes antes de reintentar.'],
        },
      });
    });

    it('keeps metadata-only repairs low risk without review pressure', () => {
      const context = buildInvariantRepairReviewContext({
        date: '2026-04-19',
        operation: 'save',
        repairPaths: ['schemaVersion'],
        touchedPaths: ['*'],
      });

      expect(context.assessment).toMatchObject({
        riskLevel: 'low',
        reviewRecommended: false,
        reviewReasons: [],
      });
      expect(context.impactedContexts).toEqual(['metadata']);
    });
  });
});

describe('patientIdentityGuardComposition', () => {
  // One synthetic pair of occupants, judged by the three identity comparators a single write can
  // meet: the erasure guard's relocation exemption (client and server mirror), the canonical
  // episode comparator behind the admission-date policy, and the stale-edit merge comparator.
  // They are intentionally not equivalent; this pins where they diverge.
  const require = createRequire(import.meta.url);
  const { findPatientErasures: serverFindPatientErasures } =
    require('../../../../functions/lib/generated/sharedDailyRecordContracts.cjs') as {
      findPatientErasures: typeof findPatientErasures;
    };

  type ErasureVerdict = 'relocated' | 'erased';

  interface IdentityCase {
    name: string;
    /** Remote occupant of the bed the incoming record leaves empty without a movement. */
    vacated: Partial<PatientData>;
    /** The only occupant of the incoming record, in another bed. */
    present: Partial<PatientData>;
    erasureGuard: ErasureVerdict;
    canonicalEpisode: boolean;
    explicitCensusPatch: boolean;
  }

  const occupant = (bedId: string, fields: Partial<PatientData>): PatientData =>
    ({
      bedId,
      patientName: 'Paciente Sintetico',
      admissionDate: '2026-07-01',
      admissionTime: '10:00',
      ...fields,
    }) as PatientData;

  const record = (beds: Record<string, PatientData>): DailyRecord =>
    DataFactory.createMockDailyRecord('2026-07-03', {
      beds,
      discharges: [],
      transfers: [],
      cma: [],
    });

  const erasureVerdict = (vacated: PatientData, present: PatientData): ErasureVerdict => {
    const remote = record({ R1: vacated });
    const local = record({ R2: present });
    const client = findPatientErasures(remote, local);
    expect(serverFindPatientErasures(remote, local)).toEqual(client);
    return client.length === 0 ? 'relocated' : 'erased';
  };

  const cases: IdentityCase[] = [
    {
      name: 'same canonical episode moved to another bed',
      vacated: { rut: '22.222.222-2', clinicalEpisodeId: 'ep_mismo' },
      present: { rut: '22222222-2', clinicalEpisodeId: 'ep_mismo' },
      erasureGuard: 'relocated',
      canonicalEpisode: true,
      explicitCensusPatch: true,
    },
    {
      name: 'legacy id rewritten to a canonical id while the patient moves',
      vacated: { rut: '22.222.222-2', clinicalEpisodeId: 'legacy_ep_abc123' },
      present: { rut: '22.222.222-2', clinicalEpisodeId: 'ep_hidratado' },
      erasureGuard: 'relocated',
      canonicalEpisode: false,
      explicitCensusPatch: true,
    },
    {
      name: 'newborn sharing the mother document',
      vacated: {
        patientName: 'RN Sintetico',
        rut: '33.333.333-3',
        clinicalEpisodeId: 'ep_rn',
        admissionDate: '2026-07-02',
        admissionTime: '04:10',
      },
      present: {
        patientName: 'Madre Sintetica',
        rut: '33.333.333-3',
        clinicalEpisodeId: 'ep_madre',
      },
      erasureGuard: 'erased',
      canonicalEpisode: false,
      explicitCensusPatch: false,
    },
    {
      name: 'shared document without episode ids',
      vacated: { patientName: 'RN Sintetico', rut: '33.333.333-3', admissionDate: '2026-07-02' },
      present: { patientName: 'Madre Sintetica', rut: '33.333.333-3' },
      erasureGuard: 'erased',
      canonicalEpisode: false,
      explicitCensusPatch: false,
    },
    {
      name: 'passport and RUT with the same digits',
      vacated: { patientName: 'Paciente Pasaporte', rut: 'AB1234567', clinicalEpisodeId: 'ep_pas' },
      present: { patientName: 'Paciente RUT', rut: '123.456-7', clinicalEpisodeId: 'ep_rut' },
      erasureGuard: 'erased',
      canonicalEpisode: false,
      explicitCensusPatch: false,
    },
    {
      name: 'two passports differing only in their letter prefix',
      vacated: { patientName: 'Pasaporte Uno', rut: 'AB123456', clinicalEpisodeId: 'ep_uno' },
      present: { patientName: 'Pasaporte Dos', rut: 'CD123456', clinicalEpisodeId: 'ep_dos' },
      erasureGuard: 'erased',
      canonicalEpisode: false,
      explicitCensusPatch: false,
    },
    {
      name: 'readmission with the same document and a new episode',
      vacated: {
        rut: '22.222.222-2',
        clinicalEpisodeId: 'ep_anterior',
        admissionDate: '2026-06-20',
      },
      present: { rut: '22.222.222-2', clinicalEpisodeId: 'ep_reingreso' },
      erasureGuard: 'erased',
      canonicalEpisode: false,
      explicitCensusPatch: false,
    },
    {
      name: 'different patients with different documents',
      vacated: { patientName: 'Paciente Uno', rut: '22.222.222-2', clinicalEpisodeId: 'ep_uno' },
      present: { patientName: 'Paciente Dos', rut: '44.444.444-4', clinicalEpisodeId: 'ep_dos' },
      erasureGuard: 'erased',
      canonicalEpisode: false,
      explicitCensusPatch: false,
    },
  ];

  describe('patient identity across write guards', () => {
    it.each(cases)('$name', testCase => {
      const vacated = occupant('R1', testCase.vacated);
      const present = occupant('R2', testCase.present);

      expect({
        erasureGuard: erasureVerdict(vacated, present),
        canonicalEpisode: hasSamePatientEpisodeIdentity(vacated, present),
        explicitCensusPatch: isSameEpisodeForExplicitCensusPatch(vacated, present),
      }).toEqual({
        erasureGuard: testCase.erasureGuard,
        canonicalEpisode: testCase.canonicalEpisode,
        explicitCensusPatch: testCase.explicitCensusPatch,
      });
    });

    it('still blocks a dropped newborn whose own document differs from the mother', () => {
      const newborn = occupant('R1', {
        patientName: 'RN Sintetico',
        rut: '55.555.555-5',
        clinicalEpisodeId: 'ep_rn',
      });
      const mother = occupant('R1', { patientName: 'Madre Sintetica', rut: '33.333.333-3' });
      const remote = record({ R1: { ...mother, clinicalCrib: newborn } });
      const local = record({ R1: mother });

      expect(findPatientErasures(remote, local)).toEqual([
        { bedId: 'R1 (cuna RN)', remotePatientName: 'RN Sintetico' },
      ]);
      expect(serverFindPatientErasures(remote, local)).toEqual(findPatientErasures(remote, local));
    });
  });
});

describe('patientMasterContracts', () => {
  const buildPatient = (rut: string, fullName: string): MasterPatient => ({
    rut,
    fullName,
    createdAt: 1,
    updatedAt: 1,
  });

  describe('patientMasterContracts', () => {
    it('normalizes valid RUT', () => {
      expect(normalizeMasterPatientRut('12345678-5')).toBe('12.345.678-5');
    });

    it('returns null for invalid RUT and passport identifiers', () => {
      expect(normalizeMasterPatientRut('invalid')).toBeNull();
      expect(normalizeMasterPatientRut('C6XXXVHG5')).toBeNull();
    });

    it('sanitizes query limit within allowed range', () => {
      expect(sanitizePatientQueryLimit(0)).toBe(20);
      expect(sanitizePatientQueryLimit(5000)).toBe(1000);
      expect(sanitizePatientQueryLimit(50)).toBe(50);
    });

    it('builds upsert command only for valid RUT', () => {
      expect(createUpsertPatientCommand({ rut: '12345678-5' })).toEqual({
        rut: '12.345.678-5',
      });
      expect(createUpsertPatientCommand({ rut: 'invalid' })).toBeNull();
    });

    it('filters invalid patients during bulk command build', () => {
      const result = createBulkUpsertPatientsCommand([
        buildPatient('12345678-5', 'Paciente A'),
        buildPatient('invalid', 'Paciente B'),
      ]);
      expect(result).toHaveLength(1);
      expect(result[0].rut).toBe('12.345.678-5');
    });

    it('normalizes search term to title case after trimming', () => {
      expect(normalizePatientSearchTerm('  ana  ')).toBe('Ana');
    });
  });
});
