// @vitest-environment jsdom
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TransferPaperworkSettingsPanel } from '@/features/census/components/TransferPaperworkSettingsPanel';
import type { TransferPaperworkConfiguration } from '@/features/census/services/transfer-paperwork/configuration';
import { TransferPaperworkPolicyConflictError } from '@/features/census/services/transfer-paperwork/policyStore';
import { createAuthRender, createTestAuthValue } from '@/tests/support/authTestContext';
import type { UserRole } from '@/types/authRoleTypes';

const { getPolicy, save, auth } = vi.hoisted(() => ({
  getPolicy: vi.fn(),
  save: vi.fn(),
  auth: { role: 'admin' as UserRole },
}));

vi.unmock('@/context/AuthContext');
const render = createAuthRender(() => createTestAuthValue(auth));
vi.mock('@/features/census/hooks/useTransferPaperworkPolicy', () => ({
  useTransferPaperworkPolicy: getPolicy,
}));
vi.mock('@/features/census/services/transfer-paperwork/policyStore', () => ({
  TransferPaperworkPolicyConflictError: class extends Error {},
}));

const defaultConfiguration: TransferPaperworkConfiguration = {
  'hospital-salvador': {
    'salvador-ambulance': { ambulanceNotes: { mode: 'hidden' } },
  },
};

const chooseCovid = () =>
  fireEvent.change(screen.getByLabelText('Documento', { exact: true }), {
    target: { value: 'salvador-covid' },
  });

const searchFor = (label: string) =>
  fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar campo' }), {
    target: { value: label },
  });
const changeMode = (label: string, mode: string) => {
  searchFor(label);
  fireEvent.change(screen.getByRole('combobox', { name: label }), { target: { value: mode } });
};

describe('TransferPaperworkSettingsPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.role = 'admin';
    save.mockReset().mockResolvedValue(8);
    getPolicy.mockReturnValue({ policy: defaultConfiguration, revision: 7, status: 'ready', save });
  });

  it('prevents non-admin access before the policy hook mounts', () => {
    auth.role = 'nurse_hospital';
    render(<TransferPaperworkSettingsPanel />);
    expect(screen.queryByRole('button', { name: 'Guardar configuración' })).not.toBeInTheDocument();
    expect(getPolicy).not.toHaveBeenCalled();
  });

  it('saves only on explicit submit, keeping omission separate from a fixed institutional value', async () => {
    render(<TransferPaperworkSettingsPanel />);
    expect(screen.getByRole('combobox', { name: 'Hospital de destino' })).toHaveValue(
      'hospital-salvador'
    );
    chooseCovid();
    expect(screen.queryByRole('combobox', { name: 'Nombre del paciente' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'RUN' })).not.toBeInTheDocument();
    searchFor('Tos');
    expect(
      within(screen.getByRole('combobox', { name: 'Tos' })).queryByRole('option', {
        name: 'Fijar valor institucional',
      })
    ).not.toBeInTheDocument();
    changeMode('Tos', 'hidden');
    changeMode('Cargo de la persona responsable', 'fixed');
    const value = screen.getByRole('textbox', {
      name: 'Valor fijo para Cargo de la persona responsable',
    });
    fireEvent.change(value, { target: { value: '  Equipo  de prueba  ' } });
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('Cambios sin guardar.');

    fireEvent.click(screen.getByRole('button', { name: 'Guardar configuración' }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        {
          'hospital-salvador': {
            'salvador-covid': {
              covidCough: { mode: 'hidden' },
              covidPreparedRole: { mode: 'fixed', value: 'Equipo de prueba' },
            },
            'salvador-ambulance': { ambulanceNotes: { mode: 'hidden' } },
          },
        },
        7
      )
    );
    expect(await screen.findByText('Configuración de formularios guardada.')).toBeInTheDocument();
  });

  it('blocks empty fixed values and preserves unsaved edits after a failed save', async () => {
    save.mockRejectedValueOnce(new Error('internal fixture'));
    render(<TransferPaperworkSettingsPanel />);
    chooseCovid();
    changeMode('Cargo de la persona responsable', 'fixed');
    searchFor('Tos');
    const submit = screen.getByRole('button', { name: 'Guardar configuración' });
    fireEvent.click(submit);
    const input = screen.getByRole('textbox', {
      name: 'Valor fijo para Cargo de la persona responsable',
    });
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(save).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: 'Equipo de prueba' } });
    fireEvent.click(submit);
    expect(await screen.findByText(/No se pudo guardar la configuración/)).toBeInTheDocument();
    expect(input).toHaveValue('Equipo de prueba');
    expect(screen.queryByText('internal fixture')).not.toBeInTheDocument();
  });

  it('keeps edits visible during a revision conflict and reloads only after explicit discard', async () => {
    save.mockRejectedValueOnce(new TransferPaperworkPolicyConflictError());
    render(<TransferPaperworkSettingsPanel />);
    chooseCovid();
    changeMode('Tos', 'hidden');
    const submit = screen.getByRole('button', { name: 'Guardar configuración' });
    fireEvent.click(submit);
    expect(await screen.findByText(/La configuración cambió en otra sesión/)).toBeInTheDocument();
    expect(submit).toBeDisabled();
    expect(screen.getByRole('combobox', { name: 'Tos' })).toHaveValue('hidden');

    fireEvent.click(screen.getByRole('button', { name: 'Descartar cambios' }));
    expect(screen.queryByText(/La configuración cambió en otra sesión/)).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Tos' })).toHaveValue('visible');
  });
});
