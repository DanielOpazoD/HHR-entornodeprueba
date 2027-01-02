// @vitest-environment jsdom
import { fireEvent, screen, within, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SpecialtyRoundEntry } from '@/features/census/components/specialty-round/SpecialtyRoundEntry';
import * as clinicalTimeZone from '@/utils/clinicalTimeZone';
import {
  CensusTestHarness,
  createCensusTestDailyRecordValue,
  createCensusTestUIValue,
} from '@/tests/support/censusTestHarness';
import { createAuthRender, createTestAuthValue } from '@/tests/support/authTestContext';
import type { UserRole } from '@/types/authRoleTypes';

const role = vi.hoisted(() => ({ value: 'admin' as UserRole }));
const candidates = vi.hoisted(() => ({ count: 1 }));
vi.unmock('@/context/AuthContext');

vi.mock('@/features/census/components/specialty-round/specialtyRoundModel', () => ({
  hasPendingSpecialty: () => candidates.count > 0,
}));

vi.mock('@/features/census/components/specialty-round/SpecialtyRulesWindow', () => ({
  SpecialtyRulesWindow: ({ onClose }: { onClose: () => void }) => (
    <div role="dialog" aria-label="Reglas de especialidades">
      <button onClick={onClose}>Cerrar reglas</button>
    </div>
  ),
}));

const ui = createCensusTestUIValue();
const dailyRecord = createCensusTestDailyRecordValue({ date: '2026-09-24', beds: {} });
const wrapper = ({ children }: { children: ReactNode }) => (
  <CensusTestHarness ui={ui} dailyRecord={dailyRecord}>
    {children}
  </CensusTestHarness>
);
const render = createAuthRender(() => createTestAuthValue({ role: role.value }), wrapper);

describe('SpecialtyRoundEntry', () => {
  beforeEach(() => {
    role.value = 'admin';
    candidates.count = 1;
    vi.spyOn(clinicalTimeZone, 'getClinicalCalendarDateISO').mockReturnValue('2026-09-24');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('offers the same admin actions as an icon and reports window lifetime', async () => {
    const onWindowChange = vi.fn();
    render(
      <SpecialtyRoundEntry date="2026-09-24" disabled={false} onWindowChange={onWindowChange} />
    );
    expect(screen.queryByText('Especialidades')).toBeNull();
    fireEvent.click(screen.getByTitle('Opciones de especialidades del censo'));
    fireEvent.click(screen.getByRole('button', { name: 'Reglas automáticas' }));
    expect(await screen.findByRole('dialog', { name: 'Reglas de especialidades' })).toBeVisible();
    expect(onWindowChange).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar reglas' }));
    await waitFor(() => expect(onWindowChange).toHaveBeenLastCalledWith(false));
  });

  it('shows one quiet menu with rules and round actions for an administrator', () => {
    render(<SpecialtyRoundEntry date="2026-09-24" disabled={false} />);
    const group = screen.getByTestId('specialty-actions');
    expect(screen.getByTitle('Opciones de especialidades del censo')).toBeInTheDocument();
    expect(screen.queryByText(/especialidades pendientes en este censo/i)).not.toBeInTheDocument();
    fireEvent.click(within(group).getByTitle('Opciones de especialidades del censo'));
    expect(group).toHaveAttribute('open');
    expect(within(group).getByRole('button', { name: 'Reglas automáticas' })).toBeEnabled();
    expect(within(group).getByRole('button', { name: 'Asignar especialidades' })).toBeEnabled();
  });

  it('keeps the menu visible for nurses while blocking the round outside the current day', () => {
    role.value = 'nurse_hospital';
    render(<SpecialtyRoundEntry date="2026-09-23" disabled={false} />);
    fireEvent.click(screen.getByTitle('Opciones de especialidades del censo'));
    expect(screen.queryByRole('button', { name: 'Reglas automáticas' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Asignar especialidades' })).toBeDisabled();
  });

  it('shows nurses why assignment is unavailable when no patient is pending', () => {
    role.value = 'nurse_hospital';
    candidates.count = 0;
    render(<SpecialtyRoundEntry date="2026-09-24" disabled={false} />);
    fireEvent.click(screen.getByTitle('Opciones de especialidades del censo'));
    expect(screen.getByRole('button', { name: 'Asignar especialidades' })).toBeDisabled();
    expect(screen.getByTitle('No hay pacientes pendientes de especialidad')).toBeInTheDocument();
  });

  it('blocks the administrator round outside the current day', () => {
    role.value = 'admin';
    render(<SpecialtyRoundEntry date="2026-09-23" disabled={false} />);
    fireEvent.click(screen.getByTitle('Opciones de especialidades del censo'));
    expect(screen.getByRole('button', { name: 'Asignar especialidades' })).toBeDisabled();
  });

  it('blocks rule editing and the round when census access is read-only', () => {
    render(<SpecialtyRoundEntry date="2026-09-24" disabled />);
    fireEvent.click(screen.getByTitle('Opciones de especialidades del censo'));
    expect(screen.getByRole('button', { name: 'Reglas automáticas' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Asignar especialidades' })).toBeDisabled();
  });
});
