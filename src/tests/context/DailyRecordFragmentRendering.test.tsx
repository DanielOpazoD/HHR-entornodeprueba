// @vitest-environment jsdom
import { memo } from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  DailyRecordProvider,
  useDailyRecordBeds,
  useDailyRecordBedActions,
  useDailyRecordDayActions,
  useDailyRecordPersistenceActions,
  useDailyRecordRecordReader,
  useDailyRecordSyncStateReader,
  useDailyRecordBootstrapPhase,
  useDailyRecordMeta,
  useDailyRecordMovements,
  useDailyRecordRecord,
  useDailyRecordStaff,
  useDailyRecordSync,
} from '@/context/DailyRecordContext';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordContextType } from '@/context/dailyRecordContextContracts';
import { DataFactory } from '@/tests/factories/DataFactory';

const contextValue = (record: DailyRecord | null): DailyRecordContextType =>
  ({
    record,
    syncStatus: 'saved',
    lastSyncTime: null,
    bootstrapPhase: 'record_ready',
  }) as DailyRecordContextType;

const mountProbe = () => {
  const counts = {
    meta: vi.fn(),
    staff: vi.fn(),
    movements: vi.fn(),
    census: vi.fn(),
    beds: vi.fn(),
    record: vi.fn(),
  };
  const Meta = memo(function Meta() {
    counts.meta(useDailyRecordMeta());
    return null;
  });
  const Staff = memo(function Staff() {
    counts.staff(useDailyRecordStaff());
    return null;
  });
  const Movements = memo(function Movements() {
    counts.movements(useDailyRecordMovements());
    return null;
  });
  const Census = memo(function Census() {
    const meta = useDailyRecordMeta();
    const movements = useDailyRecordMovements();
    counts.census({
      recordDate: meta?.date || '',
      discharges: movements?.discharges,
      transfers: movements?.transfers,
      cma: movements?.cma,
    });
    return null;
  });
  const Beds = memo(function Beds() {
    counts.beds(useDailyRecordBeds());
    return null;
  });
  const FullRecord = memo(function FullRecord() {
    counts.record(useDailyRecordRecord());
    return null;
  });
  const children = (
    <>
      <Meta />
      <Staff />
      <Movements />
      <Census />
      <Beds />
      <FullRecord />
    </>
  );
  const renderProvider = (record: DailyRecord | null) => (
    <DailyRecordProvider value={contextValue(record)}>{children}</DailyRecordProvider>
  );
  let record = DataFactory.createMockDailyRecord('2026-10-01');
  const view = render(renderProvider(record));
  return {
    counts,
    record,
    update: (next: DailyRecord | null) => {
      if (next) record = next;
      view.rerender(renderProvider(next));
    },
  };
};

describe('daily record fragment rendering with the real provider', () => {
  it('keeps staff and movements stable across twenty bed/revision edits, while beds and full data update', () => {
    const { counts, record, update } = mountProbe();
    const bedId = Object.keys(record.beds)[0];
    for (let i = 1; i <= 20; i++) {
      update({
        ...record,
        lastUpdated: `2026-10-01T12:00:${String(i).padStart(2, '0')}Z`,
        beds: { ...record.beds, [bedId]: { ...record.beds[bedId], patientName: `Synthetic ${i}` } },
      });
    }
    expect(counts.staff).toHaveBeenCalledTimes(1);
    expect(counts.movements).toHaveBeenCalledTimes(1);
    expect(counts.census).toHaveBeenCalledTimes(1);
    expect(counts.beds).toHaveBeenCalledTimes(21);
    expect(counts.record).toHaveBeenCalledTimes(21);
    expect(counts.record.mock.lastCall?.[0].lastUpdated).toBe('2026-10-01T12:00:20Z');
  });

  it.each(['nursesDayShift', 'nursesNightShift', 'tensDayShift', 'tensNightShift'] as const)(
    'publishes changed %s without notifying movements',
    field => {
      const { counts, record, update } = mountProbe();
      update({ ...record, [field]: ['changed'] });
      expect(counts.staff.mock.lastCall?.[0][field]).toEqual(['changed']);
      expect(counts.staff).toHaveBeenCalledTimes(2);
      expect(counts.movements).toHaveBeenCalledTimes(1);
    }
  );

  it('publishes extra beds through metadata without refreshing staffing or movements', () => {
    const { counts, record, update } = mountProbe();
    update({ ...record, activeExtraBeds: ['E1'] });
    expect(counts.meta.mock.lastCall?.[0].activeExtraBeds).toEqual(['E1']);
    expect(counts.staff).toHaveBeenCalledTimes(1);
    expect(counts.movements).toHaveBeenCalledTimes(1);
  });

  it('publishes detailed staffing changes', () => {
    const { counts, record, update } = mountProbe();
    const staffingDetailsV1: NonNullable<DailyRecord['staffingDetailsV1']> = {
      day: { nurses: [], tens: [] },
      night: { nurses: [], tens: [] },
    };
    update({ ...record, staffingDetailsV1 });
    expect(counts.staff).toHaveBeenCalledTimes(2);
    expect(counts.staff.mock.lastCall?.[0].staffingDetailsV1).toBe(staffingDetailsV1);
  });

  it('publishes each movement collection and filters tombstones', () => {
    const { counts, record, update } = mountProbe();
    const next = {
      ...record,
      discharges: [DataFactory.createMockDischarge({ id: 'd' })],
      transfers: [DataFactory.createMockTransfer({ id: 't' })],
      cma: [DataFactory.createMockCMA({ id: 'c' })],
    };
    update(next);
    expect(counts.census.mock.lastCall?.[0]).toMatchObject({
      recordDate: record.date,
      discharges: [{ id: 'd' }],
      transfers: [{ id: 't' }],
      cma: [{ id: 'c' }],
    });
    update({
      ...next,
      discharges: next.discharges.map(x => ({ ...x, deletedAt: '2026-10-01T12:00:00Z' })),
    });
    expect(counts.census.mock.lastCall?.[0].discharges).toEqual([]);
    update({
      ...next,
      transfers: next.transfers.map(x => ({ ...x, deletedAt: '2026-10-01T12:00:00Z' })),
    });
    expect(counts.census.mock.lastCall?.[0].transfers).toEqual([]);
    update({ ...next, cma: next.cma.map(x => ({ ...x, deletedAt: '2026-10-01T12:00:00Z' })) });
    expect(counts.census.mock.lastCall?.[0].cma).toEqual([]);
  });

  it('updates the movement date and clears/restores fragments on a missing day', () => {
    const { counts, record, update } = mountProbe();
    update({ ...record, date: '2026-10-02' });
    expect(counts.census.mock.lastCall?.[0].recordDate).toBe('2026-10-02');
    update(null);
    expect(counts.staff.mock.lastCall?.[0]).toBeNull();
    expect(counts.movements.mock.lastCall?.[0]).toBeNull();
    expect(counts.census.mock.lastCall?.[0]).toMatchObject({
      recordDate: '',
      discharges: undefined,
    });
    update(record);
    expect(counts.census.mock.lastCall?.[0].recordDate).toBe(record.date);
  });

  it('keeps useDailyRecordRecord and useDailyRecordBootstrapPhase isolated from syncStatus and lastSyncTime ticks', () => {
    const recordSpy = vi.fn();
    const bootstrapSpy = vi.fn();
    const syncSpy = vi.fn();
    const RecordOnly = memo(function RecordOnly() {
      recordSpy(useDailyRecordRecord()?.date ?? null);
      return null;
    });
    const BootstrapOnly = memo(function BootstrapOnly() {
      bootstrapSpy(useDailyRecordBootstrapPhase());
      return null;
    });
    const SyncOnly = memo(function SyncOnly() {
      syncSpy(useDailyRecordSync().syncStatus);
      return null;
    });

    const record = DataFactory.createMockDailyRecord('2026-10-01');
    const children = (
      <>
        <RecordOnly />
        <BootstrapOnly />
        <SyncOnly />
      </>
    );

    const view = render(
      <DailyRecordProvider value={contextValue(record)}>{children}</DailyRecordProvider>
    );
    view.rerender(
      <DailyRecordProvider
        value={{ ...contextValue(record), syncStatus: 'saving', lastSyncTime: new Date(1000) }}
      >
        {children}
      </DailyRecordProvider>
    );
    view.rerender(
      <DailyRecordProvider
        value={{ ...contextValue(record), syncStatus: 'saved', lastSyncTime: new Date(2000) }}
      >
        {children}
      </DailyRecordProvider>
    );
    view.rerender(
      <DailyRecordProvider
        value={{ ...contextValue(record), syncStatus: 'idle', lastSyncTime: new Date(2000) }}
      >
        {children}
      </DailyRecordProvider>
    );

    expect(recordSpy).toHaveBeenCalledTimes(1);
    expect(bootstrapSpy).toHaveBeenCalledTimes(1);
    expect(syncSpy).toHaveBeenCalledTimes(4);
  });
});

it('only notifies the action group that changed and keeps committed readers current', () => {
  const calls = { day: vi.fn(), beds: vi.fn(), persistence: vi.fn(), readers: vi.fn() };
  function Day() {
    calls.day(useDailyRecordDayActions());
    return null;
  }
  function Beds() {
    calls.beds(useDailyRecordBedActions());
    return null;
  }
  function Save() {
    calls.persistence(useDailyRecordPersistenceActions());
    return null;
  }
  function Readers() {
    calls.readers(useDailyRecordRecordReader(), useDailyRecordSyncStateReader());
    return null;
  }
  const children = (
    <>
      <Day />
      <Beds />
      <Save />
      <Readers />
    </>
  );
  const provider = (value: DailyRecordContextType) => (
    <DailyRecordProvider value={value}>{children}</DailyRecordProvider>
  );
  let value = contextValue(null);
  const view = render(provider(value));
  const [readRecord, readSync] = calls.readers.mock.calls[0];
  for (let i = 0; i < 20; i++) {
    value = { ...value, refresh: vi.fn() };
    view.rerender(provider(value));
  }
  value = { ...value, updatePatient: vi.fn() };
  view.rerender(provider(value));
  value = { ...value, patchRecord: vi.fn() };
  view.rerender(provider(value));
  value = {
    ...value,
    record: DataFactory.createMockDailyRecord('2026-10-03'),
    syncStatus: 'saving',
    hasSaveException: true,
  };
  view.rerender(provider(value));
  expect(readRecord()).toBe(value.record);
  expect(readSync()).toEqual({ syncStatus: 'saving', hasSaveException: true });
  expect(calls.day.mock.lastCall?.[0].refresh).toBe(value.refresh);
  expect(calls.beds.mock.lastCall?.[0].updatePatient).toBe(value.updatePatient);
  expect(calls.persistence.mock.lastCall?.[0].patchRecord).toBe(value.patchRecord);
  expect(calls.day).toHaveBeenCalledTimes(21);
  expect(calls.beds).toHaveBeenCalledTimes(2);
  expect(calls.persistence).toHaveBeenCalledTimes(2);
  expect(calls.readers).toHaveBeenCalledTimes(1);
});
