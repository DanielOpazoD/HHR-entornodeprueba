// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { resolveCensusOperationalState } from '@/features/census/controllers/censusOperationalStateController';
import { CensusOperationalStateBanner } from '@/features/census/components/CensusOperationalStateBanner';
import { PatientInputClinicalSection } from '@/features/census/components/patient-row/PatientInputCellSections';
import { DataFactory } from '@/tests/factories/DataFactory';

describe('PR 6: honest save state, quarantine banner and readOnlyReason', () => {
  it('leaves save errors to the navbar and keeps a fallback for hosts without it', () => {
    const base = {
      branch: 'register',
      bootstrapPhase: 'record_ready',
      hasRecord: true,
      isAuthenticated: true,
    } as const;
    const view = render(
      <CensusOperationalStateBanner
        state={resolveCensusOperationalState({ ...base, syncStatus: 'saved' })}
      />
    );
    expect(screen.queryByTestId('census-operational-state-banner')).toBeNull();
    view.rerender(
      <CensusOperationalStateBanner
        state={resolveCensusOperationalState({ ...base, syncStatus: 'error' })}
      />
    );
    expect(screen.queryByRole('alert')).toBeNull();
    view.rerender(
      <CensusOperationalStateBanner
        hasSyncIndicator={false}
        state={resolveCensusOperationalState({ ...base, syncStatus: 'error' })}
      />
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Guardado sin confirmar');
    expect(screen.queryByText(/cola local/i)).toBeNull();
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
