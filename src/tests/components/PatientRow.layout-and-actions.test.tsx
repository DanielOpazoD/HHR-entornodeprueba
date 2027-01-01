// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { createPortal } from 'react-dom';
import { PatientRow } from '@/features/census/components/PatientRow';
import { CENSUS_TABLE_LAYER } from '@/features/census/components/censusLayers';
import { UpcClassificationWindowProvider } from '@/features/census/components/patient-row/UpcClassificationWindowContext';
import { BedType } from '@/types/domain/beds';
import { Specialty, PatientStatus } from '@/types/domain/patientClassification';
import { createMockDailyRecordContext, createMockRecord, render } from '../integration/setup';
import { DataFactory } from '../factories/DataFactory';

const { mockAlert, mockConfirm } = vi.hoisted(() => ({
  mockAlert: vi.fn().mockResolvedValue(true),
  mockConfirm: vi.fn().mockResolvedValue(true),
}));

vi.mock('@/context/UIContext', async () => {
  const actual = await vi.importActual('@/context/UIContext');
  return {
    ...actual,
    useConfirmDialog: () => ({
      confirm: mockConfirm,
      alert: mockAlert,
    }),
  };
});

vi.mock('@/features/census/components/demographics/DemographicsModal', () => ({
  DemographicsModal: ({
    isOpen,
    onSave,
  }: {
    isOpen: boolean;
    onSave: (payload: Record<string, unknown>) => void;
  }) => {
    if (!isOpen) {
      return null;
    }

    return createPortal(
      <div>
        <div>Datos Demográficos</div>
        <button onClick={() => onSave({ patientName: 'Paciente Actualizado' })}>
          Guardar Cambios
        </button>
      </div>,
      document.body
    );
  },
}));

describe('PatientRow layout and actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation(() => ({
        matches: false,
        media: '(hover: hover) and (pointer: fine)',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const mockPatient = DataFactory.createMockPatient('R1', {
    patientName: 'Juan Pérez',
    rut: '12.345.678-9',
    age: '45',
    pathology: 'Neumonía',
    specialty: Specialty.MEDICINA,
    status: PatientStatus.ESTABLE,
    admissionDate: '2023-01-01',
    devices: ['VVP#1'],
  });

  const mockBedDef = {
    id: 'R1',
    name: 'R1',
    type: BedType.UTI,
    isCuna: false,
  };

  const mockOnAction = vi.fn();

  it('renders patient name and bed name correctly', () => {
    render(
      <table>
        <tbody>
          <PatientRow
            data={mockPatient}
            bed={mockBedDef}
            currentDateString="2023-01-01"
            onAction={mockOnAction}
            bedType={BedType.UTI}
          />
        </tbody>
      </table>
    );

    expect(screen.getByDisplayValue(/Juan Pérez/)).toBeInTheDocument();
    expect(screen.getByText('R1')).toBeInTheDocument();
  });

  it('keeps the main row action cell above the table but below sticky app bars', () => {
    render(
      <table>
        <tbody>
          <PatientRow
            data={mockPatient}
            bed={mockBedDef}
            currentDateString="2023-01-01"
            onAction={mockOnAction}
            bedType={BedType.UTI}
          />
        </tbody>
      </table>
    );

    expect(screen.getByTitle('Acciones').closest('td')).toHaveStyle({
      zIndex: String(CENSUS_TABLE_LAYER.rowActions),
    });
  });

  it('shows the «Accesos» button only for a row with a patient', () => {
    const { rerender } = render(
      <table>
        <tbody>
          <PatientRow
            data={mockPatient}
            bed={mockBedDef}
            currentDateString="2023-01-01"
            onAction={mockOnAction}
            bedType={BedType.UTI}
          />
        </tbody>
      </table>
    );
    expect(screen.getByTestId('clinical-access-R1')).toBeInTheDocument();

    rerender(
      <table>
        <tbody>
          <PatientRow
            data={DataFactory.createMockPatient('R1', {
              patientName: '',
              rut: '',
            })}
            bed={mockBedDef}
            currentDateString="2023-01-01"
            onAction={mockOnAction}
            bedType={BedType.UTI}
          />
        </tbody>
      </table>
    );

    expect(screen.queryByTestId('clinical-access-R1')).not.toBeInTheDocument();
  });

  it('opens the day UPC panel from the classification chip', async () => {
    const record = {
      ...createMockRecord('2023-01-01'),
      beds: { R1: mockPatient },
    };
    render(
      <UpcClassificationWindowProvider currentDateString="2023-01-01">
        <table>
          <tbody>
            <PatientRow
              data={mockPatient}
              bed={mockBedDef}
              currentDateString="2023-01-01"
              onAction={mockOnAction}
              bedType={BedType.UTI}
            />
          </tbody>
        </table>
      </UpcClassificationWindowProvider>,
      { contextValue: createMockDailyRecordContext(record) }
    );

    fireEvent.click(screen.getByRole('button', { name: 'Evaluación UPC pendiente' }));

    expect(await screen.findByRole('dialog', { name: /clasificación upc/i })).toBeInTheDocument();
  });

  it('renders a passive UPC placeholder on non-eligible beds', () => {
    const hBedDef = {
      id: 'H1C1',
      name: 'H1C1',
      type: BedType.MEDIA,
      isCuna: false,
    };
    const patientInGeneralBed = DataFactory.createMockPatient('H1C1', {
      patientName: 'Paciente Sala',
      isUPC: true,
    });

    render(
      <table>
        <tbody>
          <PatientRow
            data={patientInGeneralBed}
            bed={hBedDef}
            currentDateString="2023-01-01"
            onAction={mockOnAction}
            bedType={BedType.MEDIA}
          />
        </tbody>
      </table>
    );

    expect(screen.getByTitle('UPC disponible solo en R1-R4, Neo 1-2')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /upc/i })).not.toBeInTheDocument();
  });

  it.each([false, true])(
    'saves specialty first and sends diagnosis only when edited (edited=%s)',
    async edited => {
      const { mockContext } = render(
        <table>
          <tbody>
            <PatientRow
              data={mockPatient}
              bed={mockBedDef}
              currentDateString="2023-01-01"
              onAction={mockOnAction}
              bedType={BedType.UTI}
            />
          </tbody>
        </table>
      );
      vi.mocked(mockContext.updatePatientMultiple).mockResolvedValue(true);

      fireEvent.click(screen.getByRole('button', { name: /editar diagnóstico/i }));
      fireEvent.change(screen.getByLabelText('Especialidad'), {
        target: { value: Specialty.CIRUGIA },
      });
      if (edited)
        fireEvent.change(screen.getByLabelText('Diagnóstico'), {
          target: { value: 'Diagnóstico nuevo' },
        });
      fireEvent.click(screen.getByText('Guardar'));

      await waitFor(() => {
        expect(mockContext.updatePatientMultiple).toHaveBeenCalledTimes(edited ? 2 : 1);
        expect(screen.queryByRole('button', { name: 'Guardar' })).not.toBeInTheDocument();
      });

      // Each confirmed specialty decision has its own scalar command; status stays untouched.
      expect(mockContext.updatePatientMultiple).toHaveBeenNthCalledWith(1, 'R1', {
        specialty: Specialty.CIRUGIA,
      });
      if (edited)
        expect(mockContext.updatePatientMultiple).toHaveBeenNthCalledWith(2, 'R1', {
          pathology: 'Diagnóstico nuevo',
        });
    }
  );

  it('updates status through its own colored-dot selector, decoupled from the editor', () => {
    vi.useFakeTimers();
    const { mockContext } = render(
      <table>
        <tbody>
          <PatientRow
            data={mockPatient}
            bed={mockBedDef}
            currentDateString="2023-01-01"
            onAction={mockOnAction}
            bedType={BedType.UTI}
          />
        </tbody>
      </table>
    );

    // mockPatient.status = Estable → the dot's label is "Estado: Estable".
    fireEvent.click(screen.getByRole('button', { name: /estado: estable/i }));
    fireEvent.click(screen.getByText('Grave'));

    expect(mockContext.updatePatient).toHaveBeenCalledWith('R1', 'status', PatientStatus.GRAVE);
  });

  it('renders blocked message and reason instead of inputs', () => {
    const blockedPatient = { ...mockPatient, isBlocked: true, blockedReason: 'Mantenimiento' };
    render(
      <table>
        <tbody>
          <PatientRow
            data={blockedPatient}
            bed={mockBedDef}
            currentDateString="2023-01-01"
            onAction={mockOnAction}
            bedType={BedType.UTI}
          />
        </tbody>
      </table>
    );

    expect(screen.getByText('Bloqueada · Mantenimiento')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('Juan Pérez')).not.toBeInTheDocument();
  });

  it('calls onAction when copy, move, discharge, or transfer is clicked', async () => {
    render(
      <table>
        <tbody>
          <PatientRow
            data={mockPatient}
            bed={mockBedDef}
            currentDateString="2023-01-01"
            onAction={mockOnAction}
            bedType={BedType.UTI}
          />
        </tbody>
      </table>
    );

    const actions = [
      {
        matcher: () => screen.findByTitle('Copiar a otro día', {}, { timeout: 4000 }),
        expected: 'copy',
      },
      {
        matcher: () => screen.findByTitle('Mover de cama', {}, { timeout: 4000 }),
        expected: 'move',
      },
      {
        matcher: () => screen.findByText(/Dar de Alta/i, {}, { timeout: 4000 }),
        expected: 'discharge',
      },
      {
        matcher: () => screen.findByText(/Trasladar/i, {}, { timeout: 4000 }),
        expected: 'transfer',
      },
    ] as const;

    for (const { matcher, expected } of actions) {
      fireEvent.click(screen.getByTitle('Acciones'));
      fireEvent.click(await matcher());
      expect(mockOnAction).toHaveBeenCalledWith(expected, 'R1', mockPatient);
    }
  });

  it('closes menu when clicking background overlay', async () => {
    render(
      <table>
        <tbody>
          <PatientRow
            data={mockPatient}
            bed={mockBedDef}
            currentDateString="2023-01-01"
            onAction={mockOnAction}
            bedType={BedType.UTI}
          />
        </tbody>
      </table>
    );

    fireEvent.click(screen.getByTitle('Acciones'));
    expect(await screen.findByText(/Copiar/i)).toBeInTheDocument();

    const overlay = document.querySelector('.fixed.inset-0.z-40');
    if (overlay) {
      fireEvent.click(overlay);
      await waitFor(() => {
        expect(screen.queryByText(/Copiar/i)).not.toBeInTheDocument();
      });
    }
  });

  it('keeps admission date visible without opening an inline editor', () => {
    const editablePatient = {
      ...mockPatient,
      admissionDate: '2023-01-01',
      firstSeenDate: '2023-01-01',
    };

    render(
      <table>
        <tbody>
          <PatientRow
            data={editablePatient}
            bed={mockBedDef}
            currentDateString="2023-01-01"
            onAction={mockOnAction}
            bedType={BedType.UTI}
          />
        </tbody>
      </table>
    );

    // Rediseño "centro de vigilancia": la fecha de ingreso se muestra como "FI: DD-MM-YYYY" junto al
    // RUT en la celda Paciente (la antigua columna Ingreso ahora son los Signos Vitales).
    expect(screen.getByText('FI:')).toBeInTheDocument();
    expect(screen.getByText('01-01-2023')).toBeInTheDocument();
    expect(screen.queryByLabelText('Editar fecha y hora de ingreso')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('dialog', { name: 'Configurar fecha y hora de ingreso' })
    ).not.toBeInTheDocument();
  });

  it('keeps patient name read-only in table (edition only via demographics)', () => {
    const { mockContext } = render(
      <table>
        <tbody>
          <PatientRow
            data={mockPatient}
            bed={mockBedDef}
            currentDateString="2023-01-01"
            onAction={mockOnAction}
            bedType={BedType.UTI}
          />
        </tbody>
      </table>
    );

    // Read-only name: the input exists (stable hook) but is not editable — edition
    // happens only via the demographics modal.
    const nameInput = screen.getByDisplayValue('Juan Pérez');
    expect(nameInput).toHaveAttribute('readonly');
    expect(mockContext.updatePatient).not.toHaveBeenCalled();
  });
});
