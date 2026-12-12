// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { RayenImportFlowStatus } from '@/features/rayen-import/components/RayenImportFlowStatus';
import { RayenImportPreviewModal } from '@/features/rayen-import/components/RayenImportPreviewModal';
import { RayenNursingShiftProposalModal } from '@/features/rayen-import/components/RayenNursingShiftProposalModal';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import type { RayenFillProgress } from '@/features/rayen-import/hooks/useRayenFillStatus';
import { EMPTY_PATIENT } from '@/constants/patient';
import { syntheticEncounter } from './deterministicClinicalReplay.fixtures';

const diff: CensusImportDiff = {
  admissions: [],
  updates: [],
  moves: [],
  discharges: [
    {
      bedId: 'H2C1',
      rut: '10.000.134-9',
      patientName: 'Paciente Egresado',
      kind: 'alta',
      status: 'Vivo',
      reason: 'administrative-discharge',
      verification: {
        medicalEpicrisis: 'confirmed',
        nursingEpicrisis: 'confirmed',
        hospitalDischarge: 'confirmed',
      },
    },
  ],
  pendingAdministrativeDischarges: [
    {
      bedId: 'H5C1',
      rut: '10.000.108-K',
      patientName: 'Paciente Pendiente',
      signal: 'clinical-closure',
      encounterId: '141705',
      verification: {
        medicalEpicrisis: 'confirmed',
        nursingEpicrisis: 'not-detected',
        hospitalDischarge: 'not-detected',
      },
    },
  ],
  conflicts: [],
  unchangedCount: 0,
  summary: {
    admissions: 0,
    updates: 0,
    moves: 0,
    discharges: 1,
    pendingAdministrativeDischarges: 1,
    conflicts: 0,
    unchanged: 0,
  },
};

const fill = (overrides: Partial<RayenFillProgress> = {}): RayenFillProgress => ({
  running: false,
  outcome: 'idle',
  attemptId: 0,
  done: 0,
  total: 0,
  errors: 0,
  lastCompletedAt: null,
  staffingOutcome: 'idle',
  staleAtMs: null,
  ...overrides,
});

const renderPulse = (
  progress: RayenFillProgress,
  overrides: Partial<ComponentProps<typeof RayenImportFlowStatus>> = {}
) =>
  render(
    <RayenImportFlowStatus
      diff={diff}
      fill={progress}
      error={null}
      hasPersistedSync={false}
      {...overrides}
    />
  );

describe('Rayen synchronization decisions and pulse', () => {
  it('summarizes routine updates once while keeping each movement identifiable', () => {
    const updates = Array.from({ length: 17 }, (_, i): CensusImportDiff['updates'][number] => ({
      bedId: `U${i}`,
      rut: `TEST-${i}`,
      patientName: `Solo datos ${i}`,
      patient: { ...EMPTY_PATIENT, bedId: `U${i}`, patientName: `Solo datos ${i}` },
      changes: [
        { field: 'vitalSigns', from: undefined, to: { heartRate: 80 } },
        { field: 'pathology', from: '', to: 'Diagnóstico de prueba' },
      ],
    }));
    const plan: CensusImportDiff = {
      ...diff,
      updates,
      admissions: [
        {
          bedId: 'R2',
          patient: { ...EMPTY_PATIENT, bedId: 'R2', patientName: 'Nuevo ingreso' },
          isCma: false,
        },
      ],
      moves: [
        {
          fromBedId: 'R1',
          toBedId: 'H3C2',
          patientName: 'Cambio interno',
          rut: 'TEST-M',
          source: syntheticEncounter('moving'),
        },
      ],
      discharges: [
        ...diff.discharges,
        { ...diff.discharges[0], bedId: 'R4', patientName: 'Derivación externa', kind: 'traslado' },
      ],
      pendingAdministrativeDischarges: [],
      summary: {
        ...diff.summary,
        admissions: 1,
        updates: 17,
        moves: 1,
        discharges: 2,
        pendingAdministrativeDischarges: 0,
      },
    };
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    render(
      <RayenImportPreviewModal
        isOpen
        diff={plan}
        error={null}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    );
    expect(screen.getByText('17 actualizaciones de datos')).toBeVisible();
    expect(screen.getByRole('dialog')).not.toHaveTextContent(
      /Solo datos|TEST-|Diagnóstico de prueba|U16/
    );
    expect(screen.getAllByRole('listitem')).toHaveLength(4);
    for (const [name, bed] of [
      ['Nuevo ingreso', 'R2'],
      ['Cambio interno', 'R1 → H3C2'],
      ['Paciente Egresado', 'H2C1'],
      ['Derivación externa', 'R4'],
    ]) {
      expect(screen.getByText(name).closest('li')).toHaveTextContent(bed);
    }
    expect(screen.getByText(/Traslado a otro hospital/)).toBeVisible();
    expect(screen.getByTitle('Egreso hospitalario confirmado')).toHaveTextContent(
      'Egreso médico y de enfermería'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('makes a newborn included in the mother admission explicit in the preview', () => {
    const motherAndNewbornDiff: CensusImportDiff = {
      ...diff,
      admissions: [
        {
          bedId: 'H4C1',
          isCma: false,
          patient: {
            ...EMPTY_PATIENT,
            bedId: 'H4C1',
            patientName: 'Miduc Enudovur Mopef Tinu Genavi',
            rut: '10.000.106-3',
            clinicalCrib: {
              ...EMPTY_PATIENT,
              bedId: 'H4C1',
              bedMode: 'Cuna',
              patientName: 'RN de Miduc Tinu Genavi',
              clinicalEpisodeId: '143101',
            },
          },
        },
      ],
      discharges: [],
      pendingAdministrativeDischarges: [],
      summary: {
        ...diff.summary,
        admissions: 1,
        discharges: 0,
        pendingAdministrativeDischarges: 0,
      },
    };

    render(
      <RayenImportPreviewModal
        isOpen
        diff={motherAndNewbornDiff}
        error={null}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    const admission = screen.getByRole('listitem');
    expect(admission).toHaveTextContent('H4C1');
    expect(admission).toHaveTextContent('Miduc Enudovur Mopef Tinu Genavi');
    expect(admission).toHaveTextContent('Cuna RN — RN de Miduc Tinu Genavi');
  });

  it('shows the newborn as an associated non-statistical discharge under the mother', () => {
    const associatedDiff: CensusImportDiff = {
      ...diff,
      discharges: [
        {
          ...diff.discharges[0],
          patientName: 'Miduc Tinu Genavi',
          associatedClinicalCrib: {
            clinicalEpisodeId: '143101',
            patientName: 'RN de Miduc Tinu Genavi',
            rut: '',
          },
        },
      ],
      pendingAdministrativeDischarges: [],
      summary: { ...diff.summary, pendingAdministrativeDischarges: 0 },
    };

    render(
      <RayenImportPreviewModal
        isOpen
        diff={associatedDiff}
        error={null}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    expect(screen.getByText(/Alta asociada — RN de Miduc Tinu Genavi/)).toBeVisible();
    expect(screen.getByText('(cuna RN)')).toBeVisible();
    expect(screen.queryByText(/no suma egreso/)).not.toBeInTheDocument();
  });

  it('confirms both clinical discharges only for verified hospital departures', () => {
    render(
      <RayenImportPreviewModal
        isOpen
        diff={{
          ...diff,
          reportEgresos: [
            {
              run: 'TEST-1',
              patientName: 'Solo informe',
              bedLabel: 'R2',
              destino: 'Domicilio',
              fechaEgreso: '11-12-2026 13:00',
              kind: 'alta',
              status: 'Vivo',
            },
          ],
        }}
        error={null}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    for (const name of ['Paciente Egresado', 'Solo informe']) {
      const section = screen.getByText(name, { exact: false }).closest('section');
      expect(section).toHaveTextContent('Egreso médico y de enfermería');
      expect(section).not.toHaveTextContent(/sin dato|no detectado/);
    }
    const pending = screen.getByRole('group', { name: 'Estado de los egresos' });
    expect(pending.closest('li')).toHaveTextContent('Paciente Pendiente');
    expect(screen.getByTitle('Egreso médico: confirmado')).toBeVisible();
    expect(screen.getByTitle('Egreso de enfermería: no detectado')).toBeVisible();
    expect(screen.getByTitle('Egreso hospitalario: no detectado')).toBeVisible();
  });

  it('shows live clinical progress from the real patient counter', () => {
    renderPulse(fill({ running: true, outcome: 'running', attemptId: 1, done: 2, total: 4 }), {
      executionStage: { type: 'syncing_clinical' },
    });

    const progress = screen.getByRole('progressbar', {
      name: 'Progreso de sincronización con Eloísa',
    });
    expect(progress).toHaveAttribute('aria-valuenow', '2');
    expect(progress).toHaveAttribute('aria-valuemax', '4');
    expect(screen.getByText('Datos clínicos · 2 de 4 pacientes')).toBeVisible();
    expect(screen.getByTestId('rayen-sync-pulse')).not.toHaveTextContent('%');
  });

  it('makes a pending census review explicit without claiming progress is complete', () => {
    renderPulse(fill(), { executionStage: { type: 'awaiting_review' } });

    expect(screen.getByText('2 cambios listos para revisar')).toBeVisible();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });

  it('keeps completion visible until its synchronization metadata is persisted', () => {
    renderPulse(
      fill({
        outcome: 'complete',
        attemptId: 1,
        done: 8,
        total: 8,
        lastCompletedAt: '2026-07-21T17:00:00.000Z',
        staffingOutcome: 'resolved',
      }),
      { executionStage: { type: 'complete' } }
    );

    expect(screen.getByRole('status').parentElement).not.toHaveClass('sr-only');
    expect(screen.getByRole('status')).toHaveTextContent('Todo al día');
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });

  it('keeps a partial clinical result visible as an observation', () => {
    renderPulse(
      fill({
        outcome: 'partial',
        attemptId: 1,
        done: 8,
        total: 8,
        errors: 1,
        lastCompletedAt: '2026-07-21T17:00:00.000Z',
        staffingOutcome: 'resolved',
      }),
      { executionStage: { type: 'partial', retry: 'clinical_only' } }
    );

    expect(screen.getByText('Información clínica pendiente de completar')).toBeVisible();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });

  it('describes a global partial result without a misleading zero count', () => {
    renderPulse(
      fill({
        outcome: 'partial',
        attemptId: 1,
        done: 8,
        total: 8,
        errors: 0,
        lastCompletedAt: '2026-07-21T17:00:00.000Z',
        staffingOutcome: 'resolved',
      }),
      { executionStage: { type: 'partial', retry: 'clinical_only' } }
    );
    expect(screen.getByText('Información clínica pendiente de completar')).toBeVisible();
    expect(screen.queryByText('0 con observación')).not.toBeInTheDocument();
  });

  it('keeps an independent staffing decision out of the clinical pulse', () => {
    renderPulse(
      fill({
        outcome: 'complete',
        attemptId: 1,
        done: 8,
        total: 8,
        lastCompletedAt: '2026-07-21T17:00:00.000Z',
        staffingOutcome: 'pending',
      }),
      { executionStage: { type: 'complete' } }
    );

    expect(screen.getByText('Todo al día')).toBeVisible();
    expect(screen.queryByText(/decisión pendiente/)).not.toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });

  it('keeps the clinical pulse settled while staffing applies independently', () => {
    renderPulse(
      fill({
        outcome: 'complete',
        attemptId: 1,
        done: 8,
        total: 8,
        lastCompletedAt: '2026-07-21T17:00:00.000Z',
        staffingOutcome: 'applying',
      }),
      { executionStage: { type: 'complete' } }
    );

    expect(screen.getByText('Todo al día')).toBeVisible();
    expect(screen.queryByText(/propuesta de enfermería/)).not.toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });

  it('keeps the prior single-flight execution visible when a second attempt is rejected', () => {
    renderPulse(
      fill({
        running: true,
        outcome: 'rejected',
        attemptId: 2,
        done: 3,
        total: 8,
        lastCompletedAt: '2026-07-20T17:00:00.000Z',
      }),
      { executionStage: { type: 'syncing_clinical' } }
    );

    expect(screen.getByText('Datos clínicos · 3 de 8 pacientes')).toBeVisible();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '3');
    expect(screen.queryByText('Todo al día')).not.toBeInTheDocument();
  });

  it('uses the general modal only for the import accept or reject decision', () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <RayenImportPreviewModal
        isOpen
        diff={diff}
        error={null}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    );

    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar e importar' }));
    expect(onConfirm).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('muestra los conflictos como revisión ANTES de confirmar; tras aplicar no se reabre el modal', () => {
    const conflictDiff: CensusImportDiff = {
      ...diff,
      conflicts: [
        {
          bedId: 'H2C1',
          rut: '10.000.134-9',
          patientName: 'Paciente en conflicto',
          reason: 'La cama tiene dos identidades diferentes.',
        },
      ],
      summary: { ...diff.summary, conflicts: 1 },
    };

    render(
      <RayenImportPreviewModal
        isOpen
        diff={conflictDiff}
        stage={{ type: 'awaiting_review' }}
        error={null}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    // Los conflictos se deciden en la revisión previa; después del commit la
    // información vive en el aviso «Censo pendiente de revisión» y el historial.
    expect(screen.getByText('H2C1: La cama tiene dos identidades diferentes.')).toBeVisible();
  });

  it('shows a conflict-only review without offering an empty import', () => {
    const conflictOnlyDiff: CensusImportDiff = {
      ...diff,
      admissions: [],
      updates: [],
      moves: [],
      discharges: [],
      reportEgresos: [],
      pendingAdministrativeDischarges: [],
      conflicts: [
        {
          bedId: 'H5C1',
          reason: 'La identidad de la cuna RN requiere revisión manual.',
        },
      ],
      summary: {
        ...diff.summary,
        admissions: 0,
        updates: 0,
        moves: 0,
        discharges: 0,
        pendingAdministrativeDischarges: 0,
        conflicts: 1,
      },
    };

    render(
      <RayenImportPreviewModal
        isOpen
        diff={conflictOnlyDiff}
        error={null}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    expect(
      screen.getByText('H5C1: La identidad de la cuna RN requiere revisión manual.')
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Confirmar e importar' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Listo' })).toBeVisible();
  });

  it('presents unresolved D-1 traceability as a compact non-destructive review', () => {
    const historicalDiff: CensusImportDiff = {
      ...diff,
      admissions: [],
      updates: [],
      moves: [],
      discharges: [],
      reportEgresos: [],
      conflicts: [
        {
          bedId: null,
          rut: '11.111.111-1',
          patientName: 'Paciente Histórico',
          code: 'historical-reconstruction',
          reason: 'No se confirmó una cama antes del cierre.',
        },
      ],
      summary: {
        ...diff.summary,
        admissions: 0,
        updates: 0,
        moves: 0,
        discharges: 0,
        conflicts: 1,
      },
    };

    render(
      <RayenImportPreviewModal
        isOpen
        diff={historicalDiff}
        error={null}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    expect(screen.getByText('1 paciente quedó sin cambios')).toBeVisible();
    expect(screen.getByText('Ver pacientes que requieren revisión')).toBeVisible();
    expect(screen.queryByText('Conflictos (no se aplican)')).not.toBeInTheDocument();
  });

  it('presents nursing as an independent modal with symmetric choices', () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <RayenNursingShiftProposalModal
        proposal={{
          censusDate: '2026-07-21',
          day: {
            names: ['Camila Litus'],
            candidates: [],
            ignoredBoundaryRecords: 0,
            ambiguous: false,
          },
          night: { names: [], candidates: [], ignoredBoundaryRecords: 0, ambiguous: false },
        }}
        isBusy={false}
        error={null}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    );

    expect(screen.getByRole('dialog', { name: 'Dotación clínica identificada' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Mantener actual' }));
    expect(onCancel).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar propuesta' }));
    expect(onConfirm).toHaveBeenCalledOnce();
  });
});
