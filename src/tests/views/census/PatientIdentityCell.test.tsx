// @vitest-environment jsdom
import React from 'react';
import * as staffContextModule from '@/context/StaffContext';
import { StaffContext } from '@/context/StaffContext';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { PatientIdentityCell } from '@/features/census/components/patient-row/PatientIdentityCell';
import { UIProvider } from '@/context/UIContext';
import { DataFactory } from '@/tests/factories/DataFactory';
import { createTestStaffValue } from '@/tests/support/staffTestContext';
import * as browserClipboardRuntime from '@/shared/runtime/browserClipboardRuntime';
import type { DebouncedTextHandler } from '@/features/census/components/patient-row/inputCellTypes';
import type { ProfessionalCatalogItem } from '@/types/domain/professionals';

vi.unmock('@/context/StaffContext');

const mockedStaffContext = {
  professionalsCatalog: [] as ProfessionalCatalogItem[],
};

const noopChange: DebouncedTextHandler = () => vi.fn();

type CellProps = Partial<React.ComponentProps<typeof PatientIdentityCell>>;
const renderCell = (props?: CellProps) => render(cell(props));
const cell = (props?: CellProps) => (
  <StaffContext.Provider
    value={createTestStaffValue({ professionalsCatalog: mockedStaffContext.professionalsCatalog })}
  >
    <UIProvider>
      <table>
        <tbody>
          <tr>
            <PatientIdentityCell
              data={DataFactory.createMockPatient('R1')}
              hasRutError={false}
              onNameChange={noopChange}
              onOpenDemographics={vi.fn()}
              {...props}
            />
          </tr>
        </tbody>
      </table>
    </UIProvider>
  </StaffContext.Provider>
);

describe('PatientIdentityCell', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedStaffContext.professionalsCatalog = [];
  });

  it('renders name with inline age badge and RUT inside a single cell', () => {
    const data = DataFactory.createMockPatient('R1', {
      patientName: 'Juana Rapu',
      rut: '12.345.678-5',
      age: '45',
    });

    const { container } = renderCell({ data });

    expect(container.querySelectorAll('td')).toHaveLength(1);

    // The input remains a stable value hook; visible text can wrap independently.
    const nameInput = container.querySelector('input[name="patientName"]') as HTMLInputElement;
    expect(nameInput).toBeInTheDocument();
    expect(nameInput).toHaveValue('Juana Rapu');
    expect(nameInput).toHaveAttribute('readonly');
    const ageBadge = screen.getByText('(45a)');
    expect(nameInput.parentElement).toBe(ageBadge.parentElement);
    expect(screen.getByText('Juana Rapu').nextElementSibling).toBe(ageBadge);

    expect(screen.getByText('12.345.678-5')).toBeInTheDocument();
    expect(screen.getByTitle('RUT válido')).toBeInTheDocument();
    // Ficha, laboratorio e imágenes open from the «Accesos» column, not from the name.
    expect(
      screen.queryByRole('button', { name: /Abrir (MMRAD|laboratorio|panel clínico) de/ })
    ).toBeNull();
    expect(container.querySelector('.census-identity-actions')).toBeNull();
  });

  it.each(['provisional', 'official'] as const)(
    'keeps newborn age beside its name and leaves its ficha to «Accesos» (%s identity)',
    identityStatus => {
      const { container } = renderCell({
        isSubRow: true,
        data: DataFactory.createMockPatient('R1', {
          patientName: 'RN Sintético',
          age: '1d',
          identityStatus: identityStatus === 'official' ? undefined : identityStatus,
          clinicalEpisodeId: 'synthetic-newborn-episode',
        }),
      });
      const name = container.querySelector('.census-identity-name');
      expect(name).toContainElement(screen.getByText('(1d)'));
      expect(screen.queryByRole('button', { name: /abrir panel clínico/i })).toBeNull();
      expect(container.querySelector('.lucide-arrow-right')).toBeNull();
      expect(container.querySelector('[data-testid^="patient-laboratory-trigger"]')).toBeNull();
      expect(container.querySelector('[data-testid^="patient-radiology-trigger"]')).toBeNull();
    }
  );

  it('includes the stored calendar date and admission time without timezone conversion', () => {
    renderCell({
      data: DataFactory.createMockPatient('R1', {
        admissionDate: '2026-10-10',
        admissionTime: '01:47',
      }),
    });
    expect(screen.getByTitle('Ingreso: 10-10-2026 · 01:47 (Rapa Nui)')).toHaveTextContent(
      '10-10-2026'
    );
  });

  it('states when the admission time is unavailable instead of inventing midnight', () => {
    renderCell({
      data: DataFactory.createMockPatient('R1', {
        admissionDate: '2026-10-10',
        admissionTime: undefined,
      }),
    });
    expect(
      screen.getByTitle('Ingreso: 10-10-2026 · Hora no informada (Rapa Nui)')
    ).toBeInTheDocument();
  });

  it('shows the specialty as a small chip next to the admission date', () => {
    const data = DataFactory.createMockPatient('R1', {
      patientName: 'Juana Rapu',
      rut: '12.345.678-5',
      age: '45',
      admissionDate: '2026-07-12',
      specialty: 'Med Interna',
    });

    renderCell({ data });

    const chip = screen.getByTitle('Especialidad: Med Interna');
    expect(chip).toHaveTextContent('Med Interna');
    // Rendered after the "FI:" date within the same details line (separated by "/").
    expect(screen.getByText('FI:')).toBeInTheDocument();
  });

  it('skips the staff catalog for a row without a treating physician', () => {
    const useStaffContextSpy = vi.spyOn(staffContextModule, 'useStaffContext');
    try {
      renderCell({
        data: DataFactory.createMockPatient('R1', {
          treatingPhysicianId: undefined,
          treatingPhysicianName: undefined,
        }),
      });
      expect(useStaffContextSpy).not.toHaveBeenCalled();
    } finally {
      useStaffContextSpy.mockRestore();
    }
  });

  it('shows the treating physician name without an abbreviated title', () => {
    mockedStaffContext.professionalsCatalog = [
      {
        name: 'Angelica Vargas',
        phone: '',
        specialty: 'Psiquiatría',
        rayenPractitionerId: '7947',
      },
    ];
    const data = DataFactory.createMockPatient('R1', {
      treatingPhysicianId: '7947',
      treatingPhysicianName: 'Angelica Vargas',
    });

    renderCell({ data });

    expect(screen.getByTitle('Médico tratante: Angelica Vargas')).toHaveTextContent(
      '· Angelica Vargas'
    );
    expect(screen.queryByText(/Méd\./)).not.toBeInTheDocument();
  });

  it('dismisses the treating physician with an episode-scoped atomic patch', () => {
    mockedStaffContext.professionalsCatalog = [
      { name: 'Médica A', phone: '', specialty: 'Cirugía', rayenPractitionerId: 'physician-a' },
    ];
    const onMultipleUpdate = vi.fn();
    const data = DataFactory.createMockPatient('R1', {
      clinicalEpisodeId: 'episode-a',
      treatingPhysicianId: 'physician-a',
      treatingPhysicianName: 'Médica A',
    });

    renderCell({ data, onMultipleUpdate });
    fireEvent.click(screen.getByRole('button', { name: 'Quitar médico tratante Médica A' }));

    expect(onMultipleUpdate).toHaveBeenCalledWith({
      treatingPhysicianId: undefined,
      treatingPhysicianName: undefined,
      dismissedTreatingPhysician: {
        episodeId: 'episode-a',
        practitionerId: 'physician-a',
        name: 'Médica A',
        displayName: 'Médica A',
      },
    });
  });

  it('remembers the catalog name when the stored physician has only an ID', () => {
    mockedStaffContext.professionalsCatalog = [
      { name: 'Médica A', phone: '', specialty: 'Cirugía', rayenPractitionerId: 'physician-a' },
    ];
    const onMultipleUpdate = vi.fn();
    renderCell({
      data: DataFactory.createMockPatient('R1', {
        clinicalEpisodeId: 'episode-a',
        treatingPhysicianId: 'physician-a',
        treatingPhysicianName: undefined,
      }),
      onMultipleUpdate,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Quitar médico tratante Médica A' }));
    expect(onMultipleUpdate.mock.calls[0][0].dismissedTreatingPhysician).toMatchObject({
      practitionerId: 'physician-a',
      name: 'Médica A',
    });
  });

  it('does not offer physician dismissal in read-only mode', () => {
    mockedStaffContext.professionalsCatalog = [
      { name: 'Médica A', phone: '', specialty: 'Cirugía', rayenPractitionerId: 'physician-a' },
    ];
    renderCell({
      data: DataFactory.createMockPatient('R1', {
        treatingPhysicianId: 'physician-a',
        treatingPhysicianName: 'Médica A',
      }),
      onMultipleUpdate: vi.fn(),
      readOnly: true,
    });
    expect(screen.queryByRole('button', { name: /Quitar médico tratante/ })).toBeNull();
  });

  it('waits for an episode ID before offering a durable dismissal', () => {
    mockedStaffContext.professionalsCatalog = [
      { name: 'Médica A', phone: '', specialty: 'Cirugía', rayenPractitionerId: 'physician-a' },
    ];
    renderCell({
      data: DataFactory.createMockPatient('R1', {
        clinicalEpisodeId: undefined,
        treatingPhysicianId: 'physician-a',
        treatingPhysicianName: 'Médica A',
      }),
      onMultipleUpdate: vi.fn(),
    });
    expect(screen.getByTitle('Médico tratante: Médica A')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Quitar médico tratante/ })).toBeNull();
  });

  it('keeps identity editing independent from a physician-only lock', () => {
    mockedStaffContext.professionalsCatalog = [
      { name: 'Médica A', phone: '', specialty: 'Cirugía', rayenPractitionerId: 'physician-a' },
    ];
    const { container } = renderCell({
      data: DataFactory.createMockPatient('R1', {
        identityStatus: 'provisional',
        treatingPhysicianId: 'physician-a',
        treatingPhysicianName: 'Médica A',
      }),
      isSubRow: true,
      physicianReadOnly: true,
      onMultipleUpdate: vi.fn(),
    });
    expect(screen.queryByRole('button', { name: /Quitar médico tratante/ })).toBeNull();
    expect(container.querySelector('input[name="patientName"]')).not.toHaveAttribute('readonly');
  });

  it('honors a stored dismissal even if an older physician value remains in the record', () => {
    mockedStaffContext.professionalsCatalog = [
      { name: 'Médica A', phone: '', specialty: 'Cirugía', rayenPractitionerId: 'physician-a' },
    ];
    renderCell({
      data: DataFactory.createMockPatient('R1', {
        clinicalEpisodeId: 'episode-a',
        treatingPhysicianId: 'physician-a',
        treatingPhysicianName: 'Médica A',
        dismissedTreatingPhysician: {
          episodeId: 'episode-a',
          practitionerId: 'physician-a',
          name: 'Médica A',
        },
      }),
      onMultipleUpdate: vi.fn(),
    });
    expect(screen.queryByTitle('Médico tratante: Médica A')).toBeNull();
  });

  it('hides a treating physician whose catalog entry has no specialty', () => {
    mockedStaffContext.professionalsCatalog = [
      {
        name: 'Ariki Merino',
        phone: '',
        rayenPractitionerId: 'pending-specialty',
      },
    ];
    const data = DataFactory.createMockPatient('R1', {
      treatingPhysicianId: 'pending-specialty',
      treatingPhysicianName: 'Ariki Merino',
    });

    renderCell({ data });

    expect(screen.queryByText(/Ariki Merino/)).not.toBeInTheDocument();
    expect(screen.queryByTitle(/Médico tratante:/)).not.toBeInTheDocument();
  });

  it('shows Pediatría for an attached newborn without RUN', () => {
    const data = DataFactory.createMockPatient('H5C1', {
      patientName: 'RN de Fernanda Valladares',
      rut: '',
      age: '1d',
      admissionDate: '2026-07-20',
      specialty: 'Pediatría',
      clinicalEpisodeId: '141814',
    });

    const { container } = renderCell({ data, isSubRow: true });

    const nameInput = container.querySelector('input[name="patientName"]') as HTMLInputElement;
    const ageBadge = screen.getByText('(1d)');
    expect(nameInput.parentElement).toBe(ageBadge.parentElement);
    expect(nameInput.parentElement).toHaveClass('border-slate-200', 'bg-slate-50');
    expect(container.querySelector('svg.lucide-baby')).not.toBeInTheDocument();

    expect(screen.getByTitle('Especialidad: Pediatría')).toBeVisible();
    // The crib's ficha opens from its «Accesos» cell.
    expect(screen.queryByRole('button', { name: /abrir panel clínico/i })).toBeNull();
    expect(
      screen.queryByRole('button', {
        name: 'Abrir informes de hospitalización de RN de Fernanda Valladares',
      })
    ).not.toBeInTheDocument();
  });

  it('shows the pending specialty for a named clinical crib without other demographics', () => {
    const data = DataFactory.createMockPatient('H5C1', {
      patientName: 'RN de Madre',
      rut: '',
      age: '',
      admissionDate: '',
      specialty: '',
      treatingPhysicianId: '',
      treatingPhysicianName: '',
    });

    renderCell({ data, isSubRow: true });

    expect(screen.getByTitle('Asignar especialidad')).toHaveTextContent('Pendiente asignar');
  });

  it('shows a "Pendiente asignar" chip when the patient has no specialty, and assigns on click', () => {
    const assign = vi.fn().mockResolvedValue(true);
    const onNameChange: DebouncedTextHandler = field => (field === 'specialty' ? assign : vi.fn());
    const data = DataFactory.createMockPatient('R1', {
      patientName: 'Juana Rapu',
      rut: '12.345.678-5',
      clinicalEpisodeId: 'ep-1',
      specialty: '',
    });

    renderCell({
      data,
      currentDateString: '2026-04-20',
      onNameChange,
      onMultipleUpdate: assign,
    });

    const trigger = screen.getByTitle('Asignar especialidad');
    expect(trigger).toHaveTextContent('Pendiente asignar');

    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Cirugía' }));
    expect(assign).toHaveBeenCalledWith({ specialty: 'Cirugía' });
  });

  it('keeps unit-suffixed ages as-is in the inline badge', () => {
    const data = DataFactory.createMockPatient('R1', { age: '10d' });

    renderCell({ data });

    expect(screen.getByText('(10d)')).toBeInTheDocument();
  });

  it('opens demographics from the age badge', () => {
    const onOpenDemographics = vi.fn();
    const data = DataFactory.createMockPatient('R1', { age: '45' });

    renderCell({ data, onOpenDemographics });

    fireEvent.click(screen.getByRole('button', { name: /abre datos demográficos/i }));
    expect(onOpenDemographics).toHaveBeenCalledTimes(1);
  });

  it('marks invalid RUTs with the validation indicator', () => {
    const data = DataFactory.createMockPatient('R1', { rut: '12.345.678-9' });

    renderCell({ data });

    expect(screen.getByTitle('RUT inválido')).toBeInTheDocument();
  });

  it('copies the RUT to clipboard when clicked', async () => {
    vi.useFakeTimers();
    const writeClipboardTextSpy = vi
      .spyOn(browserClipboardRuntime, 'writeClipboardText')
      .mockResolvedValue(undefined);
    try {
      const data = DataFactory.createMockPatient('R1', { rut: '12.345.678-5' });
      renderCell({ data });

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Copiar RUT 12.345.678-5' }));
      });
      expect(writeClipboardTextSpy).toHaveBeenCalledWith('12.345.678-5');
      expect(screen.getByTitle('RUT copiado')).toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent('RUT copiado');
      await act(async () => vi.advanceTimersByTimeAsync(1200));
      expect(screen.queryByTitle('RUT copiado')).not.toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent('');
      expect(screen.getByTitle('RUT válido')).toBeInTheDocument();
    } finally {
      writeClipboardTextSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('ignores a late clipboard confirmation after a bed replacement', async () => {
    let finish!: () => void;
    const clipboard = vi.spyOn(browserClipboardRuntime, 'writeClipboardText').mockReturnValue(
      new Promise<void>(resolve => {
        finish = resolve;
      })
    );
    try {
      const data = DataFactory.createMockPatient('R1', {
        rut: '12.345.678-5',
        clinicalEpisodeId: 'ep-a',
      });
      const { rerender } = renderCell({ data });
      fireEvent.click(screen.getByText(data.rut));
      rerender(cell({ data: { ...data, clinicalEpisodeId: 'ep-b' } }));
      await act(async () => finish());
      expect(clipboard).toHaveBeenCalledWith(data.rut);
      expect(screen.queryByTitle('RUT copiado')).not.toBeInTheDocument();
    } finally {
      clipboard.mockRestore();
    }
  });

  it('shows the PAS marker instead of RUT validation for passports', () => {
    const data = DataFactory.createMockPatient('R1', {
      rut: 'AB123456',
      documentType: 'Pasaporte',
    });

    renderCell({ data });

    expect(screen.getByText('PAS')).toBeInTheDocument();
    expect(screen.queryByTitle('RUT válido')).not.toBeInTheDocument();
    expect(screen.queryByTitle('RUT inválido')).not.toBeInTheDocument();
  });

  it('keeps only the name input for empty beds (activation selector intact)', () => {
    const data = DataFactory.createMockPatient('R4', {
      patientName: '',
      rut: '',
      age: '',
    });

    const { container } = renderCell({ data, isEmpty: true });

    const nameInput = container.querySelector('input[name="patientName"]') as HTMLInputElement;
    expect(nameInput).toBeInTheDocument();
    expect(nameInput.value).toBe('');
    expect(screen.queryByText('Sin documento')).not.toBeInTheDocument();
    expect(container.querySelectorAll('button')).toHaveLength(0);
  });

  it('does not render an editable input for official main-row names', () => {
    const handlePatientName = vi.fn();
    const onNameChange: DebouncedTextHandler = field =>
      field === 'patientName' ? handlePatientName : vi.fn();
    const data = DataFactory.createMockPatient('R1', {
      patientName: 'Paciente Principal',
      identityStatus: 'official',
      rut: '12.345.678-5',
    });

    const { container } = renderCell({ data, onNameChange });

    // The official main-row name is read-only: the input still exists (stable test
    // hook) but is not editable and never fires the name-change handler.
    const nameInput = container.querySelector('input[name="patientName"]') as HTMLInputElement;
    expect(nameInput).toBeInTheDocument();
    expect(nameInput).toHaveAttribute('readonly');
    expect(nameInput).toHaveValue('Paciente Principal');
    expect(handlePatientName).not.toHaveBeenCalled();
  });

  it('shows the full official name as wrapping text without ellipsis', () => {
    const fullName = 'María de los Ángeles Fernández del Río de la Cruz';
    const data = DataFactory.createMockPatient('R1', { patientName: fullName });
    const { container } = renderCell({ data });

    expect(screen.getByText(fullName)).toHaveClass('break-words');
    expect(screen.getByText(fullName)).not.toHaveClass('truncate');
    expect(container.querySelector('input[name="patientName"]')).toHaveValue(fullName);
  });

  it('allows inline name edition for provisional clinical crib sub-rows', () => {
    const handlePatientName = vi.fn();
    const onNameChange: DebouncedTextHandler = field =>
      field === 'patientName' ? handlePatientName : vi.fn();
    const data = DataFactory.createMockPatient('R1-cuna', {
      patientName: 'RN de Madre',
      identityStatus: 'provisional',
      rut: '',
      age: '',
    });

    const { container } = renderCell({ data, isSubRow: true, onNameChange });

    const nameInput = container.querySelector('input[name="patientName"]') as HTMLInputElement;
    expect(nameInput).not.toHaveAttribute('readonly');
    expect(nameInput).toHaveClass('h-full');
    expect(screen.getByText('RN de Madre')).toHaveClass('break-words');

    fireEvent.change(nameInput, { target: { value: 'RN de Maria Tuki' } });
    fireEvent.blur(nameInput);
    expect(handlePatientName).toHaveBeenCalledWith('RN de Maria Tuki');
  });

  it('keeps isolation out of the identity cell', () => {
    const isolated = DataFactory.createMockPatient('R1', {
      patientName: 'Juana',
      isIsolated: true,
    });
    renderCell({ data: isolated });
    expect(screen.queryByText('Aisl.')).not.toBeInTheDocument();
  });
});
