import {
  firstBottomMenuIndex,
  injectPendingClinicalCribCreateRows,
} from '@/features/census/controllers/censusTableBodyController';
import {
  getCensusHeaderColumns,
  hasCustomCensusWidths,
  resolveCensusTableProjection,
} from '@/features/census/controllers/censusTableColumnProfileController';
import { DEFAULT_COLUMN_WIDTHS } from '@/services/storage/tableConfigDefaults';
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

it('aligns the last four occupied menus even with gaps and a crib', () => {
  const bed = { id: 'R1', name: 'R1', type: BedType.MEDIA, isCuna: false };
  const row = {
    kind: 'occupied' as const,
    id: bed.id,
    bed,
    data: DataFactory.createMockPatient('R1'),
    isSubRow: false,
  };
  const gap = { kind: 'empty' as const, id: 'R2', bed };
  expect(
    firstBottomMenuIndex([row, gap, row, { ...row, isSubRow: true }, gap, row, row, gap])
  ).toBe(2);
  expect(firstBottomMenuIndex([row, gap, row])).toBe(0);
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

describe('Columnas del censo', () => {
  const saved = Object.freeze({
    ...DEFAULT_COLUMN_WIDTHS,
    rut: 100,
    age: 50,
    cqx: 40,
    type: 60,
    specialty: 80,
    upc: 22,
    dmi: 60,
  });

  it.each([
    [
      'default',
      ['bed', 'status', 'name', 'access', 'diagnosis', 'admission', 'dmi', 'scores', 'upc'],
    ],
    ['specialist', ['bed', 'name', 'access', 'diagnosis', 'admission']],
  ] as const)('alinea cabecera, filas vacías y ancho del perfil %s', (profile, keys) => {
    const headers = getCensusHeaderColumns(profile);
    expect(headers.map(cell => cell.key)).toEqual(keys);
    expect(headers.find(cell => cell.key === 'name')?.label).toBe('Paciente');

    const { projectedColumns, visibleColumnCount, visibleTotalWidth } =
      resolveCensusTableProjection(saved, profile);
    const specialist = profile === 'specialist';
    expect(projectedColumns).toEqual({
      actions: 40,
      bed: 70,
      type: 0,
      name: 246,
      access: 64,
      rut: 0,
      age: 0,
      diagnosis: 280,
      specialty: 0,
      status: specialist ? 0 : 32,
      admission: 128,
      dmi: specialist ? 0 : 96,
      scores: specialist ? 0 : 138,
      cqx: 0,
      upc: specialist ? 0 : 48,
    });
    expect(visibleColumnCount).toBe(1 + keys.length);
    expect(visibleTotalWidth).toBe(
      Object.values(projectedColumns).reduce((sum, width) => sum + width, 0)
    );
    expect(hasCustomCensusWidths(projectedColumns)).toBe(false);
  });

  it.each(['default', 'specialist'] as const)(
    'conserva anchos personalizados visibles en %s',
    profile => {
      const wider = { ...saved, name: 400, diagnosis: 350 };
      const layout = resolveCensusTableProjection(wider, profile);
      expect(layout.projectedColumns).toMatchObject({ name: 400, diagnosis: 350 });
      expect(hasCustomCensusWidths(layout.projectedColumns)).toBe(true);
      expect(layout.visibleTotalWidth).toBe(
        resolveCensusTableProjection(saved, profile).visibleTotalWidth + (400 - 246) + (350 - 280)
      );
    }
  );

  it('ignora el ancho personalizado de Scores al ocultarlo a especialistas', () => {
    const columns = { ...saved, scores: 185 };
    expect(resolveCensusTableProjection(columns, 'specialist')).toEqual(
      resolveCensusTableProjection(saved, 'specialist')
    );
    expect(hasCustomCensusWidths(resolveCensusTableProjection(columns).projectedColumns)).toBe(
      true
    );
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
        expect(result.unifiedRows.filter(row => row.kind === 'empty')).toHaveLength(3);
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
