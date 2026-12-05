// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DiagnosisInput } from '@/features/census/components/patient-row/DiagnosisInput';
import { DataFactory } from '@/tests/factories/DataFactory';

describe('DiagnosisInput', () => {
  it('edits free-text pathology directly and keeps Eloísa CIE-10 badge visible on sub-rows', () => {
    const onPathologyChange = vi.fn();
    render(
      <table>
        <tbody>
          <tr>
            <DiagnosisInput
              data={DataFactory.createMockPatient('R1', {
                patientName: 'RN Sintético',
                pathology: 'Diagnóstico inicial',
                cie10Code: 'P07.3',
                cie10Description: 'Prematuro sintético',
              })}
              isSubRow
              onChange={field => (field === 'pathology' ? onPathologyChange : vi.fn())}
            />
          </tr>
        </tbody>
      </table>
    );

    const input = screen.getByPlaceholderText('Diagnóstico (texto libre)');
    expect(screen.getByText('P07.3')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'Diagnóstico actualizado' } });
    fireEvent.blur(input);

    expect(onPathologyChange).toHaveBeenCalledWith('Diagnóstico actualizado');
  });

  it('lets a clinical crib sub-row clear a manual diagnosis lock to resume Eloísa sync', () => {
    const onMultipleUpdate = vi.fn();
    render(
      <table>
        <tbody>
          <tr>
            <DiagnosisInput
              data={DataFactory.createMockPatient('R1', {
                patientName: 'RN Sintético',
                pathology: 'Diagnóstico manual RN',
                diagnosisManualOverride: true,
              })}
              isSubRow
              onChange={() => vi.fn()}
              onMultipleUpdate={onMultipleUpdate}
            />
          </tr>
        </tbody>
      </table>
    );

    fireEvent.click(screen.getByTestId('diagnosis-restore-eloisa-R1'));
    expect(onMultipleUpdate).toHaveBeenCalledWith({
      diagnosisManualOverride: undefined,
      diagnosisManualOverrideBase: undefined,
    });
  });
});
