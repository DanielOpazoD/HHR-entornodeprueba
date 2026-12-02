import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { EMPTY_PATIENT } from '@/constants/patient';
import type { StaffContextType } from '@/context/StaffContext';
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

const renderEditor = async (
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
  fireEvent.click(screen.getByRole('button', { name: 'Editar diagnóstico' }));
  await screen.findByTestId('clinical-block-editor-H1C1');
  return onMultipleUpdate;
};

describe('ClinicalInitialBlockEditor treating physician', () => {
  it('lets a read-only census cell disclose a full diagnosis without edit controls', async () => {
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

    const trigger = screen.getByRole('button', { name: 'Ver diagnóstico' });
    expect(trigger).toHaveAttribute('title', 'Ver diagnóstico');
    fireEvent.click(trigger);
    expect(await screen.findByRole('region', { name: 'Diagnóstico' })).toHaveTextContent(diagnosis);
    expect(screen.queryByRole('button', { name: 'Guardar' })).not.toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('region', { name: 'Diagnóstico' })).not.toBeInTheDocument();
    expect(onMultipleUpdate).not.toHaveBeenCalled();
  });

  it('keeps the old dismissal when another physician is selected', async () => {
    const onMultipleUpdate = await renderEditor(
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

  it('allows explicitly restoring the dismissed physician', async () => {
    const onMultipleUpdate = await renderEditor(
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

  it('shows an empty selector for a dismissed physician retained by an older record', async () => {
    const onMultipleUpdate = await renderEditor(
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

  it('keeps the old dismissal when only the diagnosis changes after another physician appeared', async () => {
    const onMultipleUpdate = await renderEditor(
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

  it('auto-selects the configured specialty and saves physician identity atomically', async () => {
    const onMultipleUpdate = await renderEditor([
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

  it('keeps specialty manually editable when no physician is assigned', async () => {
    const onMultipleUpdate = await renderEditor([]);

    fireEvent.change(screen.getByLabelText('Especialidad'), {
      target: { value: 'Pediatría' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    expect(onMultipleUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        treatingPhysicianId: undefined,
        treatingPhysicianName: undefined,
        specialty: 'Pediatría',
      })
    );
  });

  it('preserves a name-only physician when saving another clinical field', async () => {
    const onMultipleUpdate = await renderEditor([], {
      treatingPhysicianName: 'Médico histórico',
    });

    expect(screen.getByLabelText('Médico tratante')).toHaveValue(
      'stored-name:M%C3%A9dico%20hist%C3%B3rico'
    );
    fireEvent.change(screen.getByLabelText('Diagnóstico'), {
      target: { value: 'Diagnóstico actualizado' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    expect(onMultipleUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        pathology: 'Diagnóstico actualizado',
        treatingPhysicianId: undefined,
        treatingPhysicianName: 'Médico histórico',
      })
    );
  });

  it('does not attach an arbitrary Rayen identity when a physician name is ambiguous', async () => {
    const onMultipleUpdate = await renderEditor(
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

    expect(onMultipleUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        treatingPhysicianId: undefined,
        treatingPhysicianName: 'Alex Soto',
      })
    );
  });

  it('clears the previous Rayen id when selecting a manual physician', async () => {
    const manualPhysician: ProfessionalCatalogItem = {
      name: 'Médico manual',
      phone: '123',
      specialty: 'Cirugía',
    };
    const onMultipleUpdate = await renderEditor([manualPhysician], {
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

  it('keeps patient specialty edits scoped to the patient record', async () => {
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
    fireEvent.click(screen.getByRole('button', { name: 'Editar diagnóstico' }));
    fireEvent.change(await screen.findByLabelText('Especialidad'), {
      target: { value: 'Cirugía' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    expect(onMultipleUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ specialty: 'Cirugía' })
    );
    expect(setProfessionalsCatalog).not.toHaveBeenCalled();
  });

  it('shows the manual diagnosis notice and restores Eloísa sync without clearing pathology', async () => {
    const onMultipleUpdate = await renderEditor([], {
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

  it('hides the manual diagnosis unlock control when the diagnosis is not manually locked', async () => {
    await renderEditor([], {
      pathology: 'Diagnóstico sincronizado',
      diagnosisManualOverride: undefined,
    });

    expect(
      screen.queryByTestId('clinical-block-manual-diagnosis-notice-H1C1')
    ).not.toBeInTheDocument();
  });
});
