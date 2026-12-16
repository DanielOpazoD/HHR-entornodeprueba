import { describe, expect, it } from 'vitest';
import {
  buildMovementsSummaryViewModel,
  resolveTransferEscortLabel,
} from '@/features/handoff/controllers/movementsSummaryController';
import { resolveTransferDestinationLabel } from '@/domain/handoff/handoffReport';
import { DataFactory } from '@/tests/factories/DataFactory';

describe('Resumen de movimientos de enfermería', () => {
  it('separa ambos turnos sin duplicar movimientos ni perder el orden de registro', () => {
    const dayStart = DataFactory.createMockDischarge({ time: '08:00' });
    const nightStart = DataFactory.createMockDischarge({ time: '20:00' });
    const legacy = DataFactory.createMockDischarge({ time: undefined });
    const dayEnd = DataFactory.createMockDischarge({ time: '19:59' });
    const nightEnd = DataFactory.createMockDischarge({ time: '07:59' });
    const morning = DataFactory.createMockTransfer({ time: '06:30' });
    const noon = DataFactory.createMockTransfer({ time: '12:00' });
    const evening = DataFactory.createMockTransfer({ time: '23:45' });
    const untimed = DataFactory.createMockTransfer({ time: '' });
    const cma = DataFactory.createMockCMA();
    const record = {
      discharges: [dayStart, nightStart, legacy, dayEnd, nightEnd],
      transfers: [morning, noon, evening, untimed],
      cma: [cma],
    };

    const day = buildMovementsSummaryViewModel({ record, selectedShift: 'day' });
    const night = buildMovementsSummaryViewModel({ record, selectedShift: 'night' });
    expect(day.discharges.items).toEqual([dayStart, legacy, dayEnd]);
    expect(night.discharges.items).toEqual([nightStart, nightEnd]);
    expect(day.transfers.items).toEqual([noon, untimed]);
    expect(night.transfers.items).toEqual([morning, evening]);
    expect(day.cma.items).toEqual([cma]);
    expect(night.cma.items).toEqual([]);
  });

  it.each(['2026-03-14', '2026-12-25'])('aplica el comienzo de turno no hábil el %s', date => {
    const record = {
      date,
      transfers: ['08:59', '09:00', '19:59', '20:00'].map(time =>
        DataFactory.createMockTransfer({ time })
      ),
    };
    expect(
      buildMovementsSummaryViewModel({ record, selectedShift: 'day' }).transfers.items.map(
        t => t.time
      )
    ).toEqual(['09:00', '19:59']);
  });

  it.each(['day', 'night'] as const)('excluye los movimientos eliminados en %s', selectedShift => {
    const deletedAt = '2026-03-29T19:00:00Z';
    const time = selectedShift === 'day' ? '10:30' : '22:00';
    const record = {
      discharges: [DataFactory.createMockDischarge({ deletedAt, time })],
      transfers: [DataFactory.createMockTransfer({ deletedAt, time })],
      cma: [DataFactory.createMockCMA({ deletedAt })],
    };
    const summary = buildMovementsSummaryViewModel({ record, selectedShift });
    expect(summary.discharges.items).toEqual([]);
    expect(summary.transfers.items).toEqual([]);
    expect(summary.cma.items).toEqual([]);
  });

  it.each([
    [
      'day',
      'No hay altas registradas en este turno.',
      'No hay traslados registrados en este turno.',
      'No hay pacientes de CMA hoy.',
    ],
    [
      'night',
      'No hay altas registradas durante la noche.',
      'No hay traslados registrados durante la noche.',
      'CMA solo aplica para turno de día.',
    ],
  ] as const)(
    'muestra los avisos del turno %s con listas vacías o ausentes',
    (selectedShift, discharges, transfers, cma) => {
      for (const record of [{}, { discharges: [], transfers: [], cma: [] }]) {
        expect(buildMovementsSummaryViewModel({ record, selectedShift })).toEqual({
          discharges: { items: [], emptyMessage: discharges },
          transfers: { items: [], emptyMessage: transfers },
          cma: { items: [], emptyMessage: cma },
        });
      }
    }
  );
});

describe('Traslados', () => {
  it.each([
    ['Hospital Base', 'Otro centro', 'Hospital Base'],
    ['Otro', 'Clínica', 'Clínica'],
    ['Otro', '', 'Otro'],
    ['Otro', undefined, 'Otro'],
  ] as const)('destino %s con alternativa %s', (receivingCenter, receivingCenterOther, label) => {
    expect(resolveTransferDestinationLabel({ receivingCenter, receivingCenterOther })).toBe(label);
  });

  it.each([
    ['Aerocardal', 'Médico', '-'],
    ['Ambulancia', 'Médico', 'Médico'],
    ['Ambulancia', undefined, '-'],
    ['Ambulancia', '', '-'],
  ] as const)('acompañante de %s con valor %s', (evacuationMethod, transferEscort, label) => {
    expect(resolveTransferEscortLabel({ evacuationMethod, transferEscort })).toBe(label);
  });
});
