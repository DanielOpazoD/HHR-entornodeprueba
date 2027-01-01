// @vitest-environment jsdom
import userEvent from '@testing-library/user-event';
import { fireEvent, render as renderBare, screen, waitFor } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { BEDS } from '@/constants/beds';
import { PatientBedConfig } from '@/features/census/components/patient-row/PatientBedConfig';
import {
  MEDICAL_DISCHARGE_DESCRIPTION,
  NURSING_DISCHARGE_DESCRIPTION,
} from '@/features/census/components/patient-row/RayenDischargeBadges';
import { DataFactory } from '@/tests/factories/DataFactory';
import { CensusTestHarness, createCensusTestUIValue } from '@/tests/support/censusTestHarness';

const reportMocks = vi.hoisted(() => ({
  download: vi.fn(async () => ({ ok: true })),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock('@/features/rayen-import/census-status', () => ({
  loadRayenHospitalizationBridge: async () => ({
    requestRayenHospitalizationDocument: reportMocks.download,
  }),
}));
const ui = createCensusTestUIValue({ success: reportMocks.success, error: reportMocks.error });
const wrapper = ({ children }: { children: ReactNode }) => (
  <CensusTestHarness ui={ui}>{children}</CensusTestHarness>
);
const render = (node: ReactElement) => renderBare(node, { wrapper });

describe('PatientBedConfig', () => {
  it('opens by keyboard and returns focus to its visible trigger on Escape', async () => {
    const user = userEvent.setup();
    render(
      <table>
        <tbody>
          <tr>
            <PatientBedConfig
              bed={BEDS[0]}
              data={DataFactory.createMockPatient(BEDS[0].id)}
              currentDateString="2026-07-25"
              isBlocked={false}
              hasCompanion={false}
              hasClinicalCrib={false}
              isCunaMode={false}
              onToggleMode={vi.fn()}
              onToggleCompanion={vi.fn()}
              onToggleClinicalCrib={vi.fn()}
              onUpdateClinicalCrib={vi.fn()}
            />
          </tr>
        </tbody>
      </table>
    );
    const trigger = screen.getByRole('button', { name: 'Configuración de cama' });
    expect(trigger).toHaveClass('min-h-6', 'min-w-6', 'focus-visible:outline');
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    trigger.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('menuitem', { name: 'Agregar cuna' })).toHaveFocus();
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await user.keyboard('{Escape}');
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('places the isolation badge in the bed column below hospitalization days', () => {
    const data = DataFactory.createMockPatient(BEDS[0].id, {
      patientName: 'Paciente Aislado',
      admissionDate: '2026-07-20',
      isIsolated: true,
      isolationType: 'Contacto y gotitas',
    });

    render(
      <table>
        <tbody>
          <tr>
            <PatientBedConfig
              bed={BEDS[0]}
              data={data}
              currentDateString="2026-07-25"
              isBlocked={false}
              hasCompanion={false}
              hasClinicalCrib={false}
              isCunaMode={false}
              onToggleMode={vi.fn()}
              onToggleCompanion={vi.fn()}
              onToggleClinicalCrib={vi.fn()}
              onUpdateClinicalCrib={vi.fn()}
              readOnly
            />
          </tr>
        </tbody>
      </table>
    );

    const days = screen.getByText('5d');
    const badge = screen.getByLabelText('Aislamiento: Contacto y gotitas');
    expect(days.compareDocumentPosition(badge) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('omits the amber location editor on box UEA beds', () => {
    const boxBed = BEDS.find(bed => bed.id === 'BOX1');
    if (!boxBed) throw new Error('BOX1 bed definition is missing');

    render(
      <table>
        <tbody>
          <tr>
            <PatientBedConfig
              bed={{ ...boxBed, isExtra: true }}
              data={DataFactory.createMockPatient('BOX1', {
                patientName: 'Paciente Box',
                admissionDate: '2026-07-20',
                location: 'AMQI / B1UEA',
              })}
              currentDateString="2026-07-25"
              isBlocked={false}
              hasCompanion={false}
              hasClinicalCrib={false}
              isCunaMode={false}
              onToggleMode={vi.fn()}
              onToggleCompanion={vi.fn()}
              onToggleClinicalCrib={vi.fn()}
              onUpdateClinicalCrib={vi.fn()}
              readOnly
            />
          </tr>
        </tbody>
      </table>
    );

    expect(screen.queryByPlaceholderText('Ubicación')).toBeNull();
  });

  it('marks the bed when Eloísa already registered the medical discharge', () => {
    render(
      <table>
        <tbody>
          <tr>
            <PatientBedConfig
              bed={BEDS[0]}
              data={DataFactory.createMockPatient('R1', {
                patientName: 'Paciente Con Alta Médica',
                admissionDate: '2026-07-20',
                dischargeVerification: {
                  medicalEpicrisis: 'confirmed',
                  nursingEpicrisis: 'not-detected',
                  encounterId: '8801',
                  registeredAt: '2026-07-25T09:45:00.000Z',
                },
              })}
              currentDateString="2026-07-25"
              isBlocked={false}
              hasCompanion={false}
              hasClinicalCrib={false}
              isCunaMode={false}
              onToggleMode={vi.fn()}
              onToggleCompanion={vi.fn()}
              onToggleClinicalCrib={vi.fn()}
              onUpdateClinicalCrib={vi.fn()}
            />
          </tr>
        </tbody>
      </table>
    );

    expect(screen.getByLabelText(new RegExp(MEDICAL_DISCHARGE_DESCRIPTION))).toBeInTheDocument();
    expect(screen.queryByLabelText(new RegExp(NURSING_DISCHARGE_DESCRIPTION))).toBeNull();
  });

  it('marks the bed when Eloísa already registered the nursing discharge', () => {
    render(
      <table>
        <tbody>
          <tr>
            <PatientBedConfig
              bed={BEDS[0]}
              data={DataFactory.createMockPatient('R1', {
                patientName: 'Paciente Con Alta de Enfermería',
                admissionDate: '2026-07-20',
                dischargeVerification: {
                  medicalEpicrisis: 'not-detected',
                  nursingEpicrisis: 'confirmed',
                },
              })}
              currentDateString="2026-07-25"
              isBlocked={false}
              hasCompanion={false}
              hasClinicalCrib={false}
              isCunaMode={false}
              onToggleMode={vi.fn()}
              onToggleCompanion={vi.fn()}
              onToggleClinicalCrib={vi.fn()}
              onUpdateClinicalCrib={vi.fn()}
            />
          </tr>
        </tbody>
      </table>
    );

    expect(screen.getByLabelText(new RegExp(NURSING_DISCHARGE_DESCRIPTION))).toBeInTheDocument();
    expect(screen.queryByLabelText(new RegExp(MEDICAL_DISCHARGE_DESCRIPTION))).toBeNull();
  });

  it('downloads the specific epicrisis from either discharge badge with separate click targets', async () => {
    render(
      <table>
        <tbody>
          <tr>
            <PatientBedConfig
              bed={BEDS[0]}
              data={DataFactory.createMockPatient('R1', {
                patientName: 'Paciente Con Ambas Altas',
                admissionDate: '2026-07-20',
                dischargeVerification: {
                  medicalEpicrisis: 'confirmed',
                  nursingEpicrisis: 'confirmed',
                  encounterId: '8801',
                },
              })}
              currentDateString="2026-07-25"
              isBlocked={false}
              hasCompanion={false}
              hasClinicalCrib={false}
              isCunaMode={false}
              onToggleMode={vi.fn()}
              onToggleCompanion={vi.fn()}
              onToggleClinicalCrib={vi.fn()}
              onUpdateClinicalCrib={vi.fn()}
            />
          </tr>
        </tbody>
      </table>
    );

    const nursing = screen.getByLabelText(new RegExp(NURSING_DISCHARGE_DESCRIPTION));
    const medical = screen.getByLabelText(new RegExp(MEDICAL_DISCHARGE_DESCRIPTION));
    const container = screen.getByTestId('rayen-discharge-badges');
    // Orden pedido: primero el alta médica en verde, después la de enfermería.
    expect(container.firstElementChild).toBe(medical);
    expect(nursing).not.toHaveClass('-ml-1');
    expect(medical).toBeEnabled();
    expect(nursing).toBeEnabled();
    for (const [badge, documentType] of [
      [medical, 'epicrisis'],
      [nursing, 'nursing-epicrisis'],
    ] as const) {
      fireEvent.click(badge);
      await waitFor(() =>
        expect(reportMocks.download).toHaveBeenCalledWith(
          expect.objectContaining({ clinicalEpisodeId: '8801', documentType })
        )
      );
      await waitFor(() => expect(badge).toBeEnabled());
    }
    expect(container).toContainElement(nursing);
    // Ambas altas usan el mismo ícono: el color es lo único que las distingue.
    expect(nursing.querySelector('svg')?.getAttribute('class')).toBe(
      medical.querySelector('svg')?.getAttribute('class')
    );
    expect(nursing).toHaveClass('text-sky-700');
    expect(medical).toHaveClass('text-emerald-700');
    expect(medical).not.toHaveClass('ring-1', 'shadow-sm');
    expect(nursing).not.toHaveClass('ring-1', 'shadow-sm');
  });

  it('omits the markers while Eloísa has not registered any discharge', () => {
    render(
      <table>
        <tbody>
          <tr>
            <PatientBedConfig
              bed={BEDS[0]}
              data={DataFactory.createMockPatient('R1', {
                patientName: 'Paciente Sin Altas',
                admissionDate: '2026-07-20',
                dischargeVerification: {
                  medicalEpicrisis: 'not-detected',
                  nursingEpicrisis: 'unknown',
                },
              })}
              currentDateString="2026-07-25"
              isBlocked={false}
              hasCompanion={false}
              hasClinicalCrib={false}
              isCunaMode={false}
              onToggleMode={vi.fn()}
              onToggleCompanion={vi.fn()}
              onToggleClinicalCrib={vi.fn()}
              onUpdateClinicalCrib={vi.fn()}
            />
          </tr>
        </tbody>
      </table>
    );

    expect(screen.queryByTestId('rayen-discharge-badges')).toBeNull();
  });

  it('shows the CMA bed-change alarm on a converted bed and confirms dismissal inline', () => {
    const onDismissCmaBedReminder = vi.fn();
    render(
      <table>
        <tbody>
          <tr>
            <PatientBedConfig
              bed={BEDS[0]}
              data={DataFactory.createMockPatient('R1', {
                patientName: 'Paciente CMA Pernocta',
                admissionDate: '2026-07-24',
                bedReview: {
                  day: '2026-07-25',
                  validThrough: '2026-07-25',
                  at: '2026-07-25T20:00:00.000Z',
                  by: 'Enfermería',
                  actorId: 'nurse-1',
                  episode: 'ep-cma-1',
                  evidence: 'cma-overnight-stay',
                  runId: 'run-test',
                  confirmedBedId: 'R1',
                  fromBedId: 'CMA_R1',
                },
              })}
              currentDateString="2026-07-25"
              isBlocked={false}
              hasCompanion={false}
              hasClinicalCrib={false}
              isCunaMode={false}
              onToggleMode={vi.fn()}
              onToggleCompanion={vi.fn()}
              onToggleClinicalCrib={vi.fn()}
              onUpdateClinicalCrib={vi.fn()}
              onDismissCmaBedReminder={onDismissCmaBedReminder}
            />
          </tr>
        </tbody>
      </table>
    );

    const alarm = screen.getByTestId('cma-bed-change-alarm');
    expect(alarm).toHaveTextContent('Cambiar CMA');
    fireEvent.click(alarm);
    expect(screen.getByTestId('cma-bed-change-confirm')).toBeInTheDocument();
    expect(onDismissCmaBedReminder).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole('button', { name: 'Confirmar aviso de cambio CMA en Gestión de Camas' })
    );
    expect(onDismissCmaBedReminder).toHaveBeenCalledOnce();
  });
});
