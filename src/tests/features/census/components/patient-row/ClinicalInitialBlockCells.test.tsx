// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ClinicalInitialBlockCells } from '@/features/census/components/patient-row/ClinicalInitialBlockCells';
import { DataFactory } from '@/tests/factories/DataFactory';
import { Specialty } from '@/types/domain/patientClassification';

describe('ClinicalInitialBlockCells', () => {
  const { MEDICINA, CIRUGIA, OTRO } = Specialty;
  it.each([
    ['reverted', MEDICINA, OTRO, 'Original', false, { pathology: 'Local' }],
    ['different specialties', CIRUGIA, OTRO, 'Original', true, { pathology: 'Local' }],
    ['same specialty', CIRUGIA, CIRUGIA, 'Original', false, { pathology: 'Local' }],
    ['identical edits', CIRUGIA, CIRUGIA, 'Local', false, null],
    ['different diagnoses', CIRUGIA, MEDICINA, 'Remote', true, { specialty: CIRUGIA }],
  ] as const)(
    'saves only outstanding edits (%s)',
    async (_, local, remote, pathology, conflict, expected) => {
      const save = vi.fn(() => true);
      const patient = DataFactory.createMockPatient('R1', {
        pathology: 'Original',
        specialty: Specialty.MEDICINA,
        clinicalEpisodeId: 'episode-1',
      });
      const cells = (data = patient) => (
        <table>
          <tbody>
            <tr>
              <ClinicalInitialBlockCells
                data={data}
                currentDateString="2026-10-17"
                onMultipleUpdate={save}
              />
            </tr>
          </tbody>
        </table>
      );
      const { rerender } = render(cells());
      fireEvent.click(screen.getByRole('button', { name: /^Editar diagnóstico/ }));
      const specialty = screen.getByTestId('clinical-block-specialty-R1');
      fireEvent.change(specialty, { target: { value: Specialty.CIRUGIA } });
      if (local !== CIRUGIA) fireEvent.change(specialty, { target: { value: Specialty.MEDICINA } });
      fireEvent.change(screen.getByLabelText('Diagnóstico'), { target: { value: 'Local' } });
      rerender(cells({ ...patient, pathology, specialty: remote }));
      const submit = screen.getByText('Guardar');
      if (conflict) {
        expect(submit).toBeDisabled();
        fireEvent.click(screen.getByText(/Usar datos actuales/));
        expect(screen.getByLabelText('Diagnóstico')).toHaveValue(
          pathology === 'Remote' ? 'Remote' : 'Local'
        );
        expect(specialty).toHaveValue(remote === OTRO ? OTRO : local);
      }
      fireEvent.click(submit);
      if (expected) expect(save).toHaveBeenCalledWith(expected);
      else expect(save).not.toHaveBeenCalled();
      await waitFor(() => expect(submit).not.toBeInTheDocument());
    }
  );

  it('keeps one current diagnosis when changing census days and the bed occupant', () => {
    const patient = DataFactory.createMockPatient('R1', {
      patientName: 'Paciente obstétrica sintética',
      clinicalEpisodeId: 'episode-obstetric',
      pathology: 'Diagnóstico obstétrico sintético',
      specialty: Specialty.GINECOBSTETRICIA,
      ginecobstetriciaType: 'Obstétrica',
    });
    const cells = (date: string, data = patient) => (
      <table>
        <tbody>
          <tr>
            <ClinicalInitialBlockCells
              currentDateString={date}
              data={data}
              onMultipleUpdate={vi.fn()}
            />
          </tr>
        </tbody>
      </table>
    );
    const { rerender } = render(cells('2026-10-17'));

    for (const date of ['2026-10-16', '2026-10-17', '2026-10-16', '2026-10-17']) {
      rerender(cells(date));
      expect(screen.getAllByRole('button', { name: /^Editar diagnóstico/ })).toHaveLength(1);
      expect(screen.getAllByText(patient.pathology)).toHaveLength(1);
    }

    rerender(
      cells('2026-10-16', {
        ...patient,
        patientName: 'Otro paciente sintético',
        clinicalEpisodeId: 'episode-medical',
        pathology: 'Diagnóstico médico sintético',
        specialty: Specialty.MEDICINA,
      })
    );
    expect(screen.getAllByRole('button', { name: /^Editar diagnóstico/ })).toHaveLength(1);
    expect(screen.queryByText(patient.pathology)).not.toBeInTheDocument();
    expect(screen.getByText('Diagnóstico médico sintético')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Editar diagnóstico/ }));
    expect(screen.getByTestId('clinical-block-pathology-R1')).toHaveValue(
      'Diagnóstico médico sintético'
    );
  });

  it('uses one deterministic padding class when all diagnosis controls are visible', () => {
    render(
      <table>
        <tbody>
          <tr>
            <ClinicalInitialBlockCells
              data={DataFactory.createMockPatient('R1', {
                patientName: 'Paciente Test',
                pathology: 'Embarazo de término',
                specialty: Specialty.GINECOBSTETRICIA,
                ginecobstetriciaType: 'Obstétrica',
                cie10Code: 'Z34.9',
                cie10Description: 'Supervisión de embarazo normal',
              })}
              onMultipleUpdate={vi.fn()}
              onDeliveryRouteChange={vi.fn()}
            />
          </tr>
        </tbody>
      </table>
    );

    const diagnosis = screen.getByText('Embarazo de término');
    expect(screen.getByText('Z34.9')).toBeInTheDocument();
    expect(diagnosis).toHaveClass('pr-32');
    expect(diagnosis).not.toHaveClass('pr-28', 'pr-14', 'pr-8');
  });

  it('wraps a long diagnosis into a second line instead of clipping it in one line', () => {
    const longDiagnosis =
      'Neumonía adquirida en la comunidad con derrame pleural paraneumónico en tratamiento antibiótico';

    render(
      <table>
        <tbody>
          <tr>
            <ClinicalInitialBlockCells
              data={DataFactory.createMockPatient('R1', {
                patientName: 'Paciente Test',
                pathology: longDiagnosis,
              })}
              onMultipleUpdate={vi.fn()}
            />
          </tr>
        </tbody>
      </table>
    );

    const diagnosis = screen.getByText(longDiagnosis);
    expect(diagnosis).toHaveClass('line-clamp-2');
    expect(diagnosis).not.toHaveClass('truncate');
    expect(diagnosis).not.toHaveAttribute('title');
    fireEvent.click(screen.getByRole('button', { name: /^Editar diagnóstico/ }));
    expect(screen.getByTestId('clinical-block-pathology-R1')).toHaveValue(longDiagnosis);
  });
});
