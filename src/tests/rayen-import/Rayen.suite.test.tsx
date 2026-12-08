// @vitest-environment jsdom
import { EMPTY_PATIENT } from '@/constants/patient';
import { RayenImportPreviewModal } from '@/features/rayen-import/components/RayenImportPreviewModal';
import { RayenNursingShiftProposalModal } from '@/features/rayen-import/components/RayenNursingShiftProposalModal';
import { RayenReportEgresoStamp } from '@/features/rayen-import/components/RayenReportEgresoStamp';
import { RayenSyncHistoryModal } from '@/features/rayen-import/components/RayenSyncHistoryModal';
import { SYNC_TONE } from '@/features/rayen-import/components/syncTone';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import type { NursingStaffingProposal } from '@/features/rayen-import/contracts/nursingShiftInference';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';

describe('RayenImportPreviewModalCmaAdmission', () => {
  const cmaAdmissionDiff: CensusImportDiff = {
    admissions: [
      {
        bedId: 'R1',
        isCma: true,
        patient: { ...EMPTY_PATIENT, bedId: 'R1', patientName: 'Paciente CMA' },
        source: {
          encounterId: 'CMA-1',
          run: '11.111.111-1',
          firstGivenName: 'Paciente',
          firstFamilyName: 'CMA',
          service: 'Área quirúrgica indiferenciada',
          room: 'CMA R1',
          bed: 'CMAR1',
        },
      },
    ],
    updates: [],
    moves: [],
    discharges: [],
    pendingAdministrativeDischarges: [],
    conflicts: [],
    unchangedCount: 0,
    summary: {
      admissions: 1,
      updates: 0,
      moves: 0,
      discharges: 0,
      pendingAdministrativeDischarges: 0,
      conflicts: 0,
      unchanged: 0,
    },
  };

  describe('Rayen CMA first-sync admission review', () => {
    it('requires an explicit incorporate decision before confirming a CMA-source admission', () => {
      const onConfirm = vi.fn();
      render(
        <RayenImportPreviewModal
          isOpen
          diff={cmaAdmissionDiff}
          error={null}
          onConfirm={onConfirm}
          onCancel={vi.fn()}
        />
      );

      expect(screen.getByText('Revisar ingresos provenientes de CMA (1)')).toBeVisible();
      expect(screen.getByTestId('rayen-import-preview')).toHaveTextContent('Paciente CMA');
      expect(screen.getByText('(procedencia CMA)')).toBeVisible();
      const confirm = screen.getByRole('button', { name: 'Confirmar e importar' });
      expect(confirm).toBeDisabled();
      // A decision that blocks confirming is told apart by shape and icon, not by an alarm colour.
      const panel = screen.getByText('Revisar ingresos provenientes de CMA (1)').parentElement!;
      expect(panel).toHaveClass(...SYNC_TONE.action.surface.split(' '));
      expect(panel.querySelector('svg')).not.toBeNull();

      fireEvent.click(
        screen.getByRole('radio', {
          name: 'Incorporar al censo en la cama R1',
        })
      );
      expect(confirm).toBeEnabled();
      fireEvent.click(confirm);

      expect(onConfirm).toHaveBeenCalledWith(false, undefined, [
        { admissionKey: '["CMA-1","R1",null,"","Paciente CMA"]', disposition: 'admit' },
      ]);
    });

    it('allows deferring the patient and explains that a future sync will propose it again', () => {
      const onConfirm = vi.fn();
      render(
        <RayenImportPreviewModal
          isOpen
          diff={cmaAdmissionDiff}
          error={null}
          onConfirm={onConfirm}
          onCancel={vi.fn()}
        />
      );

      fireEvent.click(screen.getByRole('radio', { name: /No incorporar por ahora/i }));
      expect(
        screen.getByText('Se volverá a proponer mientras continúe presente en Eloísa.')
      ).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: 'Confirmar e importar' }));

      expect(onConfirm).toHaveBeenCalledWith(false, undefined, [
        { admissionKey: '["CMA-1","R1",null,"","Paciente CMA"]', disposition: 'defer' },
      ]);
    });

    it('requires a new decision when the proposed physical bed changes', () => {
      const onConfirm = vi.fn();
      const { rerender } = render(
        <RayenImportPreviewModal
          isOpen
          diff={cmaAdmissionDiff}
          error={null}
          onConfirm={onConfirm}
          onCancel={vi.fn()}
        />
      );
      fireEvent.click(screen.getByRole('radio', { name: 'Incorporar al censo en la cama R1' }));
      expect(screen.getByRole('button', { name: 'Confirmar e importar' })).toBeEnabled();

      const changedDiff: CensusImportDiff = {
        ...cmaAdmissionDiff,
        admissions: cmaAdmissionDiff.admissions.map(admission => ({
          ...admission,
          bedId: 'R2',
          patient: { ...admission.patient, bedId: 'R2' },
        })),
      };
      rerender(
        <RayenImportPreviewModal
          isOpen
          diff={changedDiff}
          error={null}
          onConfirm={onConfirm}
          onCancel={vi.fn()}
        />
      );

      expect(screen.getByRole('button', { name: 'Confirmar e importar' })).toBeDisabled();
      expect(
        screen.getByRole('radio', { name: 'Incorporar al censo en la cama R2' })
      ).not.toBeChecked();
    });
  });
});

describe('RayenNursingShiftProposalModal', () => {
  const proposal: NursingStaffingProposal = {
    censusDate: '2026-07-20',
    day: {
      names: ['Ana Pérez'],
      candidates: [
        {
          name: 'Ana Pérez',
          records: 4,
          patients: 3,
          activeHours: 3,
          score: 25,
          hasShiftChange: true,
          catalogMatched: true,
        },
      ],
      ignoredBoundaryRecords: 2,
      ignoredBoundaryEvidence: [
        {
          name: 'Claudia Saliente',
          role: 'Enfermera(o)',
          recordedAt: '2026-07-20T08:35:00',
          source: 'vital-signs',
          boundary: 'day_start',
        },
        {
          name: 'Ana Pérez',
          role: 'Enfermera(o)',
          recordedAt: '2026-07-20T08:42:00',
          source: 'medication-administration',
          boundary: 'day_start',
        },
      ],
      ambiguous: false,
    },
    night: {
      names: ['Berta Soto'],
      candidates: [
        {
          name: 'Berta Soto',
          records: 2,
          patients: 2,
          activeHours: 2,
          score: 16,
          hasShiftChange: false,
          catalogMatched: false,
        },
      ],
      ignoredBoundaryRecords: 0,
      ambiguous: false,
    },
  };

  const renderProposal = (props: ComponentProps<typeof RayenNursingShiftProposalModal>) =>
    render(
      <>
        <div id="rayen-nursing-shift-slot" />
        <RayenNursingShiftProposalModal {...props} />
      </>
    );

  describe('RayenNursingShiftProposalModal', () => {
    it('keeps confirmation explicit and blocks dismissal while applying', () => {
      const onCancel = vi.fn();
      const onConfirm = vi.fn();
      renderProposal({ proposal, isBusy: true, error: null, onConfirm, onCancel });
      expect(screen.getByRole('button', { name: 'Aplicando…' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Mantener actual' })).toBeDisabled();
      expect(screen.queryByRole('button', { name: 'Cerrar modal' })).not.toBeInTheDocument();
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(onCancel).not.toHaveBeenCalled();
      expect(onConfirm).not.toHaveBeenCalled();
    });

    it('shows evidence and requires explicit confirmation before filling vacancies', () => {
      const onConfirm = vi.fn();
      const onCancel = vi.fn();
      renderProposal({
        proposal,
        isBusy: false,
        error: null,
        onConfirm,
        onCancel,
      });

      expect(screen.getByText('Ana Pérez')).toBeInTheDocument();
      expect(screen.getByText('Berta Soto')).toBeInTheDocument();
      expect(screen.getByText(/4 registros · 3 pacientes/)).toBeInTheDocument();
      expect(screen.getByText(/coincide con nómina HHR/)).toBeInTheDocument();
      expect(screen.getByText('Ver detalle · 2 registros').closest('details')).not.toHaveAttribute(
        'open'
      );
      fireEvent.click(screen.getByText('Ver detalle · 2 registros'));
      expect(screen.getByText(/Claudia Saliente · 20-07 08:35/)).toBeVisible();
      // An administration record is written in mainland time and shown in Rapa Nui time.
      expect(screen.getByText(/Ana Pérez · 20-07 06:42/)).toBeVisible();
      expect(screen.getAllByText(/Ventana de relevo: primeros 60 min del turno día/)).toHaveLength(
        2
      );

      expect(screen.getByRole('dialog', { name: 'Dotación clínica identificada' })).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: 'Aplicar propuesta' }));
      expect(onConfirm).toHaveBeenCalledTimes(1);
      expect(onCancel).not.toHaveBeenCalled();
    });

    it('shows TENS separately from nursing with its own shift evidence', () => {
      renderProposal({
        proposal: {
          ...proposal,
          tensDay: {
            names: ['Jimena Yáñez'],
            candidates: [
              {
                name: 'Jimena Yáñez',
                records: 5,
                patients: 2,
                activeHours: 3,
                score: 21,
                hasShiftChange: false,
                catalogMatched: false,
              },
            ],
            ignoredBoundaryRecords: 0,
            ambiguous: false,
          },
        },
        isBusy: false,
        error: null,
        onConfirm: vi.fn(),
        onCancel: vi.fn(),
      });

      expect(screen.getByText('TENS · Turno largo')).toBeVisible();
      expect(screen.getByText('Jimena Yáñez')).toBeVisible();
    });

    it('reports an already synchronized shift without proposing another write', () => {
      const onConfirm = vi.fn();
      const onCancel = vi.fn();
      renderProposal({
        proposal: {
          ...proposal,
          day: {
            ...proposal.day,
            names: [],
            alreadyAssigned: ['Ana Pérez'],
            ignoredBoundaryRecords: 0,
            ignoredBoundaryEvidence: [],
          },
          night: { ...proposal.night, names: [], alreadyAssigned: ['Berta Soto'] },
        },
        isBusy: false,
        error: null,
        onConfirm,
        onCancel,
      });

      expect(screen.queryByTestId('rayen-nursing-shift-proposal')).not.toBeInTheDocument();
      expect(onCancel).not.toHaveBeenCalled();
      expect(onConfirm).not.toHaveBeenCalled();
    });

    it('surfaces an ambiguous shift without offering an unsafe write', () => {
      const onCancel = vi.fn();
      renderProposal({
        proposal: {
          ...proposal,
          day: { ...proposal.day, names: [], ambiguous: true },
          night: { ...proposal.night, names: [], candidates: [] },
        },
        isBusy: false,
        error: null,
        onConfirm: vi.fn(),
        onCancel,
      });

      expect(screen.getByTestId('rayen-nursing-shift-proposal')).toBeVisible();
      expect(screen.getByText(/Un cupo quedó sin sugerencia/)).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Aplicar propuesta' })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Entendido' }));
      expect(onCancel).toHaveBeenCalledTimes(1);
    });

    it('does not report a vacant nurse slot when both standard slots are covered', () => {
      renderProposal({
        proposal: {
          ...proposal,
          day: {
            ...proposal.day,
            names: ['Camila Soto', 'Pedro Moreno'],
            ambiguous: true,
          },
          night: { ...proposal.night, names: [], candidates: [] },
        },
        isBusy: false,
        error: null,
        onConfirm: vi.fn(),
        onCancel: vi.fn(),
      });

      expect(screen.queryByText(/Un cupo quedó sin sugerencia/)).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Aplicar propuesta' })).toBeEnabled();
    });

    it('keeps the warning when two displayed labels resolve to the same nurse', () => {
      renderProposal({
        proposal: {
          ...proposal,
          day: {
            ...proposal.day,
            names: ['María Pérez', 'Maria Perez'],
            candidates: [
              {
                name: 'María Pérez',
                observedNames: ['María Pérez', 'Maria Perez'],
                records: 4,
                patients: 3,
                activeHours: 3,
                score: 25,
                hasShiftChange: false,
                catalogMatched: true,
              },
            ],
            ambiguous: true,
          },
          night: { ...proposal.night, names: [], candidates: [] },
        },
        isBusy: false,
        error: null,
        onConfirm: vi.fn(),
        onCancel: vi.fn(),
      });

      expect(screen.getByText(/Un cupo quedó sin sugerencia/)).toBeVisible();
    });

    it('keeps exclusion-only evidence visible without offering a write', () => {
      renderProposal({
        proposal: {
          censusDate: proposal.censusDate,
          day: { ...proposal.day, names: [], candidates: [] },
          night: { names: [], candidates: [], ignoredBoundaryRecords: 0, ambiguous: false },
        },
        isBusy: false,
        error: null,
        onConfirm: vi.fn(),
        onCancel: vi.fn(),
      });

      expect(screen.getByTestId('rayen-nursing-shift-proposal')).toBeVisible();
      expect(screen.getByText('Ver detalle · 2 registros')).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Aplicar propuesta' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Entendido' })).toBeVisible();
    });

    it('keeps a concurrent no-op visible so the user can review the current assignment', () => {
      const error =
        'La dotación clínica ya está sincronizada o cambió mientras revisabas la propuesta. Revisa la asignación actual.';

      renderProposal({
        proposal,
        isBusy: false,
        error,
        onConfirm: vi.fn(),
        onCancel: vi.fn(),
      });

      expect(screen.getByText(error)).toBeVisible();
      expect(screen.getByRole('button', { name: 'Aplicar propuesta' })).toBeEnabled();
    });

    it('warns explicitly when confirmation will replace the standard nurse roster', () => {
      renderProposal({
        proposal: {
          ...proposal,
          day: {
            ...proposal.day,
            names: ['Ana Pérez', 'Berta Soto'],
            currentNames: ['Noche 1', 'Noche 2'],
            replaceStandardSlots: true,
          },
          night: { ...proposal.night, names: [], candidates: [] },
        },
        isBusy: false,
        error: null,
        onConfirm: vi.fn(),
        onCancel: vi.fn(),
      });

      expect(
        screen.getByText('Se reemplazará la asignación actual: Noche 1, Noche 2.')
      ).toBeVisible();
      expect(screen.getByText(/los cupos adicionales no cambiarán/)).toBeVisible();
    });

    it('keeps an explicit no-data result inside the synchronization flow', () => {
      renderProposal({
        proposal: {
          censusDate: proposal.censusDate,
          day: { names: [], candidates: [], ignoredBoundaryRecords: 0, ambiguous: false },
          night: { names: [], candidates: [], ignoredBoundaryRecords: 0, ambiguous: false },
        },
        isBusy: false,
        error: null,
        onConfirm: vi.fn(),
        onCancel: vi.fn(),
      });

      expect(screen.queryByTestId('rayen-nursing-shift-proposal')).not.toBeInTheDocument();
    });
  });
});

describe('RayenReportEgresoStamp', () => {
  const entry = {
    run: '11.111.111-1',
    encounterId: '910080',
    patientName: 'Rn De Paciente Sintética',
    bedLabel: 'H4C2',
    destino: 'Domicilio',
    fechaEgreso: '13-09-2026 16:44',
    correctedDay: '2026-09-13',
    correctedTime: '14:44',
    kind: 'alta' as const,
    status: 'Vivo' as const,
    fromClinicalCrib: true,
  };

  describe('Rayen report-only discharge stamp', () => {
    it('shows the Rapa Nui clock instead of the mainland bulk-report clock', () => {
      render(<RayenReportEgresoStamp entry={entry} isPreviousDay={false} />);

      expect(screen.getByText(/13-09-2026 14:44 \(hora isla\)/)).toBeInTheDocument();
      expect(screen.queryByText(/16:44/)).not.toBeInTheDocument();
    });

    it('explains when the movement will be filed on the prior clinical day', () => {
      render(<RayenReportEgresoStamp entry={entry} isPreviousDay />);

      expect(screen.getByText(/se grabará en ese día, no hoy/)).toBeInTheDocument();
    });
  });
});

describe('rayenSyncExecutionPresentation', () => {
  describe('Rayen contextual synchronization presentation', () => {
    it('keeps the selected historical census date visible in review', () => {
      render(
        <RayenImportPreviewModal
          isOpen
          diff={null}
          error={null}
          targetDate="2026-08-01"
          onConfirm={vi.fn()}
          onCancel={vi.fn()}
        />
      );

      expect(screen.getByTestId('rayen-import-target-date')).toHaveTextContent(
        'Censo del 01-08-2026'
      );
    });

    it('ya no existe estado de espera dentro del modal: el progreso vive en la barra', () => {
      render(
        <RayenImportPreviewModal
          isOpen
          diff={null}
          stage={{ type: 'persisting_structure' }}
          error={null}
          targetDate="2026-08-01"
          onConfirm={vi.fn()}
          onCancel={vi.fn()}
        />
      );

      expect(screen.queryByTestId('rayen-import-working-state')).not.toBeInTheDocument();
    });

    it('labels history with the selected census date instead of today', () => {
      render(
        <RayenSyncHistoryModal
          isOpen
          onClose={vi.fn()}
          history={[]}
          recovery={null}
          recoveryBusy={false}
          onRecoveryAction={vi.fn()}
          targetDate="2026-08-01"
        />
      );

      expect(screen.getByRole('dialog')).toHaveAccessibleName(
        'Historial de sincronización · 01-08-2026'
      );
    });
  });
});
