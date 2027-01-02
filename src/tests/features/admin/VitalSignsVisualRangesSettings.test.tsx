// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  VitalSignsColorsSetting,
  VitalSignsVisualRangesSettings,
} from '@/features/admin/components/VitalSignsVisualRangesSettings';
import { TableConfigContext } from '@/context/TableConfigContext';
import { UIProvider } from '@/context/UIContext';
import { createCensusTestTableConfigValue } from '@/tests/support/censusTestHarness';

describe('VitalSignsVisualRangesSettings', () => {
  it('documents every age profile without suggesting that a bed selects it', () => {
    render(<VitalSignsVisualRangesSettings />);
    fireEvent.click(screen.getByText('Alarmas visuales de signos vitales'));

    expect(screen.getByText('Sin edad suficiente')).toBeInTheDocument();
    expect(screen.getByText('RN · 0–27 días')).toBeInTheDocument();
    expect(screen.getByText('<1 año · desde 28 días')).toBeInTheDocument();
    expect(screen.getByText('1–4 años')).toBeInTheDocument();
    expect(screen.getByText('5–11 años')).toBeInTheDocument();
    expect(screen.getByText('12–17 años')).toBeInTheDocument();
    expect(screen.getByText('Adulto · ≥18 años')).toBeInTheDocument();
    expect(screen.getByText(/la cama no lo modifica/i)).toBeInTheDocument();
    expect(screen.getByText(/Queensland Health CEWT/i)).toBeInTheDocument();
  });
});

describe('Configuración › Colores de alerta en signos vitales', () => {
  it('starts on and turns the colours off for every user through the shared configuration', () => {
    const setCensusSetting = vi.fn().mockResolvedValue(undefined);
    render(
      <UIProvider>
        <TableConfigContext.Provider value={createCensusTestTableConfigValue({ setCensusSetting })}>
          <VitalSignsColorsSetting />
        </TableConfigContext.Provider>
      </UIProvider>
    );
    const toggle = screen.getByRole('button', {
      name: 'Mostrar colores de alerta en signos vitales',
    });
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(/Los rangos no cambian/)).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(setCensusSetting).toHaveBeenCalledWith('vitalColorsVisible', false);
  });
});
