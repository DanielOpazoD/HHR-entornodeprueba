// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MovementTimeline } from '@/features/census/components/global-search/MovementTimeline';
import { DemographicsCard } from '@/features/census/components/global-search/PatientEpisodeTimeline';
import type { PatientMovement } from '@/features/census/services/patientHistoryService';
import type { MasterPatient } from '@/types/domain/patientMaster';

const patient: MasterPatient = {
  rut: '10.000.109-8',
  fullName: 'Tisigef Cunonoc Pagorim',
  birthDate: '1994-03-09',
  gender: 'Femenino',
  forecast: 'Fonasa',
  commune: 'Rapa Nui',
  createdAt: 1,
  updatedAt: 1,
};

const movements: PatientMovement[] = [
  {
    date: '2026-03-26',
    bedId: 'R4',
    bedName: 'R4',
    bedType: 'MEDIA',
    type: 'admission',
    details: 'Urgencias',
  },
  {
    date: '2026-04-02',
    bedId: 'H4C1',
    bedName: 'H4C1',
    bedType: 'MEDIA',
    type: 'internal_move',
    details: 'Desde cama R4',
  },
  {
    date: '2026-04-06',
    bedId: 'H4C1',
    bedName: 'H4C1',
    bedType: 'MEDIA',
    type: 'discharge',
    details: 'Domicilio (Habitual)',
  },
];

describe('DemographicsCard', () => {
  it('keeps the search detail header focused on identity and hides secondary demographics', () => {
    const { container } = render(<DemographicsCard patient={patient} />);

    expect(screen.getByText('Tisigef Cunonoc Pagorim')).toBeInTheDocument();
    expect(screen.getByText('10.000.109-8')).toBeInTheDocument();
    expect(container.firstElementChild).toHaveClass('py-2');
    expect(container.firstElementChild).not.toHaveClass('p-4');
    expect(container.firstElementChild).not.toHaveClass('mb-4');
    expect(screen.queryByText('Nacimiento')).not.toBeInTheDocument();
    expect(screen.queryByText('Sexo')).not.toBeInTheDocument();
    expect(screen.queryByText('Prevision')).not.toBeInTheDocument();
    expect(screen.queryByText('09-03-1994')).not.toBeInTheDocument();
    expect(screen.queryByText('Femenino')).not.toBeInTheDocument();
    expect(screen.queryByText('Fonasa')).not.toBeInTheDocument();
  });
});

describe('MovementTimeline', () => {
  it('renders internal bed changes as indented dependent movements', () => {
    render(<MovementTimeline movements={movements} />);

    const admissionRow = screen.getByTestId('movement-row-admission-0');
    const bedMoveRow = screen.getByTestId('movement-row-internal_move-1');

    expect(admissionRow).not.toHaveClass('ml-7');
    expect(bedMoveRow).toHaveClass('ml-7');
    expect(bedMoveRow).toHaveClass('border-l');
    expect(within(bedMoveRow).getByText('Cambio de cama')).toBeInTheDocument();
    expect(within(bedMoveRow).getByText(/H4C1/)).toBeInTheDocument();
    expect(within(bedMoveRow).getByText(/Desde cama R4/)).toBeInTheDocument();
  });
});
