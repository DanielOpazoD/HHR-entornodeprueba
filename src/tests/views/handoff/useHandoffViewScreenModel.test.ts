// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook as renderHookBare } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';

import { useHandoffViewScreenModel } from '@/features/handoff/hooks/useHandoffViewScreenModel';
import type { UseUIStateReturn } from '@/hooks/useAppState';
import { createAuditWrapper, createTestAuditValue } from '@/tests/support/auditTestContext';
import {
  CensusTestHarness,
  createCensusTestDailyRecordValue,
  createCensusTestUIValue,
} from '@/tests/support/censusTestHarness';
import { createStaffWrapper, createTestStaffValue } from '@/tests/support/staffTestContext';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import type { ShiftType } from '@/types/domain/dailyRecord';

vi.unmock('@/context/AuditContext');
vi.unmock('@/context/StaffContext');

const mockLogDebouncedEvent = vi.fn();
const mockLogViewEvent = vi.fn();
const mockLogHandoffNovedadesModified = vi.fn();
const mockPatch = vi.fn().mockResolvedValue(undefined);
const mockSuccess = vi.fn();
const mockError = vi.fn();

const auditValue = createTestAuditValue({
  logDebouncedEvent: mockLogDebouncedEvent,
  logViewEvent: mockLogViewEvent,
  logHandoffNovedadesModified: mockLogHandoffNovedadesModified,
  userId: 'test-user',
});
const staffValue = createTestStaffValue({ nursesList: ['Enfermera A'] });

const bedActions = {
  updatePatient: vi.fn(),
  updatePatientMultiple: vi.fn(() => Promise.resolve(true)),
  updateClinicalCrib: vi.fn(),
  updateClinicalCribMultiple: vi.fn(() => Promise.resolve(true)),
};

const patient = (overrides: Partial<PatientData>): PatientData =>
  ({
    patientName: 'Paciente Prueba',
    rut: '12.345.678-5',
    admissionDate: '2025-01-01',
    admissionTime: '09:00',
    isBlocked: false,
    ...overrides,
  }) as PatientData;

const buildRecord = (overrides: Partial<DailyRecord> = {}): DailyRecord =>
  ({
    date: '2025-01-02',
    beds: {
      R1: patient({
        bedId: 'R1',
        handoffNoteDayShift: 'Nota día',
        handoffNoteNightShift: 'Nota noche',
        clinicalCrib: patient({
          patientName: 'RN Prueba',
          rut: '11.111.111-1',
          handoffNoteNightShift: 'Nota cuna',
        }),
      }),
    },
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '',
    nursesDayShift: ['Enfermera Día'],
    nursesNightShift: ['Enfermera Noche'],
    handoffNightReceives: ['Enfermera Recibe'],
    tensDayShift: ['TENS Día'],
    tensNightShift: ['TENS Noche'],
    activeExtraBeds: [],
    ...overrides,
  }) as DailyRecord;

const ui = createCensusTestUIValue({ success: mockSuccess, error: mockError });
// One set of actions for the whole file: only the record changes between renders.
const dailyRecordActions = createCensusTestDailyRecordValue({
  record: null,
  overrides: {
    ...bedActions,
    saveAndUpdate: vi.fn().mockResolvedValue(undefined),
    patchRecord: mockPatch,
  },
});
let dailyRecord = dailyRecordActions;
const setRecord = (record: DailyRecord | null) => {
  dailyRecord = {
    ...dailyRecordActions,
    record,
    bootstrapPhase: record ? 'record_ready' : 'confirmed_empty',
  };
};

// Read on every render, so a rerender after `setRecord` sees the new record.
const censusWrapper = ({ children }: { children: ReactNode }) =>
  createElement(CensusTestHarness, { ui, dailyRecord }, children);
const wrapper = createAuditWrapper(auditValue, createStaffWrapper(staffValue, censusWrapper));
const renderHook = <Result>(callback: () => Result) => renderHookBare(callback, { wrapper });

const renderScreen = (selectedShift: ShiftType, readOnly = false) =>
  renderHook(() =>
    useHandoffViewScreenModel({
      readOnly,
      ui: { selectedShift, setSelectedShift: vi.fn() } as unknown as UseUIStateReturn,
    })
  );

describe('useHandoffViewScreenModel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setRecord(buildRecord());
  });

  afterEach(() => {
    document.title = 'Hospital Hanga Roa';
  });

  it('seeds both shifts on a day edit when night has not diverged and audits in 30 s bursts', () => {
    const record = buildRecord();
    record.beds.R1.handoffNoteNightShift = 'Nota día';
    setRecord(record);
    const { result } = renderScreen('day');

    act(() => result.current.handleNursingNoteChange('R1', 'Nueva nota', false));

    expect(bedActions.updatePatientMultiple).toHaveBeenCalledWith('R1', {
      handoffNoteDayShift: 'Nueva nota',
      handoffNoteNightShift: 'Nueva nota',
    });
    expect(bedActions.updatePatient).not.toHaveBeenCalled();
    expect(mockLogDebouncedEvent).toHaveBeenCalledWith(
      'NURSE_HANDOFF_MODIFIED',
      'patient',
      'R1',
      {
        patientName: 'Paciente Prueba',
        shift: 'day',
        note: 'Nueva nota',
        changes: { handoffNoteDayShift: { old: 'Nota día', new: 'Nueva nota' } },
      },
      '12.345.678-5',
      '2025-01-02',
      undefined,
      30000
    );
  });

  it('preserves a divergent night note when editing the day shift', () => {
    const { result } = renderScreen('day');

    act(() => result.current.handleNursingNoteChange('R1', 'Corrección día', false));

    expect(bedActions.updatePatientMultiple).toHaveBeenCalledWith('R1', {
      handoffNoteDayShift: 'Corrección día',
    });
  });

  it('ignores a stale day-scoped note callback after navigating to another date', () => {
    const ui = { selectedShift: 'day' as ShiftType, setSelectedShift: vi.fn() };
    const { result, rerender } = renderHook(() =>
      useHandoffViewScreenModel({
        readOnly: false,
        ui: ui as unknown as UseUIStateReturn,
      })
    );
    const staleHandler = result.current.handleNursingNoteChange;

    setRecord(buildRecord({ date: '2025-01-03' }));
    rerender();

    act(() => staleHandler('R1', 'Texto del día anterior', false));

    expect(bedActions.updatePatientMultiple).not.toHaveBeenCalled();
  });

  it('saves a night note only to the night shift, for the bed and for its crib', () => {
    const { result } = renderScreen('night');

    act(() => result.current.handleNursingNoteChange('R1', 'Noche nueva', false));
    act(() => result.current.handleNursingNoteChange('R1', 'Cuna nueva', true));

    expect(bedActions.updatePatientMultiple).toHaveBeenCalledWith('R1', {
      handoffNoteNightShift: 'Noche nueva',
    });
    expect(bedActions.updateClinicalCribMultiple).toHaveBeenCalledWith('R1', {
      handoffNoteNightShift: 'Cuna nueva',
    });
    expect(bedActions.updateClinicalCrib).not.toHaveBeenCalled();
    expect(mockLogDebouncedEvent).toHaveBeenLastCalledWith(
      'NURSE_HANDOFF_MODIFIED',
      'patient',
      'R1',
      {
        patientName: 'RN Prueba',
        shift: 'night',
        note: 'Cuna nueva',
        changes: { handoffNoteNightShift: { old: 'Nota cuna', new: 'Cuna nueva' } },
      },
      '11.111.111-1',
      '2025-01-02',
      undefined,
      30000
    );
  });

  it('ignores all handoff actions captured before switching census dates', async () => {
    const { result, rerender } = renderScreen('day');
    const old = result.current;
    setRecord(
      buildRecord({
        date: '2025-01-03',
        beds: {
          R1: patient({
            clinicalEvents: [
              { id: 'evt-1', name: 'Evento', date: '2025-01-03', note: '', createdAt: '' },
            ],
          }),
        },
      })
    );
    rerender();
    old.updateHandoffNovedades('day', 'Texto anterior');
    old.updateHandoffChecklist('day', 'escalaBraden', true);
    old.updateHandoffReceives('night', ['Turno previo']);
    old.handleNursingNoteChange('R1', 'Nota anterior');
    old.handleNursingNoteChange('R1', 'Nota anterior', true);
    await old.clinicalEventActions.onAdd?.('R1', { name: 'Evento', date: '2025-01-02', note: '' });
    old.clinicalEventActions.onUpdate?.('R1', 'evt-1', { note: 'Anterior' });
    await old.clinicalEventActions.onDelete?.('R1', 'evt-1');
    expect(mockPatch).not.toHaveBeenCalled();
    expect(bedActions.updatePatientMultiple).not.toHaveBeenCalled();
    expect(bedActions.updateClinicalCribMultiple).not.toHaveBeenCalled();
    expect(mockLogDebouncedEvent).not.toHaveBeenCalled();
    expect(mockLogHandoffNovedadesModified).not.toHaveBeenCalled();
  });

  it('adds and deletes clinical events, tells the person it worked and audits both', async () => {
    const { result } = renderScreen('day');

    await act(async () => {
      await result.current.clinicalEventActions.onAdd?.('R1', {
        name: 'Broncoscopía',
        date: '2025-01-02',
        note: '',
      });
    });

    expect(bedActions.updatePatientMultiple).toHaveBeenCalledWith('R1', {
      clinicalEvents: [
        expect.objectContaining({
          name: 'Broncoscopía',
          id: expect.any(String),
          createdAt: expect.any(String),
        }),
      ],
    });
    expect(mockSuccess).toHaveBeenCalledWith(
      'Evento agregado',
      'Se ha registrado el evento: Broncoscopía'
    );
    expect(mockLogDebouncedEvent).toHaveBeenCalledWith(
      'CLINICAL_EVENT_ADDED',
      'patient',
      'R1',
      { event: 'Broncoscopía' },
      'R1',
      '2025-01-02',
      undefined,
      10000
    );

    setRecord(
      buildRecord({
        beds: {
          R1: patient({
            clinicalEvents: [
              { id: 'evt-1', name: 'Cirugía', date: '2025-01-02', note: '', createdAt: '' },
            ],
          }),
        },
      })
    );
    const { result: withEvent } = renderScreen('day');
    await act(async () => {
      await withEvent.current.clinicalEventActions.onDelete?.('R1', 'evt-1');
    });

    expect(bedActions.updatePatientMultiple).toHaveBeenLastCalledWith('R1', {
      clinicalEvents: [],
    });
    expect(mockLogDebouncedEvent).toHaveBeenLastCalledWith(
      'CLINICAL_EVENT_DELETED',
      'patient',
      'R1',
      { event: 'Cirugía' },
      'R1',
      '2025-01-02',
      undefined,
      10000
    );
  });

  it('does not show success toast or emit audit when adding or deleting a clinical event is rejected', async () => {
    bedActions.updatePatientMultiple.mockResolvedValueOnce(false);
    const { result } = renderScreen('day');

    await act(async () => {
      await result.current.clinicalEventActions.onAdd?.('R1', {
        name: 'Endoscopía',
        date: '2025-01-02',
        note: '',
      });
    });

    expect(mockSuccess).not.toHaveBeenCalled();
    expect(mockLogDebouncedEvent).not.toHaveBeenCalled();

    setRecord(
      buildRecord({
        beds: {
          R1: patient({
            clinicalEvents: [
              { id: 'evt-1', name: 'Cirugía', date: '2025-01-02', note: '', createdAt: '' },
            ],
          }),
        },
      })
    );
    bedActions.updatePatientMultiple.mockResolvedValueOnce(false);
    const { result: withEvent } = renderScreen('day');

    await act(async () => {
      await withEvent.current.clinicalEventActions.onDelete?.('R1', 'evt-1');
    });

    expect(mockLogDebouncedEvent).not.toHaveBeenCalled();
  });

  it('offers no clinical event actions on a read-only screen', () => {
    const { result } = renderScreen('day', true);

    expect(result.current.readOnly).toBe(true);
    expect(result.current.clinicalEventActions.onAdd).toBeUndefined();
    expect(result.current.clinicalEventActions.onUpdate).toBeUndefined();
    expect(result.current.clinicalEventActions.onDelete).toBeUndefined();
  });

  it('takes the staff lists of each shift from the census staffing', () => {
    const { result: day } = renderScreen('day');
    expect(day.current.deliversList).toEqual(['Enfermera Día']);
    expect(day.current.receivesList).toEqual(['Enfermera Noche']);
    expect(day.current.tensList).toEqual(['TENS Día']);
    expect(day.current.noteField).toBe('handoffNoteDayShift');

    const { result: night } = renderScreen('night');
    expect(night.current.deliversList).toEqual(['Enfermera Noche']);
    expect(night.current.receivesList).toEqual(['Enfermera Recibe']);
    expect(night.current.tensList).toEqual(['TENS Noche']);
    expect(night.current.noteField).toBe('handoffNoteNightShift');
  });

  it('shows an extra bed only while it is active, and nothing without a record', () => {
    const { result: inactive } = renderScreen('day');
    const inactiveIds = inactive.current.visibleBeds.map(bed => bed.id);
    expect(inactiveIds).toContain('R1');
    expect(inactiveIds).not.toContain('BOX1');
    expect(inactive.current.shouldShowPatient('R1')).toBe(true);

    setRecord(buildRecord({ activeExtraBeds: ['BOX1'] }));
    const { result: active } = renderScreen('day');
    expect(active.current.visibleBeds.map(bed => bed.id)).toContain('BOX1');

    setRecord(null);
    const { result: empty } = renderScreen('day');
    expect(empty.current.visibleBeds).toEqual([]);
    expect(empty.current.shouldShowPatient('R1')).toBe(false);
    expect(empty.current.deliversList).toEqual([]);
    expect(empty.current.tensList).toEqual([]);
  });

  it('records the handoff view once and names the browser tab after the shift and day', () => {
    renderScreen('night');

    expect(mockLogViewEvent).toHaveBeenCalledTimes(1);
    expect(mockLogViewEvent).toHaveBeenCalledWith(
      'VIEW_NURSING_HANDOFF',
      'dailyRecord',
      '2025-01-02',
      { view: 'nursing_handoff', shift: 'night' },
      undefined,
      '2025-01-02',
      undefined
    );
    expect(document.title).toBe('TN 02-01-2025');
  });

  it('keeps derived lists and mutation handlers stable across bed note updates while reading the latest record', () => {
    const initialRecord = buildRecord();
    setRecord(initialRecord);
    const ui = { selectedShift: 'day' as ShiftType, setSelectedShift: vi.fn() };
    const { result, rerender } = renderHook(() =>
      useHandoffViewScreenModel({
        readOnly: false,
        ui: ui as unknown as UseUIStateReturn,
      })
    );

    const firstVisibleBeds = result.current.visibleBeds;
    const firstDeliversList = result.current.deliversList;
    const firstReceivesList = result.current.receivesList;
    const firstTensList = result.current.tensList;
    const firstHandleNoteChange = result.current.handleNursingNoteChange;
    const firstClinicalEventActions = result.current.clinicalEventActions;

    // Simulate editing bed R1's note (new record & beds reference, same staffing/layout slices).
    const updatedBedRecord: DailyRecord = {
      ...initialRecord,
      beds: {
        ...initialRecord.beds,
        R1: {
          ...initialRecord.beds.R1,
          handoffNoteDayShift: 'Nota actualizada',
        },
      },
    };
    setRecord(updatedBedRecord);
    rerender();

    expect(result.current.visibleBeds).toBe(firstVisibleBeds);
    expect(result.current.deliversList).toBe(firstDeliversList);
    expect(result.current.receivesList).toBe(firstReceivesList);
    expect(result.current.tensList).toBe(firstTensList);
    expect(result.current.handleNursingNoteChange).toBe(firstHandleNoteChange);
    expect(result.current.clinicalEventActions).toBe(firstClinicalEventActions);

    // Invoking the stable callback immediately after rerender reads the newest note as oldNote.
    act(() => result.current.handleNursingNoteChange('R1', 'Tercera nota', false));
    expect(mockLogDebouncedEvent).toHaveBeenLastCalledWith(
      'NURSE_HANDOFF_MODIFIED',
      'patient',
      'R1',
      expect.objectContaining({
        changes: {
          handoffNoteDayShift: { old: 'Nota actualizada', new: 'Tercera nota' },
        },
      }),
      '12.345.678-5',
      '2025-01-02',
      undefined,
      30000
    );

    // Updating a non-bed slice also keeps shouldShowPatient stable.
    const shouldShowBeforeNovedades = result.current.shouldShowPatient;
    setRecord({
      ...updatedBedRecord,
      handoffNovedadesDayShift: 'Sin incidencias',
    });
    rerender();

    expect(result.current.shouldShowPatient).toBe(shouldShowBeforeNovedades);
  });

  it('edits only the selected event immutably and skips writes for events already removed', async () => {
    const event = { id: 'one', name: 'Control', date: '2025-01-02', createdAt: '', note: 'Antes' };
    const other = { ...event, id: 'two' };
    const clinicalEvents = [event, other];
    setRecord(buildRecord({ beds: { R1: patient({ clinicalEvents }) } }));
    const { result } = renderScreen('day');
    const actions = result.current.clinicalEventActions;
    actions.onUpdate?.('R1', 'one', { note: 'Después' });
    expect(bedActions.updatePatientMultiple).toHaveBeenCalledWith('R1', {
      clinicalEvents: [{ ...event, note: 'Después' }, other],
    });
    expect(event.note).toBe('Antes');
    actions.onUpdate?.('R1', 'removed', { note: 'Sin cambio' });
    await actions.onDelete?.('R1', 'removed');
    expect(bedActions.updatePatientMultiple).toHaveBeenCalledTimes(1);
    expect(mockLogDebouncedEvent).not.toHaveBeenCalled();
  });
});
