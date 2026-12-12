import {
  buildResolvedOccupiedRows,
  injectPendingClinicalCribCreateRows,
  resolvePatientRowMenuAlign,
} from '@/features/census/controllers/censusTableBodyController';
import {
  HIDDEN_CENSUS_COLUMNS,
  hasCustomCensusWidths,
  resolveVisibleCensusColumnCount,
  resolveVisibleCensusColumnKeys,
  resolveVisibleCensusColumns,
} from '@/features/census/controllers/censusTableColumnProfileController';
import {
  buildCensusHeaderCellModels,
  resolveVisibleHeaderColumns,
} from '@/features/census/controllers/censusTableHeaderController';
import {
  buildCensusBedRows,
  buildVisibleBeds,
  resolveVisibleBedTypes,
} from '@/features/census/controllers/censusTableViewController';
import type { UnifiedBedRow } from '@/features/census/types/censusTableTypes';
import { DataFactory } from '@/tests/factories/DataFactory';
import { BedType } from '@/types/domain/beds';
import type { BedDefinition } from '@/types/domain/beds';
import type { PatientData } from '@/types/domain/patient';
import { describe, expect, it } from 'vitest';

describe('censusTableBodyController', () => {
  describe('censusTableBodyController', () => {
    it('builds resolved occupied rows with menu alignment and indicators', () => {
      const unifiedRows: UnifiedBedRow[] = [
        {
          kind: 'occupied',
          id: 'row-1',
          bed: { id: 'R1', name: 'R1', type: BedType.MEDIA, isCuna: false },
          data: DataFactory.createMockPatient('R1', {
            admissionDate: '2026-03-05',
            admissionTime: '14:20',
          }),
          isSubRow: false,
        },
        {
          kind: 'occupied',
          id: 'row-2',
          bed: { id: 'R2', name: 'R2', type: BedType.MEDIA, isCuna: false },
          data: DataFactory.createMockPatient('R2'),
          isSubRow: true,
        },
      ];

      const result = buildResolvedOccupiedRows({
        unifiedRows,
        currentDateString: '2026-03-05',
        clinicalDocumentCountsByBedId: { R1: 2, R2: 1 },
      });

      expect(result).toHaveLength(2);
      expect(result[0]).toMatchObject({
        actionMenuAlign: 'bottom',
        indicators: {
          hasClinicalDocument: true,
          isNewAdmission: true,
        },
      });
      expect(result[1]).toMatchObject({
        indicators: {
          hasClinicalDocument: false,
          isNewAdmission: false,
        },
      });
    });

    it('keeps utility functions stable', () => {
      expect(resolvePatientRowMenuAlign(0, 6)).toBe('top');
      expect(resolvePatientRowMenuAlign(3, 6)).toBe('bottom');
    });
  });
});

describe('censusTableBodyPendingCribProjection', () => {
  const bed = (id: string): BedDefinition => ({ id, name: id, type: BedType.MEDIA, isCuna: false });

  const patient = (overrides: Partial<PatientData> = {}): PatientData =>
    ({
      bedId: 'R1',
      patientName: 'Paciente Prueba',
      isBlocked: false,
      ...overrides,
    }) as PatientData;

  const cribDraft = (): PatientData =>
    ({
      bedId: 'R1',
      bedMode: 'Cuna',
      identityStatus: 'provisional',
      patientName: 'RN de Paciente Prueba',
    }) as PatientData;

  const occupiedRow = (bedId: string, data: PatientData): UnifiedBedRow => ({
    kind: 'occupied',
    id: bedId,
    bed: bed(bedId),
    data,
    isSubRow: false,
  });

  describe('injectPendingClinicalCribCreateRows', () => {
    it('projects a provisional read-only sub-row right after the parent bed', () => {
      const rows = injectPendingClinicalCribCreateRows({
        unifiedRows: [occupiedRow('R1', patient()), { kind: 'empty', id: 'R2', bed: bed('R2') }],
        pendingCreates: new Map([['R1', cribDraft()]]),
        pendingClinicalCribClearBedIds: new Set(),
      });

      expect(rows.map(row => row.id)).toEqual(['R1', 'R1-cuna-pendiente', 'R2']);
      const projected = rows[1];
      expect(projected.kind).toBe('occupied');
      if (projected.kind === 'occupied') {
        expect(projected.isSubRow).toBe(true);
        expect(projected.isPendingCreate).toBe(true);
        expect(projected.data.patientName).toBe('RN de Paciente Prueba');
      }
    });

    it('never duplicates the record-backed crib row', () => {
      const parent = occupiedRow('R1', patient());
      const recordCrib: UnifiedBedRow = {
        kind: 'occupied',
        id: 'R1-cuna',
        bed: bed('R1'),
        data: cribDraft(),
        isSubRow: true,
      };
      const rows = injectPendingClinicalCribCreateRows({
        unifiedRows: [parent, recordCrib],
        pendingCreates: new Map([['R1', cribDraft()]]),
        pendingClinicalCribClearBedIds: new Set(),
      });

      expect(rows.map(row => row.id)).toEqual(['R1', 'R1-cuna']);
    });

    it('projects the recreated draft while a pending clear still hides the record crib', () => {
      const parent = occupiedRow('R1', patient());
      const recordCrib: UnifiedBedRow = {
        kind: 'occupied',
        id: 'R1-cuna',
        bed: bed('R1'),
        data: cribDraft(),
        isSubRow: true,
      };
      const rows = injectPendingClinicalCribCreateRows({
        unifiedRows: [parent, recordCrib],
        pendingCreates: new Map([['R1', cribDraft()]]),
        pendingClinicalCribClearBedIds: new Set(['R1']),
      });

      expect(rows.map(row => row.id)).toEqual(['R1', 'R1-cuna-pendiente', 'R1-cuna']);
    });

    it('skips blocked beds and beds without a pending creation', () => {
      const rows = injectPendingClinicalCribCreateRows({
        unifiedRows: [
          occupiedRow('R1', patient({ isBlocked: true })),
          occupiedRow('R2', patient({ bedId: 'R2' })),
        ],
        pendingCreates: new Map([['R1', cribDraft()]]),
        pendingClinicalCribClearBedIds: new Set(),
      });

      expect(rows.map(row => row.id)).toEqual(['R1', 'R2']);
    });

    it('returns the same rows when nothing is pending', () => {
      const unifiedRows = [occupiedRow('R1', patient())];
      expect(
        injectPendingClinicalCribCreateRows({
          unifiedRows,
          pendingCreates: new Map(),
          pendingClinicalCribClearBedIds: new Set(),
        })
      ).toBe(unifiedRows);
    });
  });
});

describe('censusTableColumnProfileController', () => {
  describe('censusTableColumnProfileController', () => {
    const columns = {
      actions: 50,
      bed: 80,
      type: 60,
      name: 200,
      access: 64,
      rut: 100,
      age: 50,
      diagnosis: 200,
      specialty: 80,
      status: 100,
      admission: 100,
      dmi: 60,
      scores: 56,
      cqx: 60,
      upc: 60,
    };

    it('resolves visible column keys for specialist access', () => {
      const keys = resolveVisibleCensusColumnKeys(columns, 'specialist');

      expect(keys).not.toContain('status');
      expect(keys).not.toContain('dmi');
      expect(keys).not.toContain('cqx');
      expect(keys).not.toContain('upc');
      expect(keys).toContain('diagnosis');
    });

    it('keeps visible count aligned with resolved keys', () => {
      const keys = resolveVisibleCensusColumnKeys(columns, 'specialist');

      expect(resolveVisibleCensusColumnCount(columns, 'specialist')).toBe(keys.length);
    });

    it('fits the UPC control without overwriting saved widths or exposing it to specialists', () => {
      const compact = { ...columns, upc: 22 };
      expect(resolveVisibleCensusColumns(compact).upc).toBe(48);
      expect(resolveVisibleCensusColumns(compact, 'specialist').upc).toBe(0);
      expect(compact.upc).toBe(22);
    });

    it('fits standard widths but preserves wider visible columns', () => {
      const compact = { ...columns, actions: 22, bed: 28, status: 20, upc: 24 };
      expect(hasCustomCensusWidths(resolveVisibleCensusColumns(compact))).toBe(false);
      expect(
        hasCustomCensusWidths(resolveVisibleCensusColumns({ ...compact, diagnosis: 345 }))
      ).toBe(true);
      expect(
        hasCustomCensusWidths(
          resolveVisibleCensusColumns({ ...compact, scores: 185 }, 'specialist')
        )
      ).toBe(false);
    });

    it('keeps VVP within the DMI column for old compact preferences', () => {
      const compact = { ...columns, dmi: 60 };
      expect(resolveVisibleCensusColumns(compact)).toMatchObject({ admission: 128, dmi: 96 });
      expect(resolveVisibleCensusColumns(compact, 'specialist').dmi).toBe(0);
      expect(compact.dmi).toBe(60);
    });

    it('hides rut, age, cqx, type and specialty columns in every access profile', () => {
      expect(HIDDEN_CENSUS_COLUMNS).toEqual(['rut', 'age', 'cqx', 'type', 'specialty']);

      for (const accessProfile of ['default', 'specialist'] as const) {
        const keys = resolveVisibleCensusColumnKeys(columns, accessProfile);

        expect(keys).not.toContain('rut');
        expect(keys).not.toContain('age');
        expect(keys).not.toContain('cqx');
        expect(keys).not.toContain('type');
        expect(keys).not.toContain('specialty');
        expect(keys).toContain('name');
        expect(resolveVisibleCensusColumnCount(columns, accessProfile)).toBe(keys.length);
      }
    });

    it('zeroes hidden column widths in the projected columns (incl. type, both profiles)', () => {
      for (const accessProfile of ['default', 'specialist'] as const) {
        const projected = resolveVisibleCensusColumns(columns, accessProfile);
        expect(projected.rut).toBe(0);
        expect(projected.age).toBe(0);
        expect(projected.cqx).toBe(0);
        expect(projected.type).toBe(0); // type is hidden even in the specialist profile
      }
    });

    it.each(['default', 'specialist'] as const)(
      'balances patient identity and diagnosis without mutating saved widths (%s)',
      profile => {
        const saved = { ...columns, actions: 22, bed: 28, name: 150, diagnosis: 123, status: 20 };
        const projected = resolveVisibleCensusColumns(saved, profile);
        expect(projected).toMatchObject({
          actions: 40,
          bed: 70,
          name: 246,
          access: 64,
          diagnosis: 280,
          status: profile === 'specialist' ? 0 : 32,
        });
        expect(saved).toMatchObject({
          actions: 22,
          bed: 28,
          name: 150,
          diagnosis: 123,
          status: 20,
        });
        const wider = resolveVisibleCensusColumns({ ...saved, name: 400, diagnosis: 350 }, profile);
        expect(wider).toMatchObject({ name: 400, diagnosis: 350 });
      }
    );
  });
});

describe('censusTableHeaderController', () => {
  describe('censusTableHeaderController', () => {
    it('keeps visible census columns in default access profile', () => {
      const cells = buildCensusHeaderCellModels(undefined, 'default');
      const keys = cells.map(cell => cell.key);

      expect(keys).toContain('status');
      expect(keys).toContain('dmi');
      expect(keys).toContain('upc');
    });

    it('hides rut, age and cqx columns and unifies identity under "Paciente"', () => {
      const cells = buildCensusHeaderCellModels(undefined, 'default');
      const keys = cells.map(cell => cell.key);

      expect(keys).not.toContain('rut');
      expect(keys).not.toContain('age');
      expect(keys).not.toContain('cqx');

      const nameCell = cells.find(cell => cell.key === 'name');
      expect(nameCell?.label).toBe('Paciente');
    });

    it('hides specialist-restricted census columns', () => {
      const cells = buildCensusHeaderCellModels(undefined, 'specialist');
      const keys = cells.map(cell => cell.key);

      expect(keys).not.toContain('status');
      expect(keys).not.toContain('dmi');
      expect(keys).not.toContain('cqx');
      expect(keys).not.toContain('upc');
      expect(keys).not.toContain('specialty'); // especialidad ahora es texto en la celda Paciente
      expect(keys).toContain('diagnosis');
    });

    it('exposes visible header column definitions before projecting cells', () => {
      const columns = resolveVisibleHeaderColumns(undefined, 'specialist');

      expect(columns.map(column => column.key)).not.toContain('status');
      expect(columns.map(column => column.key)).toContain('diagnosis');
    });
  });
});

describe('censusTableViewController', () => {
  const TEST_BEDS: BedDefinition[] = [
    { id: 'R1', name: 'R1', type: BedType.UTI, isCuna: false },
    { id: 'R2', name: 'R2', type: BedType.MEDIA, isCuna: false },
    { id: 'E1', name: 'E1', type: BedType.MEDIA, isCuna: false, isExtra: true },
  ];

  describe('censusTableViewController', () => {
    it.each(['Cuna', 'Cama', undefined] as const)(
      'keeps an identified newborn visible after its maternal bed is freed, including legacy mode %s',
      bedMode => {
        const result = buildCensusBedRows({
          visibleBeds: TEST_BEDS,
          beds: {
            R1: DataFactory.createMockPatient('R1', {
              patientName: '',
              rut: '',
              clinicalEpisodeId: undefined,
              clinicalCrib: DataFactory.createMockPatient('R1', {
                patientName: 'RN pendiente de egreso propio',
                rut: '',
                clinicalEpisodeId: 'child-1',
                bedMode,
              }),
            }),
          },
        });
        expect(result.emptyBedCount).toBe(3);
        expect(
          result.unifiedRows.filter(row => row.kind === 'occupied').map(row => row.id)
        ).toEqual(['R1-cuna']);
      }
    );
    it('buildVisibleBeds keeps regular beds and enabled extra beds only', () => {
      const visibleBeds = buildVisibleBeds({
        allBeds: TEST_BEDS,
        activeExtraBeds: ['E1'],
      });

      expect(visibleBeds.map(bed => bed.id)).toEqual(['R1', 'R2', 'E1']);

      const visibleWithoutExtras = buildVisibleBeds({
        allBeds: TEST_BEDS,
        activeExtraBeds: [],
      });

      expect(visibleWithoutExtras.map(bed => bed.id)).toEqual(['R1', 'R2']);
    });

    it('buildCensusBedRows creates sub-row for clinical crib unless bed is blocked', () => {
      const bedsMap = {
        R1: DataFactory.createMockPatient('R1', {
          patientName: 'Paciente principal',
          clinicalCrib: DataFactory.createMockPatient('R1-cuna', {
            patientName: 'RN clínico',
          }),
        }),
        R2: DataFactory.createMockPatient('R2', {
          patientName: '',
          isBlocked: true,
          clinicalCrib: DataFactory.createMockPatient('R2-cuna', {
            patientName: 'No debería mostrarse',
          }),
        }),
      };

      const result = buildCensusBedRows({
        visibleBeds: TEST_BEDS,
        beds: bedsMap,
      });

      const occupiedIds = result.unifiedRows
        .filter(row => row.kind === 'occupied')
        .map(row => row.id);
      const emptyIds = result.unifiedRows.filter(row => row.kind === 'empty').map(row => row.id);
      expect(occupiedIds).toEqual(['R1', 'R1-cuna', 'R2']);
      expect(emptyIds).toEqual(['E1']);
    });

    it('does not render an empty clinical crib placeholder as an occupied cuna row', () => {
      const bedsMap = {
        R1: DataFactory.createMockPatient('R1', {
          patientName: 'Paciente principal',
          clinicalCrib: DataFactory.createMockPatient('R1-cuna', {
            patientName: '   ',
            rut: '',
          }),
        }),
      };

      const result = buildCensusBedRows({
        visibleBeds: TEST_BEDS,
        beds: bedsMap,
      });

      expect(result.unifiedRows.filter(row => row.kind === 'occupied').map(row => row.id)).toEqual([
        'R1',
      ]);
    });

    it('keeps an intentional Cuna-mode draft visible before identity is completed', () => {
      const bedsMap = {
        R1: DataFactory.createMockPatient('R1', {
          patientName: 'Paciente principal',
          clinicalCrib: DataFactory.createMockPatient('R1-cuna', {
            patientName: '',
            rut: '',
            bedMode: 'Cuna',
            identityStatus: 'provisional',
          }),
        }),
      };

      const result = buildCensusBedRows({
        visibleBeds: TEST_BEDS,
        beds: bedsMap,
      });

      expect(result.unifiedRows.filter(row => row.kind === 'occupied').map(row => row.id)).toEqual([
        'R1',
        'R1-cuna',
      ]);
    });

    it('does not revive an identity-less Cuna-mode residue without the provisional draft marker', () => {
      const bedsMap = {
        R1: DataFactory.createMockPatient('R1', {
          patientName: 'Paciente principal',
          clinicalCrib: DataFactory.createMockPatient('R1-cuna', {
            patientName: '',
            rut: '',
            bedMode: 'Cuna',
            identityStatus: undefined,
          }),
        }),
      };

      const result = buildCensusBedRows({
        visibleBeds: TEST_BEDS,
        beds: bedsMap,
      });

      expect(result.unifiedRows.filter(row => row.kind === 'occupied').map(row => row.id)).toEqual([
        'R1',
      ]);
    });

    it('resolveVisibleBedTypes applies only valid overrides', () => {
      const bedTypes = resolveVisibleBedTypes({
        visibleBeds: TEST_BEDS,
        overrides: {
          R1: BedType.UCI,
          R2: 'INVALID',
          E1: BedType.MEDIA,
        },
      });

      expect(bedTypes.R1).toBe(BedType.UCI);
      expect(bedTypes.R2).toBe(BedType.MEDIA);
      expect(bedTypes.E1).toBe(BedType.MEDIA);
    });

    it('buildCensusBedRows treats undefined map as all-empty rows', () => {
      const result = buildCensusBedRows({
        visibleBeds: TEST_BEDS,
        beds: undefined,
      });

      expect(result.unifiedRows.filter(row => row.kind === 'occupied')).toEqual([]);
      expect(result.unifiedRows.filter(row => row.kind === 'empty').map(row => row.id)).toEqual([
        'R1',
        'R2',
        'E1',
      ]);
    });

    it('keeps an identity-bearing stored crib visible when its primary bed is empty', () => {
      const bedsMap = {
        R1: DataFactory.createMockPatient('R1', {
          patientName: '',
          rut: '',
          isBlocked: false,
          clinicalCrib: DataFactory.createMockPatient('R1-cuna', {
            patientName: 'RN huérfano',
          }),
        }),
      };

      const result = buildCensusBedRows({
        visibleBeds: TEST_BEDS,
        beds: bedsMap,
      });

      expect(result.unifiedRows.filter(row => row.kind === 'occupied').map(row => row.id)).toEqual([
        'R1-cuna',
      ]);
      expect(result.unifiedRows.filter(row => row.kind === 'empty').map(row => row.id)).toEqual([
        'R1',
        'R2',
        'E1',
      ]);
    });

    it('keeps activation placeholders empty while preserving blocked and RUT-only occupied rows', () => {
      const bedsMap = {
        R1: DataFactory.createMockPatient('R1', {
          patientName: '   ',
          rut: '',
          isBlocked: false,
        }),
        R2: DataFactory.createMockPatient('R2', {
          patientName: '',
          rut: '',
          isBlocked: true,
        }),
        E1: DataFactory.createMockPatient('E1', {
          patientName: '',
          rut: '12345678-9',
          isBlocked: false,
        }),
      };

      const result = buildCensusBedRows({
        visibleBeds: TEST_BEDS,
        beds: bedsMap,
      });

      expect(result.unifiedRows.filter(row => row.kind === 'occupied').map(row => row.id)).toEqual([
        'R2',
        'E1',
      ]);
      expect(result.unifiedRows.filter(row => row.kind === 'empty').map(row => row.id)).toEqual([
        'R1',
      ]);
    });
  });
});
