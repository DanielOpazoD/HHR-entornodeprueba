// @vitest-environment jsdom
import { repairRecord } from './clinicalCribDischargeRepairs.fixtures';
import { EMPTY_PATIENT } from '@/constants/patient';
import { getActiveDischarges } from '@/domain/movements/movementTombstonePolicy';
import { RayenImportPreviewModal } from '@/features/rayen-import/components/RayenImportPreviewModal';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { planRayenCensusImport } from '@/features/rayen-import/importRayenCensusUseCase';
import { DischargeDataSchema } from '@/schemas/zod/movements';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

describe('RayenImportPreviewModal movements', () => {
  describe('RayenImportPreviewModal Cuna RN identity', () => {
    it('shows only the newborn when a placement and a maternal update share one bed', () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const mother = {
        ...EMPTY_PATIENT,
        bedId: 'H4C1',
        patientName: 'Serimi Vibe Muvapu Tode Acid',
      };
      const diff: CensusImportDiff = {
        admissions: [],
        updates: [
          {
            bedId: 'H4C1',
            rut: '10.000.123-3',
            patientName: mother.patientName,
            changes: [{ field: 'pathology', from: '', to: 'Parto único espontáneo' }],
            patient: mother,
            source: { encounterId: 'mother-episode' } as never,
          },
          {
            bedId: 'H4C1',
            rut: '10.000.123-3',
            patientName: 'RN de Serimi Tode Acid',
            changes: [
              { field: 'pathology', from: '', to: 'Producto único, nacido en hospital' },
              {
                field: 'clinicalCrib',
                from: undefined,
                to: { ...EMPTY_PATIENT, patientName: 'RN de Serimi Tode Acid' },
              },
            ],
            patient: mother,
            source: { encounterId: 'newborn-episode' } as never,
          },
        ],
        moves: [],
        discharges: [],
        pendingAdministrativeDischarges: [],
        conflicts: [],
        unchangedCount: 0,
        summary: {
          admissions: 0,
          updates: 2,
          moves: 0,
          discharges: 0,
          pendingAdministrativeDischarges: 0,
          conflicts: 0,
          unchanged: 0,
        },
      };

      try {
        render(
          <RayenImportPreviewModal
            isOpen
            diff={diff}
            error={null}
            onConfirm={vi.fn()}
            onCancel={vi.fn()}
          />
        );

        expect(screen.getByText('1 actualización automática de datos')).toBeVisible();
        expect(screen.queryByText(/Serimi Vibe Muvapu Tode Acid/)).not.toBeInTheDocument();
        expect(screen.getByRole('listitem')).toHaveTextContent('RN de Serimi Tode Acid');
        expect(consoleError.mock.calls.some(call => String(call[0]).includes('same key'))).toBe(
          false
        );
      } finally {
        consoleError.mockRestore();
      }
    });

    it('keeps the crib occupant distinct from the updated record when identifiers share delimiters', () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const patient = { ...EMPTY_PATIENT, bedId: 'H4C1', patientName: 'Paciente A' };
      const diff: CensusImportDiff = {
        admissions: [],
        updates: [
          {
            bedId: 'H4C1',
            rut: '',
            patientName: 'Paciente A',
            changes: [{ field: 'pathology', from: '', to: 'Diagnóstico A' }],
            patient,
            source: { encounterId: 'a-clinicalCrib' } as never,
          },
          {
            bedId: 'H4C1',
            rut: '',
            patientName: 'Paciente B',
            changes: [
              { field: 'clinicalCrib', from: undefined, to: { ...patient, patientName: 'RN B' } },
              { field: 'pathology', from: '', to: 'Diagnóstico B' },
            ],
            patient: { ...patient, patientName: 'Paciente B' },
            source: { encounterId: 'a' } as never,
          },
        ],
        moves: [],
        discharges: [],
        pendingAdministrativeDischarges: [],
        conflicts: [],
        unchangedCount: 0,
        summary: {
          admissions: 0,
          updates: 2,
          moves: 0,
          discharges: 0,
          pendingAdministrativeDischarges: 0,
          conflicts: 0,
          unchanged: 0,
        },
      };

      try {
        render(
          <RayenImportPreviewModal
            isOpen
            diff={diff}
            error={null}
            onConfirm={vi.fn()}
            onCancel={vi.fn()}
          />
        );

        expect(screen.getByText('1 actualización automática de datos')).toBeVisible();
        expect(screen.queryByText(/Paciente A|Paciente B/)).not.toBeInTheDocument();
        expect(screen.getByRole('listitem')).toHaveTextContent('RN B');
        expect(consoleError.mock.calls.some(call => String(call[0]).includes('same key'))).toBe(
          false
        );
      } finally {
        consoleError.mockRestore();
      }
    });
  });

  describe('RayenImportPreviewModal previous-day admissions', () => {
    it('explains that a madrugada mother and newborn will also be filed in the prior night shift', () => {
      const onConfirm = vi.fn();
      const diff = {
        admissions: [
          {
            bedId: 'H4C1',
            patient: { ...EMPTY_PATIENT, bedId: 'H4C1', patientName: 'Miduc' },
            isCma: false,
          },
        ],
        updates: [],
        moves: [],
        discharges: [],
        pendingAdministrativeDischarges: [],
        conflicts: [],
        unchangedCount: 0,
        previousDayEdits: [
          {
            day: '2026-07-25',
            reason: 'admission-night-shift-correction',
            patientNames: ['Miduc Enudovur Mopef Tinu Genavi', 'RN de Miduc Tinu Genavi'],
            recordExists: true,
            withinEditingWindow: true,
            isSigned: false,
          },
        ],
        summary: {
          admissions: 1,
          updates: 0,
          moves: 0,
          discharges: 0,
          pendingAdministrativeDischarges: 0,
          conflicts: 0,
          unchanged: 0,
        },
      } as CensusImportDiff;

      render(
        <RayenImportPreviewModal
          isOpen
          diff={diff}
          error={null}
          onConfirm={onConfirm}
          onCancel={vi.fn()}
        />
      );

      expect(screen.getByText('Ingreso turno noche:')).toBeVisible();
      expect(
        screen.getByText(/Miduc Enudovur Mopef Tinu Genavi, RN de Miduc Tinu Genavi/)
      ).toBeVisible();
      expect(screen.getByLabelText('Acepto modificar los días previos indicados')).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: 'Confirmar solo censo seleccionado' }));
      expect(onConfirm).toHaveBeenLastCalledWith(false);

      fireEvent.click(screen.getByLabelText('Acepto modificar los días previos indicados'));
      fireEvent.click(screen.getByRole('button', { name: 'Confirmar censo y días previos' }));
      expect(onConfirm).toHaveBeenLastCalledWith(true);
    });

    it('no pide aceptación cuando ninguna edición de día previo escribirá algo', () => {
      const diff = {
        admissions: [],
        updates: [],
        moves: [],
        discharges: [],
        pendingAdministrativeDischarges: [],
        conflicts: [],
        unchangedCount: 0,
        previousDayEdits: [
          {
            day: '2026-07-25',
            reason: 'admission-night-shift-correction',
            patientNames: ['Miduc Enudovur Mopef Tinu Genavi'],
            recordExists: true,
            withinEditingWindow: true,
            isSigned: true,
          },
        ],
        summary: {
          admissions: 0,
          updates: 0,
          moves: 0,
          discharges: 0,
          pendingAdministrativeDischarges: 0,
          conflicts: 0,
          unchanged: 0,
        },
      } as CensusImportDiff;

      render(
        <RayenImportPreviewModal
          isOpen
          diff={diff}
          error={null}
          onConfirm={vi.fn()}
          onCancel={vi.fn()}
        />
      );

      expect(screen.getByText(/día ya firmado — se omitirá/)).toBeVisible();
      expect(
        screen.queryByLabelText('Acepto modificar los días previos indicados')
      ).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Listo' })).toBeVisible();
      expect(screen.queryByRole('button', { name: /Confirmar/ })).not.toBeInTheDocument();
    });
  });

  describe('already filed historical discharge preview', () => {
    it.each([false, true])(
      'explains removal without promising another discharge (historical repair %s)',
      repair => {
        const diff: CensusImportDiff = {
          admissions: [],
          updates: [],
          moves: [],
          conflicts: [],
          pendingAdministrativeDischarges: [],
          unchangedCount: 0,
          discharges: [
            {
              bedId: 'R3',
              rut: 'synthetic',
              patientName: 'Paciente de prueba',
              kind: 'alta',
              status: 'Vivo',
              reason: 'administrative-discharge',
              correctedDay: '2026-09-26',
              historicalMovementRecorded: true,
            },
          ],
          summary: {
            admissions: 0,
            updates: 0,
            moves: 0,
            discharges: 1,
            conflicts: 0,
            pendingAdministrativeDischarges: 0,
            unchanged: 0,
          },
          previousDayEdits: repair
            ? [
                {
                  day: '2026-09-26',
                  reason: 'discharge-day-correction',
                  patientNames: ['Paciente de prueba'],
                  recordExists: true,
                  withinEditingWindow: true,
                  isSigned: false,
                },
              ]
            : [],
        };
        render(
          <RayenImportPreviewModal
            isOpen
            diff={diff}
            error={null}
            onConfirm={vi.fn()}
            onCancel={vi.fn()}
          />
        );
        expect(screen.getByText(/ya registrado el 26-09-2026; se retirará la copia/)).toBeVisible();
        expect(screen.queryByText(/se grabará el/)).not.toBeInTheDocument();
      }
    );
  });
});

describe('RayenImportPreviewModal.newbornRepair', () => {
  describe('newborn discharge repair confirmation', () => {
    it.each(['11:21', '11:20'])(
      'requires confirmation and explains the retained movement (copy time %s)',
      time => {
        const record = repairRecord();
        record.discharges[1].time = time;
        record.discharges = record.discharges.map(row => DischargeDataSchema.parse(row));
        const diff = planRayenCensusImport({
          current: record,
          snapshot: {
            capturedAt: '2026-09-30T18:00:00Z',
            facilityId: 1342,
            encounters: [],
          },
        }).diff;
        const onCancel = vi.fn();
        const onConfirm = vi.fn(() =>
          applyCensusImportDiff(record, diff, {
            now: new Date('2026-09-30T19:00:00Z'),
            idFactory: () => 'unused',
            syncRunId: 'repair-sync',
            actor: 'Synthetic operator',
          })
        );
        render(
          <RayenImportPreviewModal
            isOpen
            diff={diff}
            error={null}
            onConfirm={onConfirm}
            onCancel={onCancel}
          />
        );
        expect(screen.getByText(/Corregir egresos RN duplicados/)).toBeVisible();
        expect(
          screen.getByText(/se conserva el registro con ingreso y datos clínicos completos/)
        ).toBeVisible();
        if (time !== record.discharges[0].time) {
          expect(screen.getByText(/La copia del informe figura a las 11:20/)).toBeVisible();
          expect(screen.getByText(/se conserva la hora del registro completo/)).toBeVisible();
        } else {
          expect(screen.queryByText(/La copia del informe figura/)).not.toBeInTheDocument();
        }
        const confirm = screen.getByRole('button', { name: /Confirmar e importar/ });
        expect(confirm).toBeEnabled();
        fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
        expect(onCancel).toHaveBeenCalledOnce();
        expect(onConfirm).not.toHaveBeenCalled();
        expect(getActiveDischarges(record.discharges)).toHaveLength(3);
        fireEvent.click(confirm);
        expect(onConfirm).toHaveBeenCalledOnce();
        expect(getActiveDischarges(onConfirm.mock.results[0].value.record.discharges)).toHaveLength(
          2
        );
      }
    );
  });
});

describe('RayenImportPreviewModalBedCollision', () => {
  const source = (encounterId: string, familyName: string) => ({
    encounterId,
    run: encounterId,
    firstGivenName: 'Paciente',
    firstFamilyName: familyName,
  });

  const collisionDiff: CensusImportDiff = {
    admissions: [],
    updates: [],
    moves: [],
    discharges: [],
    pendingAdministrativeDischarges: [],
    unchangedCount: 0,
    conflicts: [
      {
        bedId: 'R1',
        code: 'cma-physical-bed-collision',
        reason: 'Requiere decisión',
        source: source('CMA-1', 'CMA'),
      },
    ],
    bedOccupancyCollisions: [
      {
        id: 'R1:CMA-1:MQ-1',
        bedId: 'R1',
        availableAlternativeBedIds: ['H3C1'],
        candidates: [
          {
            clinicalEpisodeId: 'CMA-1',
            sourceKind: 'cma',
            patient: { ...EMPTY_PATIENT, bedId: 'R1', patientName: 'Paciente CMA' },
            source: source('CMA-1', 'CMA'),
          },
          {
            clinicalEpisodeId: 'MQ-1',
            sourceKind: 'medical-surgical',
            patient: { ...EMPTY_PATIENT, bedId: 'R1', patientName: 'Paciente MQ' },
            source: source('MQ-1', 'MQ'),
          },
        ],
      },
    ],
    summary: {
      admissions: 0,
      updates: 0,
      moves: 0,
      discharges: 0,
      pendingAdministrativeDischarges: 0,
      conflicts: 1,
      unchanged: 0,
    },
  };

  describe('Rayen equivalent-bed collision review', () => {
    it('requires a complete decision before confirming the import', () => {
      const onConfirm = vi.fn();
      render(
        <RayenImportPreviewModal
          isOpen
          diff={collisionDiff}
          error={null}
          onConfirm={onConfirm}
          onCancel={vi.fn()}
        />
      );

      const confirm = screen.getByRole('button', { name: 'Confirmar e importar' });
      expect(confirm).toBeDisabled();
      const review = screen.getByTestId('equivalent-bed-collision-review');
      expect(review).toHaveTextContent('Decide quién queda antes de confirmar');
      expect(review.querySelector('svg')).not.toBeNull();
      fireEvent.click(screen.getByLabelText(/Paciente CMA · CMA R1/));
      fireEvent.change(screen.getByLabelText('Acción para Paciente MQ'), {
        target: { value: 'move' },
      });
      expect(confirm).toBeDisabled();
      fireEvent.change(screen.getByLabelText('Cama destino para Paciente MQ'), {
        target: { value: 'H3C1' },
      });
      fireEvent.click(confirm);

      expect(onConfirm).toHaveBeenCalledWith(false, [
        {
          collisionId: 'R1:CMA-1:MQ-1',
          selectedEpisodeId: 'CMA-1',
          otherDisposition: { kind: 'move', targetBedId: 'H3C1' },
        },
      ]);
    });

    it('invalidates the manual destination if a refreshed move reserves that bed', () => {
      const props = { isOpen: true, error: null, onConfirm: vi.fn(), onCancel: vi.fn() };
      const { rerender } = render(<RayenImportPreviewModal {...props} diff={collisionDiff} />);
      const confirm = screen.getByRole('button', { name: 'Confirmar e importar' });
      fireEvent.click(screen.getByLabelText(/Paciente CMA · CMA R1/));
      fireEvent.change(screen.getByLabelText('Acción para Paciente MQ'), {
        target: { value: 'move' },
      });
      fireEvent.change(screen.getByLabelText('Cama destino para Paciente MQ'), {
        target: { value: 'H3C1' },
      });
      expect(confirm).toBeEnabled();
      const moves = [
        {
          fromBedId: 'H1C1',
          toBedId: 'H3C1',
          rut: '3-5',
          patientName: 'Otro',
          source: source('third', 'Otro'),
        },
      ];
      rerender(<RayenImportPreviewModal {...props} diff={{ ...collisionDiff, moves }} />);
      expect(confirm).toBeDisabled();
      fireEvent.click(confirm);
      expect(props.onConfirm).not.toHaveBeenCalled();
      rerender(<RayenImportPreviewModal {...props} diff={collisionDiff} />);
      expect(screen.getByLabelText('Cama destino para Paciente MQ')).toHaveValue('');
      expect(confirm).toBeDisabled();
    });

    it('does not offer beds already reserved by the structural plan', () => {
      render(
        <RayenImportPreviewModal
          isOpen
          diff={{
            ...collisionDiff,
            admissions: [
              {
                bedId: 'H3C1',
                patient: { ...EMPTY_PATIENT, bedId: 'H3C1', patientName: 'Otro paciente' },
                source: source('OTHER-1', 'Otro'),
                isCma: false,
              },
            ],
            summary: { ...collisionDiff.summary, admissions: 1 },
          }}
          error={null}
          onConfirm={vi.fn()}
          onCancel={vi.fn()}
        />
      );

      fireEvent.click(screen.getByLabelText(/Paciente CMA · CMA R1/));
      fireEvent.change(screen.getByLabelText('Acción para Paciente MQ'), {
        target: { value: 'move' },
      });

      expect(screen.queryByRole('option', { name: 'H3C1' })).not.toBeInTheDocument();
    });
  });
});
