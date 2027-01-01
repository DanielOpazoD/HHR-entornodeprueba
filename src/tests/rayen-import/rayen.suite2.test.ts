import { resolveExtensionPath } from './extensionSourcePath';
import { ensureDailyRecordClinicalEpisodeIds } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import {
  RAYEN_EXTENSION_PASSIVE_HEALTH_TIMEOUT_MS,
  RAYEN_EXTENSION_SYNC_HEALTH_TIMEOUT_MS,
} from '@/features/rayen-import/bridge/extensionHealthBridge';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import type { RayenEncounter } from '@/features/rayen-import/contracts/rayenSnapshot';
import {
  applyCensusImportDiff,
  buildDischarge,
} from '@/features/rayen-import/domain/applyCensusImportDiff';
import { shouldPreservePostImportFlow } from '@/features/rayen-import/domain/rayenPreviewClosePolicy';
import { buildRayenStructuralPersistenceBase } from '@/features/rayen-import/workflow/rayenStructuralPersistenceBase';
import {
  RAYEN_EXTENSION_HEALTH_LEASE_MS,
  RAYEN_EXTENSION_HEALTH_RECOVERY_BASE_DELAY_MS,
  RAYEN_EXTENSION_HEALTH_RECOVERY_MAX_DELAY_MS,
} from '@/features/rayen-import/hooks/useRayenExtensionHealth';
import { planRayenCensusImport } from '@/features/rayen-import/importRayenCensusUseCase';
import { rayenToPatientData } from '@/features/rayen-import/mapping/rayenToPatientData';
import {
  DEFAULT_RAYEN_IMPORT_MODE,
  DEFAULT_RAYEN_IMPORT_POLICY,
  normalizeRayenImportPolicy,
} from '@/features/rayen-import/settings/rayenImportSettings';
import type { findPatientErasures } from '@/services/repositories/dailyRecordErasureGuard';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { Timestamp } from 'firebase/firestore';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

describe('rayenConnectionTimingContract', () => {
  const readExtensionSource = (file: string): string =>
    readFileSync(resolveExtensionPath(file), 'utf8');

  const readNumericConstant = (source: string, name: string): number => {
    const match = source.match(new RegExp(`${name}\\s*=\\s*([\\d_]+)`));
    expect(match, `No se encontró la constante ${name} en la extensión.`).toBeTruthy();
    return Number(String(match?.[1]).replace(/_/g, ''));
  };

  const backgroundSource = readExtensionSource('background.js');
  const heartbeatSource = readExtensionSource('salud/health-worker-runtime.js');

  const healthProbeTimeoutMs = readNumericConstant(backgroundSource, 'HEALTH_PROBE_TIMEOUT_MS');
  const configuredPeriodMatch = backgroundSource.match(/periodMinutes\s*:\s*([\d_]+)/);
  const heartbeatPeriodMinutes = configuredPeriodMatch
    ? Number(configuredPeriodMatch[1].replace(/_/g, ''))
    : readNumericConstant(heartbeatSource, 'periodMinutes');
  const heartbeatPeriodMs = heartbeatPeriodMinutes * 60_000;

  describe('contrato de tiempos de la conexión Eloísa', () => {
    it('reserva al diagnóstico pasivo al menos dos presupuestos de sondeo', () => {
      // La extensión sondea Ficha Médico y Gestión de Camas; cada fuente dispone de su
      // propio presupuesto. Rendirse antes convierte una respuesta normal en un falso corte.
      expect(RAYEN_EXTENSION_PASSIVE_HEALTH_TIMEOUT_MS).toBeGreaterThanOrEqual(
        healthProbeTimeoutMs * 2
      );
    });

    it('permite completar una renovación GC con cuatro etapas y margen del relé', () => {
      expect(RAYEN_EXTENSION_SYNC_HEALTH_TIMEOUT_MS).toBeGreaterThan(healthProbeTimeoutMs * 4);
    });

    it('mantiene el diagnóstico pasivo por debajo del presupuesto de sincronización', () => {
      // Un diagnóstico pasivo no puede bloquear la interfaz tanto como una corrida real.
      expect(RAYEN_EXTENSION_PASSIVE_HEALTH_TIMEOUT_MS).toBeLessThan(
        RAYEN_EXTENSION_SYNC_HEALTH_TIMEOUT_MS
      );
    });

    it('concede al arriendo de confianza al menos dos latidos completos', () => {
      // El arriendo declara el corte real. Si cupieran menos de dos latidos, un único
      // latido perdido bastaría para pintar «desconectado» una conexión sana.
      expect(heartbeatPeriodMs).toBeGreaterThan(0);
      expect(RAYEN_EXTENSION_HEALTH_LEASE_MS).toBeGreaterThan(heartbeatPeriodMs * 2);
    });

    it('reintenta varias veces antes de que venza la confianza en el último diagnóstico', () => {
      // La recuperación activa sólo sirve si alcanza a intentarlo dentro de la ventana en
      // la que todavía se conserva el último estado bueno.
      expect(RAYEN_EXTENSION_HEALTH_RECOVERY_BASE_DELAY_MS).toBeGreaterThan(0);
      expect(RAYEN_EXTENSION_HEALTH_RECOVERY_BASE_DELAY_MS).toBeLessThan(
        RAYEN_EXTENSION_HEALTH_RECOVERY_MAX_DELAY_MS
      );
      expect(RAYEN_EXTENSION_HEALTH_RECOVERY_MAX_DELAY_MS).toBeLessThan(
        RAYEN_EXTENSION_HEALTH_LEASE_MS
      );

      let elapsed = 0;
      let attempts = 0;
      while (elapsed < RAYEN_EXTENSION_HEALTH_LEASE_MS) {
        elapsed += Math.min(
          RAYEN_EXTENSION_HEALTH_RECOVERY_MAX_DELAY_MS,
          RAYEN_EXTENSION_HEALTH_RECOVERY_BASE_DELAY_MS * 2 ** attempts
        );
        attempts += 1;
      }
      expect(attempts).toBeGreaterThanOrEqual(3);
    });

    it('deja que el sondeo de una fuente quepa holgadamente en el mensaje a la pestaña', () => {
      const tabMessageTimeoutMs = readNumericConstant(backgroundSource, 'TAB_MESSAGE_TIMEOUT_MS');
      expect(healthProbeTimeoutMs).toBeLessThan(tabMessageTimeoutMs);
    });
  });
});

describe('rayenEpisodeReferenceCompatibility', () => {
  const require = createRequire(import.meta.url);
  const serverGuard: typeof findPatientErasures =
    require('../../../functions/lib/generated/sharedDailyRecordContracts.cjs').findPatientErasures;
  const downgradeGuard: (remote: DailyRecord, local: DailyRecord) => unknown[] =
    require('../../../functions/lib/generated/sharedDailyRecordContracts.cjs').findPersistedEpisodeDowngrades;
  const reference = new Date('2026-07-08T20:00:00Z');
  const context = {
    idFactory: () => 'synthetic-movement',
    now: reference,
    actor: 'Test sintético',
    syncRunId: 'synthetic-run',
  };
  const encounter = (extra: Partial<RayenEncounter> = {}): RayenEncounter => ({
    encounterId: 'EloisaEncounter',
    run: '111111111',
    firstGivenName: 'Persona',
    firstFamilyName: 'Sintetica',
    birthDate: '1980-01-01',
    administrativeSex: 'Mujer',
    service: 'Área Médico Quirúrgica Indiferenciada',
    room: 'H5',
    bed: 'C1',
    admissionDatetime: '2026-07-08T10:00:00-06:00',
    diagnosis: 'Control sintético',
    ...extra,
  });
  const record = (beds: DailyRecord['beds']): DailyRecord => ({
    date: '2026-07-08',
    lastUpdated: '2026-07-08T19:00:00Z',
    beds,
    discharges: [],
    transfers: [],
    cma: [],
    activeExtraBeds: [],
  });
  const applySnapshot = (current: DailyRecord, encounters: RayenEncounter[]) => {
    const { diff } = planRayenCensusImport({
      current,
      snapshot: { capturedAt: reference.toISOString(), facilityId: 1342, encounters },
      reference,
    });
    const base = buildRayenStructuralPersistenceBase(current, current, diff, {
      localWriteState: 'none',
    });
    const applied = applyCensusImportDiff(base, diff, context);
    return { diff, base, applied, candidate: ensureDailyRecordClinicalEpisodeIds(applied.record) };
  };

  describe('current Rayen episode reference compatibility, pure client composition', () => {
    it('conflicts instead of overwriting a principal manual episode at the same admission', () => {
      const incoming = encounter();
      const mapped = rayenToPatientData(incoming, reference).patient;
      const current = record({ H5C1: { ...mapped, clinicalEpisodeId: 'ep_manual' } });
      const { diff, base, applied, candidate } = applySnapshot(current, [incoming]);

      expect(mapped.clinicalEpisodeId).toBe('EloisaEncounter');
      expect(base.beds.H5C1.clinicalEpisodeId).toBe('ep_manual');
      expect(diff.conflicts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: 'occupied-local-bed', bedId: 'H5C1' }),
        ])
      );
      expect(diff.updates).toHaveLength(0);
      expect(diff.admissions).toHaveLength(0);
      expect(applied.applied).toEqual({ admissions: 0, moves: 0, updates: 0, discharges: 0 });
      expect(candidate.beds.H5C1.clinicalEpisodeId).toBe('ep_manual');
      expect(serverGuard(current, candidate)).toEqual([]);
      expect(downgradeGuard(current, candidate)).toEqual([]);
    });

    it('relocates the known episode while retaining its reference and local note', () => {
      const original = rayenToPatientData(encounter(), reference).patient;
      const current = record({ H5C1: { ...original, medicalHandoffNote: 'Nota sintética' } });
      const incoming = encounter({ room: 'H1', bed: 'C2' });
      const { diff, applied, candidate } = applySnapshot(current, [incoming]);

      expect(rayenToPatientData(incoming, reference).patient.clinicalEpisodeId).toBe(
        'EloisaEncounter'
      );
      expect(diff.conflicts).toHaveLength(0);
      expect(applied.applied.moves).toBe(1);
      expect(candidate.beds.H5C1).toEqual(createEmptyPatient('H5C1'));
      expect(candidate.beds.H1C2).toMatchObject({
        clinicalEpisodeId: 'EloisaEncounter',
        medicalHandoffNote: 'Nota sintética',
      });
      expect(serverGuard(current, candidate)).toEqual([]);
      expect(downgradeGuard(current, candidate)).toEqual([]);
    });

    it('admits a later hospitalization after a recorded closure of the manual episode', () => {
      const previous = {
        ...rayenToPatientData(encounter(), reference).patient,
        clinicalEpisodeId: 'ep_manual',
      };
      const current = record({});
      current.discharges = [
        buildDischarge(
          previous,
          {
            bedId: 'H5C1',
            rut: previous.rut,
            patientName: previous.patientName,
            kind: 'alta',
            status: 'Vivo',
            reason: 'administrative-discharge',
            correctedTime: '11:00',
          },
          current,
          context
        ),
      ];
      const incoming = encounter({
        encounterId: 'EloisaReadmission',
        admissionDatetime: '2026-07-08T12:00:00-06:00',
      });
      const { diff, applied, candidate } = applySnapshot(current, [incoming]);

      expect(rayenToPatientData(incoming, reference).patient.clinicalEpisodeId).toBe(
        'EloisaReadmission'
      );
      expect(diff.conflicts).toHaveLength(0);
      expect(applied.applied.admissions).toBe(1);
      expect(candidate.beds.H5C1).toMatchObject({
        clinicalEpisodeId: 'EloisaReadmission',
        admissionTime: '12:00',
      });
      expect(candidate.discharges[0]).toMatchObject({
        clinicalEpisodeId: 'ep_manual',
        originalData: { clinicalEpisodeId: 'ep_manual' },
      });
      expect(serverGuard(current, candidate)).toEqual([]);
      expect(downgradeGuard(current, candidate)).toEqual([]);
    });

    it('currently replaces an attached newborn manual ID by RUN without a closing movement', () => {
      const mother = encounter({ encounterId: 'EloisaMother' });
      const child = encounter({
        encounterId: 'EloisaNewborn',
        run: '222222222',
        firstGivenName: 'RN de Persona',
        birthDate: '2026-07-08',
        room: 'Cunas',
        bed: 'CH5C1',
        clinicalCribParentBedId: 'H5C1',
      });
      const mappedChild = rayenToPatientData(child, reference).patient;
      const manualChild = {
        ...mappedChild,
        clinicalEpisodeId: 'ep_manual_rn',
        medicalHandoffNote: 'Nota RN sintética',
      };
      const current = record({
        H5C1: { ...rayenToPatientData(mother, reference).patient, clinicalCrib: manualChild },
      });
      const { diff, base, applied, candidate } = applySnapshot(current, [mother, child]);

      expect(mappedChild.clinicalEpisodeId).toBe('EloisaNewborn');
      expect(base.beds.H5C1.clinicalCrib?.clinicalEpisodeId).toBe('ep_manual_rn');
      expect(diff.conflicts).toHaveLength(0);
      expect(diff.updates).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            bedId: 'H5C1',
            changes: expect.arrayContaining([
              expect.objectContaining({
                field: 'clinicalCrib',
                from: expect.objectContaining({ clinicalEpisodeId: 'ep_manual_rn' }),
                to: expect.objectContaining({ clinicalEpisodeId: 'EloisaNewborn' }),
              }),
            ]),
          }),
        ])
      );
      expect(applied.applied.updates).toBe(1);
      expect(candidate.beds.H5C1.clinicalCrib).toMatchObject({
        clinicalEpisodeId: 'EloisaNewborn',
        medicalHandoffNote: 'Nota RN sintética',
        rut: manualChild.rut,
        patientName: manualChild.patientName,
        admissionDate: manualChild.admissionDate,
        admissionTime: manualChild.admissionTime,
      });
      expect(candidate.discharges).toEqual([]);
      expect(candidate.transfers).toEqual([]);
      expect(candidate.cma).toEqual([]);
      expect(serverGuard(current, candidate)).toEqual([]);
      expect(downgradeGuard(current, candidate)).toEqual([]);
    });
  });
});

describe('rayenImportPolicy', () => {
  describe('rayen import policy', () => {
    it('defaults globally to the safe preview policy', () => {
      expect(DEFAULT_RAYEN_IMPORT_MODE).toBe('preview');
      expect(DEFAULT_RAYEN_IMPORT_POLICY).toEqual({
        mode: 'preview',
        clinicalBatchMode: 'enforced',
        revision: 0,
      });
    });

    it('normalizes the global server policy with independent clinical authority', () => {
      expect(
        normalizeRayenImportPolicy({
          schemaVersion: 2,
          mode: 'preview',
          clinicalBatchMode: 'enforced',
          revision: 4,
          updatedAt: Timestamp.fromDate(new Date(1_000)),
          updatedByUid: 'admin-1',
        })
      ).toEqual({ mode: 'preview', clinicalBatchMode: 'enforced', revision: 4 });
    });

    it('parses a valid v1 policy only as the safe source for an explicit migration', () => {
      expect(
        normalizeRayenImportPolicy({
          schemaVersion: 1,
          mode: 'preview',
          revision: 4,
          updatedAt: Timestamp.fromDate(new Date(1_000)),
          updatedByUid: 'admin-1',
        })
      ).toEqual({ mode: 'preview', clinicalBatchMode: 'enforced', revision: 4 });
    });

    it.each([1, 2])('rejects the retired auto mode in global policy v%s', schemaVersion => {
      expect(
        normalizeRayenImportPolicy({
          schemaVersion,
          mode: 'auto',
          ...(schemaVersion === 2 ? { clinicalBatchMode: 'enforced' } : {}),
          revision: 4,
          updatedAt: Timestamp.fromDate(new Date(1_000)),
          updatedByUid: 'synthetic-admin',
        })
      ).toBeNull();
    });

    it('rejects malformed or unversioned policies', () => {
      expect(normalizeRayenImportPolicy({ mode: 'preview', revision: 1 })).toBeNull();
      expect(
        normalizeRayenImportPolicy({
          schemaVersion: 2,
          mode: 'preview',
          clinicalBatchMode: 'enforced',
          revision: 1,
          updatedAt: {},
          updatedByUid: 'admin-1',
        })
      ).toBeNull();
      expect(
        normalizeRayenImportPolicy({
          schemaVersion: 2,
          mode: 'automatic',
          clinicalBatchMode: 'enforced',
          revision: 1,
          updatedAt: {},
          updatedByUid: 'admin-1',
        })
      ).toBeNull();
      expect(
        normalizeRayenImportPolicy({
          schemaVersion: 2,
          mode: 'preview',
          clinicalBatchMode: 'enforced',
          revision: 1,
          updatedAt: Timestamp.fromDate(new Date(1_000)),
          updatedByUid: 'admin-1',
          unexpected: true,
        })
      ).toBeNull();
      expect(
        normalizeRayenImportPolicy({
          schemaVersion: 2,
          mode: 'preview',
          clinicalBatchMode: 'enforced',
          revision: 0,
          updatedAt: {},
          updatedByUid: 'admin-1',
        })
      ).toBeNull();
      expect(
        normalizeRayenImportPolicy({
          schemaVersion: 2,
          mode: 'preview',
          clinicalBatchMode: 'fallback',
          revision: 1,
          updatedAt: Timestamp.fromDate(new Date(1_000)),
          updatedByUid: 'admin-1',
        })
      ).toBeNull();
      expect(
        normalizeRayenImportPolicy({
          schemaVersion: 2,
          mode: 'preview',
          clinicalBatchMode: ['enforced'],
          revision: 1,
          updatedAt: Timestamp.fromDate(new Date(1_000)),
          updatedByUid: 'admin-1',
        })
      ).toBeNull();
    });
    it.each(['off', 'shadow', undefined])(
      'rejects retired or absent global clinical mode %s',
      clinicalBatchMode => {
        expect(
          normalizeRayenImportPolicy({
            schemaVersion: 2,
            mode: 'preview',
            clinicalBatchMode,
            revision: 7,
            updatedAt: Timestamp.fromDate(new Date(1_000)),
            updatedByUid: 'synthetic-admin',
          })
        ).toBeNull();
      }
    );
  });
});

describe('rayenPreviewClosePolicy', () => {
  const diff = (changes: Partial<CensusImportDiff> = {}): CensusImportDiff => ({
    admissions: [],
    updates: [],
    moves: [],
    discharges: [],
    pendingAdministrativeDischarges: [],
    conflicts: [],
    unchangedCount: 0,
    summary: {
      admissions: 0,
      updates: 0,
      moves: 0,
      discharges: 0,
      pendingAdministrativeDischarges: 0,
      conflicts: 0,
      unchanged: 0,
    },
    ...changes,
  });

  describe('rayen preview close policy', () => {
    it('keeps detached clinical and staffing work alive for a conflict-only review', () => {
      expect(
        shouldPreservePostImportFlow(
          diff({
            conflicts: [
              { bedId: 'H4C1', code: 'historical-admission-evidence', reason: 'Revisar' },
            ],
            summary: {
              admissions: 0,
              updates: 0,
              moves: 0,
              discharges: 0,
              pendingAdministrativeDischarges: 0,
              conflicts: 1,
              unchanged: 10,
            },
          }),
          null
        )
      ).toBe(true);
    });

    it('cancels a preview whose unapplied census mutations were dismissed', () => {
      expect(
        shouldPreservePostImportFlow(
          diff({ admissions: [{ bedId: 'R1', isCma: false, patient: {} as never }] }),
          null
        )
      ).toBe(false);
    });

    it('cancels a preview whose only unapplied changes target the previous census day', () => {
      expect(
        shouldPreservePostImportFlow(
          diff({
            previousDayAdmissionCandidates: [{ bedId: 'H4C1', isCma: false, patient: {} as never }],
          }),
          null
        )
      ).toBe(false);
    });

    it('cancels a report-egreso-only preview because confirming adds it to census discharges', () => {
      expect(
        shouldPreservePostImportFlow(
          diff({
            reportEgresos: [
              {
                run: '11111111-1',
                patientName: 'Paciente egresado',
                kind: 'alta',
              } as never,
            ],
          }),
          null
        )
      ).toBe(false);
    });

    it('keeps post-import work alive after an applied result', () => {
      expect(shouldPreservePostImportFlow(diff(), {} as never)).toBe(true);
    });
  });
});
