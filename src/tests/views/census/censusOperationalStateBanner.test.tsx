// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { resolveCensusOperationalState } from '@/features/census/controllers/censusOperationalStateController';
import { CensusOperationalStateBanner } from '@/features/census/components/CensusOperationalStateBanner';
import { PatientInputClinicalSection } from '@/features/census/components/patient-row/PatientInputCellSections';
import { DataFactory } from '@/tests/factories/DataFactory';

describe('PR 6: honest save state, quarantine banner and readOnlyReason', () => {
  it('shows persistent banner when syncQueue holds FAILED or CONFLICT tasks', () => {
    const failedState = resolveCensusOperationalState({
      branch: 'register',
      bootstrapPhase: 'record_ready',
      syncStatus: 'saved',
      hasRecord: true,
      isAuthenticated: true,
      queuedFailedCount: 2,
      queuedConflictCount: 1,
    });

    expect(failedState.shouldShowBanner).toBe(true);
    expect(failedState.severity).toBe('error');
    expect(failedState.label).toBe('Cambios pendientes sin sincronizar');
    expect(failedState.message).toContain('2 cambios fallidos');
    expect(failedState.message).toContain('1 conflicto');

    render(<CensusOperationalStateBanner state={failedState} />);
    expect(screen.getByTestId('census-operational-state-banner')).toBeInTheDocument();
    expect(screen.getByText('Cambios pendientes sin sincronizar')).toBeInTheDocument();
  });

  it('wires readOnlyReason tooltip on DiagnosisInput when clinicalEditingDisabled is active', () => {
    const patient = DataFactory.createMockPatient('R1', { patientName: '' });
    render(
      <table>
        <tbody>
          <tr>
            <PatientInputClinicalSection
              shared={{
                data: patient,
                currentDateString: '2026-11-01',
                isNewAdmission: false,
                isSubRow: true,
                isEmpty: false,
                isLocked: false,
                clinicalEditingDisabled: true,
              }}
              handleDebouncedText={() => vi.fn()}
              onChange={{
                text: () => vi.fn(),
                textValue: () => vi.fn(),
                check: () => vi.fn(),
                devices: vi.fn(),
                deviceDetails: vi.fn(),
                deviceHistory: vi.fn(),
                multiple: vi.fn(),
                deliveryRoute: vi.fn(),
              }}
            />
          </tr>
        </tbody>
      </table>
    );

    const input = screen.getByPlaceholderText('Diagnóstico (texto libre)');
    expect(input).toBeDisabled();
    expect(input).toHaveAttribute(
      'title',
      'Estamos sincronizando los últimos datos. La edición clínica se habilitará automáticamente.'
    );
  });
});
