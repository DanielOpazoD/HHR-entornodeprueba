import { buildVisibleBeds } from '@/tests/support/visibleBeds';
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

  it('muestra las camas habituales y solo las extras activadas', () => {
    expect(buildVisibleBeds({ allBeds: TEST_BEDS, activeExtraBeds: ['E1'] })).toEqual(TEST_BEDS);
    expect(buildVisibleBeds({ allBeds: TEST_BEDS, activeExtraBeds: [] })).toEqual(
      TEST_BEDS.slice(0, 2)
    );
  });

  it('aplica solo los cambios válidos de tipo de cama', () => {
    expect(
      resolveVisibleBedTypes({
        visibleBeds: TEST_BEDS,
        overrides: { R1: BedType.UCI, R2: 'INVALID', E1: BedType.MEDIA },
      })
    ).toEqual({ R1: BedType.UCI, R2: BedType.MEDIA, E1: BedType.MEDIA });
  });

  it('muestra las camas vacías aun sin registro', () => {
    expect(buildCensusBedRows({ visibleBeds: TEST_BEDS, beds: undefined })).toEqual(
      TEST_BEDS.map(bed => ({ kind: 'empty', id: bed.id, bed }))
    );
  });

  it('conserva el bloqueo y la identidad por RUN, omite la cuna de una cama bloqueada', () => {
    const beds = {
      R1: DataFactory.createMockPatient('R1', { patientName: '   ', rut: '' }),
      R2: DataFactory.createMockPatient('R2', {
        patientName: '',
        rut: '',
        isBlocked: true,
        clinicalCrib: DataFactory.createMockPatient('R2-cuna'),
      }),
      E1: DataFactory.createMockPatient('E1', { patientName: '', rut: '12345678-9' }),
    };
    expect(buildCensusBedRows({ visibleBeds: TEST_BEDS, beds })).toMatchObject([
      { kind: 'empty', id: 'R1' },
      { kind: 'occupied', id: 'R2', data: { isBlocked: true } },
      { kind: 'occupied', id: 'E1' },
    ]);
  });

  it.each(['Cuna', 'Cama', undefined] as const)(
    'conserva al recién nacido tras liberar la cama materna incluso con modo %s',
    bedMode => {
      const clinicalCrib = DataFactory.createMockPatient('R1', {
        patientName: 'RN pendiente de egreso propio',
        rut: '',
        clinicalEpisodeId: 'child-1',
        bedMode,
      });
      const mother = DataFactory.createMockPatient('R1', {
        clinicalEpisodeId: 'mother-1',
        clinicalCrib,
      });
      const rows = buildCensusBedRows({ visibleBeds: TEST_BEDS, beds: { R1: mother } });
      expect(rows[0]).toMatchObject({ kind: 'occupied', id: 'R1', isSubRow: false });
      expect(rows[1]).toMatchObject({
        id: 'R1-cuna',
        data: clinicalCrib,
        saveScopeOwner: 'mother-1',
      });

      const freed = { ...mother, patientName: '', rut: '', clinicalEpisodeId: undefined };
      expect(buildCensusBedRows({ visibleBeds: TEST_BEDS, beds: { R1: freed } })).toMatchObject([
        { kind: 'empty', id: 'R1' },
        {
          kind: 'occupied',
          id: 'R1-cuna',
          data: clinicalCrib,
          isSubRow: true,
          saveScopeOwner: undefined,
        },
        { kind: 'empty', id: 'R2' },
        { kind: 'empty', id: 'E1' },
      ]);
    }
  );

  it.each([
    ['Cuna', 'provisional', true],
    ['Cuna', undefined, false],
    ['Cama', 'provisional', false],
    [undefined, undefined, false],
  ] as const)(
    'sin identidad solo se muestra un borrador explícito de cuna (%s, %s)',
    (bedMode, identityStatus, visible) => {
      const clinicalCrib = DataFactory.createMockPatient('R1-cuna', {
        patientName: '   ',
        rut: '',
        bedMode,
        identityStatus,
      });
      const beds = {
        R1: DataFactory.createMockPatient('R1', { clinicalEpisodeId: 'mother-1', clinicalCrib }),
      };
      const rows = buildCensusBedRows({ visibleBeds: TEST_BEDS, beds });
      expect(rows.map(row => row.id)).toEqual(
        visible ? ['R1', 'R1-cuna', 'R2', 'E1'] : ['R1', 'R2', 'E1']
      );
    }
  );

  it('una cama histórica libre aparece solo por la cuna que sigue ocupada', () => {
    const allBeds: BedDefinition[] = [{ ...TEST_BEDS[2], activationMode: 'historical' }];
    const clinicalCrib = DataFactory.createMockPatient('E1-cuna');
    const beds = {
      E1: DataFactory.createMockPatient('E1', { patientName: '', rut: '', clinicalCrib }),
    };
    const visibleBeds = buildVisibleBeds({ allBeds, activeExtraBeds: [], beds });
    expect(buildCensusBedRows({ visibleBeds, beds })).toMatchObject([
      { kind: 'occupied', id: 'E1-cuna', isSubRow: true, data: clinicalCrib },
    ]);
    expect(buildVisibleBeds({ allBeds, activeExtraBeds: [], beds: {} })).toEqual([]);
  });
});
