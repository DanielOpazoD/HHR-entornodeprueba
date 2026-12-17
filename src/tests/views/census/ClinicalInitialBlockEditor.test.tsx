// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { EMPTY_PATIENT } from '@/constants/patient';
import type { StaffContextType } from '@/context/StaffContext';
import { ClinicalInitialBlockCells } from '@/features/census/components/patient-row/ClinicalInitialBlockCells';
import { ClinicalInitialBlockEditor } from '@/features/census/components/patient-row/ClinicalInitialBlockEditor';
import type { ProfessionalCatalogItem } from '@/types/domain/professionals';
import { professionalCatalogKey } from '@/services/staff/treatingPhysicianCatalog';

const mockedStaffContext = vi.hoisted(() => ({ value: {} as StaffContextType }));
vi.mock('@/context/StaffContext', () => ({
  useStaffContext: () => mockedStaffContext.value,
}));

const contextValue = (
  professionalsCatalog: ProfessionalCatalogItem[],
  setProfessionalsCatalog = vi.fn()
): StaffContextType => ({
  nursesList: [],
  setNursesList: vi.fn(),
  nursesLoading: false,
  tensList: [],
  setTensList: vi.fn(),
  tensLoading: false,
  professionalsCatalog,
  setProfessionalsCatalog,
  professionalsLoading: false,
  showNurseManager: false,
  setShowNurseManager: vi.fn(),
  showTensManager: false,
  setShowTensManager: vi.fn(),
});

const renderEditor = (
  catalog: ProfessionalCatalogItem[],
  patientOverrides: Partial<typeof EMPTY_PATIENT> = {}
) => {
  const onMultipleUpdate = vi.fn();
  mockedStaffContext.value = contextValue(catalog);
  render(
    <ClinicalInitialBlockEditor
      data={{
        ...EMPTY_PATIENT,
        bedId: 'H1C1',
        patientName: 'Paciente prueba',
        pathology: 'Diagnóstico',
        specialty: 'Cirugía',
        ...patientOverrides,
      }}
      onMultipleUpdate={onMultipleUpdate}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: /^Editar diagnóstico/ }));
  return onMultipleUpdate;
};

it('keeps the open delivery draft for the same episode and drops it on bed replacement', async () => {
  const save = vi.fn();
  const cell = (clinicalEpisodeId: string, pathology: string) => (
    <table>
      <tbody>
        <tr>
          <ClinicalInitialBlockCells
            data={{
              ...EMPTY_PATIENT,
              bedId: 'H1C1',
              clinicalEpisodeId,
              pathology,
              specialty: 'Ginecobstetricia',
              ginecobstetriciaType: 'Obstétrica',
            }}
            currentDateString="2026-07-08"
            onDeliveryRouteChange={save}
          />
        </tr>
      </tbody>
    </table>
  );
  const { rerender } = render(cell('ep-a', 'A'));
  fireEvent.click(screen.getByTitle('Vía del parto'));
  fireEvent.click(await screen.findByRole('button', { name: 'Vaginal' }));
  rerender(cell('ep-a', 'B'));
  expect(screen.getByRole('button', { name: 'Guardar' })).toBeEnabled();
  rerender(cell('ep-b', 'B'));
  expect(screen.queryByText('Vía del Parto')).not.toBeInTheDocument();
  fireEvent.click(screen.getByTitle('Vía del parto'));
  expect(await screen.findByRole('button', { name: 'Guardar' })).toBeDisabled();
  expect(save).not.toHaveBeenCalled();
});

describe('ClinicalInitialBlockEditor treating physician', () => {
  it('does not rebuild physician keys when only the diagnosis changes', () => {
    const readPhone = vi.fn(() => '');
    const catalog = Array.from({ length: 100 }, (_, index) => ({
      name: `Profesional ${index}`,
      get phone() {
        return readPhone();
      },
    }));
    renderEditor(catalog, { treatingPhysicianName: 'Profesional 99' });
    const field = screen.getByLabelText('Diagnóstico');
    readPhone.mockClear();
    for (const value of ['A', 'AB', 'ABC']) fireEvent.change(field, { target: { value } });
    expect(field).toHaveValue('ABC');
    expect(readPhone).not.toHaveBeenCalled();
  });

  it('lets a read-only census cell disclose a full diagnosis without edit controls', () => {
    const diagnosis = 'Diagnóstico sintético que ocupa más de dos líneas en el censo';
    mockedStaffContext.value = contextValue([]);
    const onMultipleUpdate = vi.fn();
    render(
      <ClinicalInitialBlockEditor
        data={{ ...EMPTY_PATIENT, bedId: 'H1C1', pathology: diagnosis }}
        readOnly
        onMultipleUpdate={onMultipleUpdate}
      />
    );

    const trigger = screen.getByRole('button', { name: /^Ver diagnóstico/ });
    expect(trigger).toHaveAttribute('title', 'Ver diagnóstico');
    fireEvent.click(trigger);
    expect(screen.getByRole('region', { name: 'Diagnóstico' })).toHaveTextContent(diagnosis);
    expect(screen.queryByRole('button', { name: 'Guardar' })).not.toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('region', { name: 'Diagnóstico' })).not.toBeInTheDocument();
    expect(onMultipleUpdate).not.toHaveBeenCalled();
  });

  it('keeps the old dismissal when another physician is selected', () => {
    const onMultipleUpdate = renderEditor(
      [{ name: 'Médico B', phone: '', specialty: 'Cirugía', rayenPractitionerId: 'physician-b' }],
      {
        clinicalEpisodeId: 'episode-a',
        dismissedTreatingPhysician: {
          episodeId: 'episode-a',
          practitionerId: 'physician-a',
          name: 'Médico A',
        },
      }
    );
    fireEvent.change(screen.getByLabelText('Médico tratante'), {
      target: { value: 'rayen:physician-b' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(onMultipleUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        treatingPhysicianId: 'physician-b',
        treatingPhysicianName: 'Médico B',
      })
    );
    expect(onMultipleUpdate.mock.calls[0][0]).not.toHaveProperty('dismissedTreatingPhysician');
  });

  it('allows explicitly restoring the dismissed physician', () => {
    const onMultipleUpdate = renderEditor(
      [{ name: 'Médico A', phone: '', specialty: 'Cirugía', rayenPractitionerId: 'physician-a' }],
      {
        clinicalEpisodeId: 'episode-a',
        dismissedTreatingPhysician: {
          episodeId: 'episode-a',
          practitionerId: 'physician-a',
          name: 'Médico A',
        },
      }
    );
    fireEvent.change(screen.getByLabelText('Médico tratante'), {
      target: { value: 'rayen:physician-a' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(onMultipleUpdate.mock.calls[0][0]).toHaveProperty(
      'dismissedTreatingPhysician',
      undefined
    );
  });

  it('shows an empty selector for a dismissed physician retained by an older record', () => {
    const onMultipleUpdate = renderEditor(
      [{ name: 'Médico A', phone: '', specialty: 'Cirugía', rayenPractitionerId: 'physician-a' }],
      {
        clinicalEpisodeId: 'episode-a',
        treatingPhysicianId: 'physician-a',
        treatingPhysicianName: 'Médico A',
        dismissedTreatingPhysician: {
          episodeId: 'episode-a',
          practitionerId: 'physician-a',
          name: 'Médico A',
        },
      }
    );
    expect(screen.getByLabelText('Médico tratante')).toHaveValue('');
    fireEvent.change(screen.getByLabelText('Médico tratante'), {
      target: { value: 'rayen:physician-a' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(onMultipleUpdate.mock.calls[0][0]).toHaveProperty(
      'dismissedTreatingPhysician',
      undefined
    );
  });

  it('keeps the old dismissal when only the diagnosis changes after another physician appeared', () => {
    const onMultipleUpdate = renderEditor(
      [{ name: 'Médico B', phone: '', specialty: 'Cirugía', rayenPractitionerId: 'physician-b' }],
      {
        clinicalEpisodeId: 'episode-a',
        treatingPhysicianId: 'physician-b',
        treatingPhysicianName: 'Médico B',
        dismissedTreatingPhysician: {
          episodeId: 'episode-a',
          practitionerId: 'physician-a',
          name: 'Médico A',
        },
      }
    );
    fireEvent.change(screen.getByLabelText('Diagnóstico'), {
      target: { value: 'Otro diagnóstico' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(onMultipleUpdate.mock.calls[0][0]).not.toHaveProperty('dismissedTreatingPhysician');
  });

  it('auto-selects the configured specialty and saves physician identity atomically', () => {
    const onMultipleUpdate = renderEditor([
      {
        name: 'Angelica Vargas',
        phone: '',
        specialty: 'Psiquiatría',
        rayenPractitionerId: '7947',
        source: 'rayen',
      },
    ]);

    fireEvent.change(screen.getByLabelText('Médico tratante'), {
      target: { value: 'rayen:7947' },
    });

    expect(screen.getByLabelText('Especialidad')).toHaveValue('Psiquiatría');
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(onMultipleUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        treatingPhysicianId: '7947',
        treatingPhysicianName: 'Angelica Vargas',
        specialty: 'Psiquiatría',
      })
    );
  });

  it('keeps specialty manually editable when no physician is assigned', () => {
    const onMultipleUpdate = renderEditor([]);

    fireEvent.change(screen.getByLabelText('Especialidad'), {
      target: { value: 'Pediatría' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    expect(onMultipleUpdate.mock.calls[0][0]).toStrictEqual({ specialty: 'Pediatría' });
  });

  it('preserves a name-only physician when saving another clinical field', () => {
    const onMultipleUpdate = renderEditor([], {
      treatingPhysicianName: 'Médico histórico',
    });

    expect(screen.getByLabelText('Médico tratante')).toHaveValue(
      'stored-name:M%C3%A9dico%20hist%C3%B3rico'
    );
    fireEvent.change(screen.getByLabelText('Diagnóstico'), {
      target: { value: 'Diagnóstico actualizado' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    expect(onMultipleUpdate.mock.calls[0][0]).toStrictEqual({
      pathology: 'Diagnóstico actualizado',
    });
  });

  it('does not attach an arbitrary Rayen identity when a physician name is ambiguous', () => {
    const onMultipleUpdate = renderEditor(
      [
        {
          name: 'Alex Soto',
          phone: '111',
          specialty: 'Cirugía',
          rayenPractitionerId: '101',
          source: 'rayen',
        },
        {
          name: 'Alex Soto',
          phone: '222',
          specialty: 'Pediatría',
          rayenPractitionerId: '202',
          source: 'rayen',
        },
      ],
      { treatingPhysicianName: 'Alex Soto' }
    );

    expect(screen.getByLabelText('Médico tratante')).toHaveValue('stored-name:Alex%20Soto');
    fireEvent.change(screen.getByLabelText('Diagnóstico'), {
      target: { value: 'Diagnóstico actualizado' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    expect(onMultipleUpdate.mock.calls[0][0]).toStrictEqual({
      pathology: 'Diagnóstico actualizado',
    });
  });

  it('clears the previous Rayen id when selecting a manual physician', () => {
    const manualPhysician: ProfessionalCatalogItem = {
      name: 'Médico manual',
      phone: '123',
      specialty: 'Cirugía',
    };
    const onMultipleUpdate = renderEditor([manualPhysician], {
      treatingPhysicianId: 'old-rayen-id',
      treatingPhysicianName: 'Médico anterior',
    });

    fireEvent.change(screen.getByLabelText('Médico tratante'), {
      target: { value: professionalCatalogKey(manualPhysician) },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    expect(onMultipleUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        treatingPhysicianId: undefined,
        treatingPhysicianName: 'Médico manual',
      })
    );
  });

  it('keeps patient specialty edits scoped to the patient record', () => {
    const setProfessionalsCatalog = vi.fn();
    const physician: ProfessionalCatalogItem = {
      name: 'Angelica Vargas',
      phone: '',
      specialty: 'Psiquiatría',
      rayenPractitionerId: '7947',
      source: 'rayen',
    };
    mockedStaffContext.value = contextValue([physician], setProfessionalsCatalog);
    const onMultipleUpdate = vi.fn();
    render(
      <ClinicalInitialBlockEditor
        data={{
          ...EMPTY_PATIENT,
          bedId: 'H1C1',
          patientName: 'Paciente prueba',
          specialty: 'Psiquiatría',
          treatingPhysicianId: '7947',
          treatingPhysicianName: 'Angelica Vargas',
        }}
        onMultipleUpdate={onMultipleUpdate}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /^Editar diagnóstico/ }));
    fireEvent.change(screen.getByLabelText('Especialidad'), { target: { value: 'Cirugía' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    expect(onMultipleUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ specialty: 'Cirugía' })
    );
    expect(setProfessionalsCatalog).not.toHaveBeenCalled();
  });

  it('shows the manual diagnosis notice and restores Eloísa sync without clearing pathology', () => {
    const onMultipleUpdate = renderEditor([], {
      pathology: 'Diagnóstico editado a mano',
      diagnosisManualOverride: true,
    });

    expect(screen.getByTestId('clinical-block-manual-diagnosis-notice-H1C1')).toHaveTextContent(
      'no se actualiza desde Eloísa'
    );
    fireEvent.click(screen.getByTestId('clinical-block-restore-eloisa-diagnosis-H1C1'));
    expect(onMultipleUpdate).toHaveBeenCalledWith({
      diagnosisManualOverride: undefined,
      diagnosisManualOverrideBase: undefined,
    });
  });

  it('hides the manual diagnosis unlock control when the diagnosis is not manually locked', () => {
    renderEditor([], {
      pathology: 'Diagnóstico sincronizado',
      diagnosisManualOverride: undefined,
    });

    expect(
      screen.queryByTestId('clinical-block-manual-diagnosis-notice-H1C1')
    ).not.toBeInTheDocument();
  });
});
