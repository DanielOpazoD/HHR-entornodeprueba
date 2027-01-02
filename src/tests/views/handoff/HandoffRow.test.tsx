/** @vitest-environment jsdom */
import '../../setup';
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render as rtlRender, screen } from '@testing-library/react';
import {
  HandoffBedCell,
  HandoffObservationsCell,
  HandoffRow,
} from '@/features/handoff/components/HandoffRow';
import { HandoffPatientTable } from '@/features/handoff/components/HandoffPatientTable';
import { DailyRecordProvider } from '@/context/DailyRecordContext';
import { buildStabilityRules } from '@/hooks/stabilityRulesController';
import {
  render,
  createMockPatient,
  createMockRecord,
  createMockDailyRecordContext,
} from '../../integration/setup';
import { PatientStatus } from '@/types/domain/patientClassification';
import { BedType, type BedDefinition } from '@/types/domain/beds';
import * as handoffViewController from '@/features/handoff/controllers/handoffViewController';
import { WoundCarePhotoRepository } from '@/features/wound-care/services/WoundCarePhotoRepository';
import { DEFAULT_ACTIVE_FEATURES_POLICY } from '@/shared/access/activeFeaturesPolicy';
import { resetActiveFeaturesPolicyStoreForTests } from '@/services/storage/activeFeaturesStore';

describe('HandoffRow', () => {
  const mockPatient = createMockPatient({
    patientName: 'Test Patient',
    pathology: 'Pathology Test',
    admissionDate: '2024-12-01',
    status: PatientStatus.GRAVE,
  });

  const defaultProps = {
    bedName: 'B1',
    bedType: 'Cama' as const,
    patient: mockPatient,
    reportDate: '2024-12-28',
    noteField: 'handoffNoteDayShift' as const,
    onNoteChange: vi.fn(),
    readOnly: false,
  };

  it('renders basic patient information', () => {
    render(
      <table>
        <tbody>
          <HandoffRow {...defaultProps} />
        </tbody>
      </table>
    );
    expect(screen.getByText('Test Patient')).toBeInTheDocument();
    expect(screen.getByText('B1')).toBeInTheDocument();
    expect(screen.getByText('Pathology Test')).toBeInTheDocument();
  });

  it('calculates and displays hospitalized days correctly', () => {
    const patientWithAdmission = createMockPatient({ admissionDate: '2024-12-01' });
    render(
      <table>
        <tbody>
          <HandoffRow {...defaultProps} patient={patientWithAdmission} reportDate="2024-12-11" />
        </tbody>
      </table>
    );
    // Matches the daily census operational counter: elapsed calendar days, without adding one.
    expect(screen.getAllByText(/10d/i)).toHaveLength(2); // One mobile, one desktop
  });

  it('displays status badge with correct color', () => {
    const { rerender } = render(
      <table>
        <tbody>
          <HandoffRow {...defaultProps} />
        </tbody>
      </table>
    );
    expect(screen.getByText(PatientStatus.GRAVE)).toHaveClass('bg-red-50');

    const cuidadoPatient = createMockPatient({ status: PatientStatus.DE_CUIDADO });
    rerender(
      <table>
        <tbody>
          <HandoffRow {...defaultProps} patient={cuidadoPatient} />
        </tbody>
      </table>
    );
    expect(screen.getByText(PatientStatus.DE_CUIDADO)).toHaveClass('bg-orange-50');
  });

  it('displays event indicator when clinicalEvents exist', () => {
    const patientWithEvents = createMockPatient({
      clinicalEvents: [
        { id: '1', name: 'Test Event', date: '2024-12-11', note: '', createdAt: '' },
      ],
    });
    render(
      <table>
        <tbody>
          <HandoffRow {...defaultProps} patient={patientWithEvents} />
        </tbody>
      </table>
    );
    const expandButton = screen.getByTitle(/Ver eventos clínicos/i);
    expect(expandButton).toHaveClass('shadow-sm'); // Indicativo de que tiene eventos (bg-medical-50)
  });

  it('expands clinical events panel when forcedExpand is true', () => {
    const patientWithEvents = createMockPatient({
      clinicalEvents: [
        { id: '1', name: 'Test Event', date: '2024-12-11', note: '', createdAt: '' },
      ],
    });
    const { rerender } = render(
      <table>
        <tbody>
          <HandoffRow
            {...defaultProps}
            patient={patientWithEvents}
            forcedExpand={false}
            clinicalEventActions={{
              onAdd: vi.fn(),
              onUpdate: vi.fn(),
              onDelete: vi.fn(),
            }}
          />
        </tbody>
      </table>
    );
    expect(screen.queryByText('Test Event')).not.toBeInTheDocument();

    rerender(
      <table>
        <tbody>
          <HandoffRow
            {...defaultProps}
            patient={patientWithEvents}
            forcedExpand={true}
            clinicalEventActions={{
              onAdd: vi.fn(),
              onUpdate: vi.fn(),
              onDelete: vi.fn(),
            }}
          />
        </tbody>
      </table>
    );
    expect(screen.getByText('Test Event')).toBeInTheDocument();
    expect(screen.getByText(PatientStatus.ESTABLE)).toBeInTheDocument();
  });

  it('skips re-rendering unchanged HandoffRows through HandoffPatientTable on sync, staff, or sibling bed updates', () => {
    const spy = vi.spyOn(handoffViewController, 'resolveHandoffRowReadOnly');
    const beds: BedDefinition[] = [
      { id: 'R1', name: 'R1', type: BedType.UTI, isCuna: false },
      { id: 'R2', name: 'R2', type: BedType.UTI, isCuna: false },
    ];
    const patientR1 = createMockPatient({
      bedId: 'R1',
      patientName: 'Paciente Uno',
      rut: '11.111.111-1',
      handoffNoteDayShift: 'Estable R1',
    });
    const patientR2 = createMockPatient({
      bedId: 'R2',
      patientName: 'Paciente Dos',
      rut: '22.222.222-2',
      handoffNoteDayShift: 'Estable R2',
    });
    const baseRecord = createMockRecord('2026-11-22');
    baseRecord.beds = { R1: patientR1, R2: patientR2 };
    const stableRules = buildStabilityRules(
      { date: baseRecord.date },
      { isAdmin: false, isEditor: true, todayISO: baseRecord.date }
    );
    const onNoteChange = vi.fn();
    const shouldShowPatient = () => true;

    const renderTree = (record: typeof baseRecord, syncStatus: 'saved' | 'saving' = 'saved') => (
      <DailyRecordProvider
        value={{
          ...createMockDailyRecordContext(record),
          syncStatus,
          stabilityRules: stableRules,
        }}
      >
        <HandoffPatientTable
          visibleBeds={beds}
          record={record}
          noteField="handoffNoteDayShift"
          onNoteChange={onNoteChange}
          tableHeaderClass="bg-slate-50"
          readOnly={false}
          shouldShowPatient={shouldShowPatient}
          clinicalEventActions={{ onAdd: vi.fn(), onUpdate: vi.fn(), onDelete: vi.fn() }}
        />
      </DailyRecordProvider>
    );

    const { rerender } = render(renderTree(baseRecord, 'saved'));
    // Initial mount evaluates each occupied row once.
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockClear();

    // Sync tick + staff edit with unchanged beds: neither row should re-render.
    const recordAfterStaffChange = {
      ...baseRecord,
      nursesDayShift: ['Enfermera A', 'Enfermera B'],
    };
    rerender(renderTree(recordAfterStaffChange, 'saving'));
    expect(spy).toHaveBeenCalledTimes(0);

    // Sibling bed R2 note update: only R2 re-renders; R1 stays untouched.
    const recordAfterR2Edit = {
      ...recordAfterStaffChange,
      beds: {
        ...recordAfterStaffChange.beds,
        R2: { ...patientR2, handoffNoteDayShift: 'Nueva nota R2' },
      },
    };
    rerender(renderTree(recordAfterR2Edit, 'saved'));
    expect(spy).toHaveBeenCalledTimes(1);

    spy.mockRestore();
  });

  it('saves a pending debounced note to its original shift if the shift changes before debounce fires', () => {
    vi.useFakeTimers();
    try {
      const beds: BedDefinition[] = [{ id: 'R1', name: 'R1', type: BedType.UTI, isCuna: false }];
      const patientR1 = createMockPatient({
        bedId: 'R1',
        patientName: 'Paciente Uno',
        rut: '11.111.111-1',
        handoffNoteDayShift: '',
        handoffNoteNightShift: 'Nota nocturna existente',
      });
      const record = createMockRecord('2026-11-22');
      record.beds = { R1: patientR1 };
      const stableRules = buildStabilityRules(
        { date: record.date },
        { isAdmin: false, isEditor: true, todayISO: record.date }
      );
      const onDayNoteChange = vi.fn();
      const onNightNoteChange = vi.fn();
      const shouldShowPatient = () => true;

      const renderShift = (
        noteField: 'handoffNoteDayShift' | 'handoffNoteNightShift',
        onNoteChange: (bedId: string, value: string, isNested: boolean) => void
      ) => (
        <DailyRecordProvider
          value={{
            ...createMockDailyRecordContext(record),
            stabilityRules: stableRules,
          }}
        >
          <HandoffPatientTable
            visibleBeds={beds}
            record={record}
            noteField={noteField}
            onNoteChange={onNoteChange}
            tableHeaderClass="bg-slate-50"
            readOnly={false}
            shouldShowPatient={shouldShowPatient}
          />
        </DailyRecordProvider>
      );

      const { rerender } = render(renderShift('handoffNoteDayShift', onDayNoteChange));
      const textarea = screen.getByLabelText('Observaciones del paciente');
      fireEvent.focus(textarea);
      fireEvent.change(textarea, { target: { value: 'Nota turno día pendiente' } });

      // Shift switches to night before the 1500ms debounce timer fires (without blur).
      rerender(renderShift('handoffNoteNightShift', onNightNoteChange));

      act(() => {
        vi.advanceTimersByTime(1500);
      });

      expect(onDayNoteChange).toHaveBeenCalledWith('R1', 'Nota turno día pendiente', false);
      expect(onNightNoteChange).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('never writes a pending debounced note into the next day when record.date changes and remounts with the new day text', () => {
    vi.useFakeTimers();
    try {
      const beds: BedDefinition[] = [{ id: 'R1', name: 'R1', type: BedType.UTI, isCuna: false }];
      const buildDayRecord = (date: string, note: string) => {
        const record = createMockRecord(date);
        record.beds = {
          R1: createMockPatient({
            bedId: 'R1',
            patientName: 'Paciente Uno',
            rut: '11.111.111-1',
            admissionDate: '2026-11-20',
            handoffNoteDayShift: note,
          }),
        };
        return record;
      };
      const dayOneRecord = buildDayRecord('2026-11-22', 'Nota día 22');
      const dayTwoRecord = buildDayRecord('2026-11-23', 'Nota día 23');
      const onDayOneChange = vi.fn();
      const onDayTwoChange = vi.fn();
      const shouldShowPatient = () => true;

      const renderDay = (
        record: typeof dayOneRecord,
        onNoteChange: (bedId: string, value: string, isNested: boolean) => void
      ) => (
        <DailyRecordProvider
          value={{
            ...createMockDailyRecordContext(record),
            stabilityRules: buildStabilityRules(
              { date: record.date },
              { isAdmin: false, isEditor: true, todayISO: record.date }
            ),
          }}
        >
          <HandoffPatientTable
            visibleBeds={beds}
            record={record}
            noteField="handoffNoteDayShift"
            onNoteChange={onNoteChange}
            tableHeaderClass="bg-slate-50"
            readOnly={false}
            shouldShowPatient={shouldShowPatient}
          />
        </DailyRecordProvider>
      );

      const { rerender } = render(renderDay(dayOneRecord, onDayOneChange));
      const textarea = screen.getByLabelText('Observaciones del paciente');
      fireEvent.focus(textarea);
      fireEvent.change(textarea, { target: { value: 'Edición sin guardar del 22' } });

      // Date switches while the same patient occupies R1 and the debounce timer is still pending.
      rerender(renderDay(dayTwoRecord, onDayTwoChange));

      act(() => {
        vi.advanceTimersByTime(1500);
      });

      expect(onDayOneChange).not.toHaveBeenCalled();
      expect(onDayTwoChange).not.toHaveBeenCalled();
      expect(screen.getByLabelText('Observaciones del paciente')).toHaveValue('Nota día 23');
    } finally {
      vi.useRealTimers();
    }
  });

  it('flushes a pending debounced note once when unmounting while staying on the same day', () => {
    vi.useFakeTimers();
    try {
      const beds: BedDefinition[] = [{ id: 'R1', name: 'R1', type: BedType.UTI, isCuna: false }];
      const record = createMockRecord('2026-11-22');
      record.beds = {
        R1: createMockPatient({
          bedId: 'R1',
          patientName: 'Paciente Uno',
          rut: '11.111.111-1',
          handoffNoteDayShift: 'Nota inicial',
        }),
      };
      const onNoteChange = vi.fn();

      const { unmount } = render(
        <DailyRecordProvider
          value={{
            ...createMockDailyRecordContext(record),
            stabilityRules: buildStabilityRules(
              { date: record.date },
              { isAdmin: false, isEditor: true, todayISO: record.date }
            ),
          }}
        >
          <HandoffPatientTable
            visibleBeds={beds}
            record={record}
            noteField="handoffNoteDayShift"
            onNoteChange={onNoteChange}
            tableHeaderClass="bg-slate-50"
            readOnly={false}
            shouldShowPatient={() => true}
          />
        </DailyRecordProvider>
      );

      const textarea = screen.getByLabelText('Observaciones del paciente');
      fireEvent.focus(textarea);
      fireEvent.change(textarea, { target: { value: 'Nota antes de cambiar de vista' } });

      unmount();

      expect(onNoteChange).toHaveBeenCalledTimes(1);
      expect(onNoteChange).toHaveBeenCalledWith('R1', 'Nota antes de cambiar de vista', false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips wound-care photo reads when the audiovisual feature is hidden by default', async () => {
    resetActiveFeaturesPolicyStoreForTests(DEFAULT_ACTIVE_FEATURES_POLICY);
    const countSpy = vi.spyOn(WoundCarePhotoRepository, 'countByEpisodeKeys').mockResolvedValue({});

    try {
      const beds: BedDefinition[] = [{ id: 'R1', name: 'R1', type: BedType.UTI, isCuna: false }];
      const record = createMockRecord('2026-11-22');
      record.beds = {
        R1: createMockPatient({
          bedId: 'R1',
          patientName: 'Paciente Uno',
          rut: '11.111.111-1',
          admissionDate: '2026-11-20',
        }),
      };
      const stableRules = buildStabilityRules(
        { date: record.date },
        { isAdmin: false, isEditor: true, todayISO: record.date }
      );

      render(
        <DailyRecordProvider
          value={{
            ...createMockDailyRecordContext(record),
            stabilityRules: stableRules,
          }}
        >
          <HandoffPatientTable
            visibleBeds={beds}
            record={record}
            noteField="handoffNoteDayShift"
            onNoteChange={vi.fn()}
            tableHeaderClass="bg-slate-50"
            readOnly={false}
            shouldShowPatient={() => true}
          />
        </DailyRecordProvider>
      );

      await act(async () => {});

      expect(countSpy).not.toHaveBeenCalled();
    } finally {
      countSpy.mockRestore();
    }
  });

  it('batches wound-care photo counts across occupied handoff beds into a single repository read when enabled', async () => {
    resetActiveFeaturesPolicyStoreForTests({
      ...DEFAULT_ACTIVE_FEATURES_POLICY,
      features: {
        ...DEFAULT_ACTIVE_FEATURES_POLICY.features,
        woundCare: 'active',
      },
    });
    const countSpy = vi.spyOn(WoundCarePhotoRepository, 'countByEpisodeKeys').mockResolvedValue({});
    const listSpy = vi.spyOn(WoundCarePhotoRepository, 'listByEpisode').mockResolvedValue([]);

    try {
      const beds: BedDefinition[] = [
        { id: 'R1', name: 'R1', type: BedType.UTI, isCuna: false },
        { id: 'R2', name: 'R2', type: BedType.UTI, isCuna: false },
        { id: 'R3', name: 'R3', type: BedType.MEDIA, isCuna: false },
      ];
      const record = createMockRecord('2026-11-22');
      record.beds = {
        R1: createMockPatient({
          bedId: 'R1',
          patientName: 'Paciente Uno',
          rut: '11.111.111-1',
          admissionDate: '2026-11-20',
        }),
        R2: createMockPatient({
          bedId: 'R2',
          patientName: 'Paciente Dos',
          rut: '22.222.222-2',
          admissionDate: '2026-11-21',
        }),
        R3: createMockPatient({
          bedId: 'R3',
          patientName: 'Paciente Tres',
          rut: '33.333.333-3',
          admissionDate: '2026-11-22',
        }),
      };
      const stableRules = buildStabilityRules(
        { date: record.date },
        { isAdmin: false, isEditor: true, todayISO: record.date }
      );

      render(
        <DailyRecordProvider
          value={{
            ...createMockDailyRecordContext(record),
            stabilityRules: stableRules,
          }}
        >
          <HandoffPatientTable
            visibleBeds={beds}
            record={record}
            noteField="handoffNoteDayShift"
            onNoteChange={vi.fn()}
            tableHeaderClass="bg-slate-50"
            readOnly={false}
            shouldShowPatient={() => true}
          />
        </DailyRecordProvider>
      );

      await act(async () => {});

      expect(countSpy).toHaveBeenCalledTimes(1);
      expect(countSpy.mock.calls[0][0]).toHaveLength(3);
      expect(listSpy).not.toHaveBeenCalled();
    } finally {
      resetActiveFeaturesPolicyStoreForTests(DEFAULT_ACTIVE_FEATURES_POLICY);
      countSpy.mockRestore();
      listSpy.mockRestore();
    }
  });
});

const renderTableCell = (cell: React.ReactNode) =>
  rtlRender(
    <table>
      <tbody>
        <tr>{cell}</tr>
      </tbody>
    </table>
  );

describe('Handoff basic row cells', () => {
  it('renders bed name and hospitalization days for top-level rows', () => {
    renderTableCell(<HandoffBedCell bedName="H3C1" isSubRow={false} daysHospitalized={4} />);

    expect(screen.getByText('H3C1')).toBeInTheDocument();
    expect(screen.getByText('4d')).toBeInTheDocument();
  });

  it('renders crib label and hospitalization days for RN sub-rows', () => {
    renderTableCell(<HandoffBedCell bedName="H3C1" isSubRow={true} daysHospitalized={2} />);

    expect(screen.getByText('C-H3C1')).toBeInTheDocument();
    expect(screen.getByText('2d')).toBeInTheDocument();
  });

  it('renders read-only observations with an empty fallback', () => {
    renderTableCell(
      <HandoffObservationsCell noteValue="" onNoteChange={vi.fn()} isFieldReadOnly={true} />
    );

    expect(screen.getByText('Sin observaciones')).toBeInTheDocument();
  });
});
