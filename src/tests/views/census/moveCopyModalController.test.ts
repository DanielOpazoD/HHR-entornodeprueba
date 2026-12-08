import { describe, expect, it } from 'vitest';
import {
  addDaysToIsoDate,
  buildMoveCopyDateOptions,
  resolveMoveCopyBedOptions,
  resolveMoveCopyBaseDate,
  resolveMoveCopySourceBedName,
} from '@/features/census/components/movements/moveCopyModalController';
import { CensusManager } from '@/domain/CensusManager';
import { BEDS } from '@/constants/beds';
import { DataFactory } from '@/tests/factories/DataFactory';

describe('moveCopyModalController', () => {
  it('adds days against a domain base date and preserves month/year boundaries', () => {
    expect(addDaysToIsoDate('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDaysToIsoDate('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('builds ayer/hoy/manana options using the provided base date', () => {
    const options = buildMoveCopyDateOptions('2026-02-13');
    expect(options.map(option => option.isoDate)).toEqual([
      '2026-02-12',
      '2026-02-13',
      '2026-02-14',
    ]);
    expect(options.map(option => option.label)).toEqual(['Ayer', 'Hoy', 'Mañana']);
    expect(options.map(option => option.displayDate)).toEqual(['12-02', '13-02', '14-02']);
  });

  it('falls back to fallback date when current record date is invalid', () => {
    expect(resolveMoveCopyBaseDate('invalid-date', '2026-02-15')).toBe('2026-02-15');
    expect(resolveMoveCopyBaseDate('2026-02-31', '2026-02-15')).toBe('2026-02-15');
    expect(resolveMoveCopyBaseDate(' 2026-02-14 ', '2026-02-15')).toBe('2026-02-14');
    expect(resolveMoveCopyBaseDate(undefined, '2026-02-15')).toBe('2026-02-15');
    expect(resolveMoveCopyBaseDate('2026-02-14', '2026-02-15')).toBe('2026-02-14');
  });

  it('keeps input unchanged when addDays receives malformed iso date', () => {
    expect(addDaysToIsoDate('2026/02/14', 1)).toBe('2026/02/14');
    expect(addDaysToIsoDate('2026-02-31', -1)).toBe('2026-02-31');
  });

  it('resolves source bed name and builds bed options filtering source bed', () => {
    const currentRecord = DataFactory.createMockDailyRecord('2026-02-13', {
      activeExtraBeds: ['E1', 'CMA_R1', 'BOX1'],
    });

    expect(resolveMoveCopySourceBedName(BEDS, 'R1')).toBe('R1');
    expect(resolveMoveCopySourceBedName(BEDS, 'UNKNOWN')).toBe('');

    const options = resolveMoveCopyBedOptions({
      allBeds: BEDS,
      currentRecord,
      targetRecord: currentRecord,
      sourceBedId: 'R1',
      targetBedId: 'R2',
    });

    expect(options.some(option => option.id === 'R1')).toBe(false);
    expect(options.some(option => option.id === 'E1')).toBe(false);
    expect(options.map(option => option.id)).toEqual(expect.arrayContaining(['CMA_R1', 'BOX1']));
    expect(options.some(option => option.id === 'E2')).toBe(false);
    expect(options.find(option => option.id === 'R2')?.isSelected).toBe(true);
  });

  it('marks occupied beds as disabled and free beds as enabled', () => {
    const targetRecord = DataFactory.createMockDailyRecord('2026-02-14', {
      beds: {
        ...DataFactory.createMockDailyRecord('2026-02-14').beds,
        R3: DataFactory.createMockPatient('R3', { patientName: 'Paciente ocupado' }),
      },
    });
    const currentRecord = DataFactory.createMockDailyRecord('2026-02-13');

    const options = resolveMoveCopyBedOptions({
      allBeds: BEDS,
      currentRecord,
      targetRecord,
      sourceBedId: 'R1',
      targetBedId: null,
    });

    expect(options.find(option => option.id === 'R3')).toMatchObject({
      isOccupied: true,
      isUnverified: false,
      isDisabled: true,
      statusLabel: 'Ocupada',
    });
    expect(options.find(option => option.id === 'R2')).toMatchObject({
      isOccupied: false,
      isUnverified: false,
      isDisabled: false,
      statusLabel: 'Libre',
    });
  });

  it('marks beds as Sin verificar instead of Libre when availability is unverified and targetRecord is null', () => {
    const currentRecord = DataFactory.createMockDailyRecord('2026-02-13');

    const options = resolveMoveCopyBedOptions({
      allBeds: BEDS,
      currentRecord,
      targetRecord: null,
      selectedDate: '2026-02-14',
      sourceBedId: 'R1',
      targetBedId: 'R2',
      availabilityUnverified: true,
    });

    expect(options.find(option => option.id === 'R2')).toMatchObject({
      isOccupied: false,
      isUnverified: true,
      isDisabled: false,
      isSelected: true,
      statusLabel: 'Sin verificar',
    });
    expect(options.every(option => option.statusLabel === 'Sin verificar')).toBe(true);
  });

  it('allows selecting source bed only when copying to a different date', () => {
    const currentRecord = DataFactory.createMockDailyRecord('2026-02-13');

    const sameDayOptions = resolveMoveCopyBedOptions({
      allBeds: BEDS,
      currentRecord,
      targetRecord: currentRecord,
      selectedDate: '2026-02-13',
      sourceBedId: 'R1',
      targetBedId: null,
    });
    expect(sameDayOptions.some(option => option.id === 'R1')).toBe(false);

    const futureOptions = resolveMoveCopyBedOptions({
      allBeds: BEDS,
      currentRecord,
      targetRecord: DataFactory.createMockDailyRecord('2026-02-14'),
      selectedDate: '2026-02-14',
      sourceBedId: 'R1',
      targetBedId: null,
    });
    expect(futureOptions.some(option => option.id === 'R1')).toBe(true);
    expect(futureOptions.find(option => option.id === 'R1')?.isDisabled).toBe(false);
  });

  it('marks blocked destination beds as Bloqueada and disables selecting them', () => {
    const currentRecord = DataFactory.createMockDailyRecord('2026-02-13');
    currentRecord.beds.R2 = DataFactory.createMockPatient('R2', {
      patientName: '',
      isBlocked: true,
      blockedReason: 'Mantención',
    });

    const options = resolveMoveCopyBedOptions({
      allBeds: BEDS,
      currentRecord,
      targetRecord: currentRecord,
      selectedDate: '2026-02-13',
      sourceBedId: 'R1',
      targetBedId: null,
    });

    expect(options.find(option => option.id === 'R2')).toMatchObject({
      isBlocked: true,
      isDisabled: true,
      statusLabel: 'Bloqueada',
    });

    currentRecord.beds.R1 = DataFactory.createMockPatient('R1', { patientName: 'Paciente Uno' });
    expect(
      CensusManager.validateMovement(
        { type: 'move', sourceBedId: 'R1', targetBedId: 'R2' },
        currentRecord
      )
    ).toEqual({
      isValid: false,
      error: 'La cama de destino está bloqueada.',
    });
  });
});
