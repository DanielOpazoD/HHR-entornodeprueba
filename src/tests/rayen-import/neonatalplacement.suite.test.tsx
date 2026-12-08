// @vitest-environment jsdom
import {
  neonatalEffectiveInstant,
  NeonatalPlacementReview,
} from '@/features/rayen-import/components/NeonatalPlacementReview';
import { NeonatalSourceChanges } from '@/features/rayen-import/components/NeonatalSourceChanges';
import { RayenImportConfirmButton } from '@/features/rayen-import/components/RayenImportConfirmButton';
import { RayenImportFlowStatus } from '@/features/rayen-import/components/RayenImportFlowStatus';
import type { NeonatalPlacementReview as Review } from '@/features/rayen-import/contracts/neonatalPlacementReview';
import type { RayenFillProgress } from '@/features/rayen-import/hooks/useRayenFillStatus';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';

describe('NeonatalPlacementReview', () => {
  const review = {
    episodeId: '1001',
    patient: { patientName: 'RN ejemplo' },
    source: {},
    mothers: [{ bedId: 'R3', episodeId: '2001', name: 'Madre ejemplo' }],
    independentBeds: ['H2C1'],
  } as unknown as Review;
  describe('RN placement review controls', () => {
    it.each([false, true])(
      'shows non-blocking maternal continuity, even with a stale choice: %s',
      stale => {
        const automatic = { ...review, automaticMother: { bedId: 'R3', episodeId: '2001' } };
        render(
          <>
            <NeonatalPlacementReview reviews={[automatic]} choices={[]} onChange={vi.fn()} />
            <RayenImportConfirmButton
              onConfirm={vi.fn()}
              previousDays={false}
              collisions={[]}
              hasCollisions={false}
              cma={[]}
              needsCma={false}
              neonatal={
                stale ? [{ episodeId: review.episodeId, kind: 'independent', bedId: 'H2C1' }] : []
              }
              neonatalReviews={[automatic]}
              neonatalSourceChanges={[]}
              neonatalSourceAcknowledgements={[]}
              disabled={false}
              label="Confirmar"
            />
          </>
        );
        expect(screen.getByText(/RN ejemplo.*C-R3.*con su madre/)).toBeInTheDocument();
        expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Confirmar' })).toBeEnabled();
      }
    );

    it('asks for mother or independent bed and shows one short source reminder', () => {
      const change = vi.fn();
      render(<NeonatalPlacementReview reviews={[review]} choices={[]} onChange={change} />);
      expect(screen.getByText(/Corrige también el tipo de cama/)).toBeDefined();
      fireEvent.change(screen.getByLabelText('Ubicación de RN ejemplo'), {
        target: { value: 'mother:R3' },
      });
      expect(change).toHaveBeenLastCalledWith([
        { episodeId: '1001', kind: 'mother', bedId: 'R3', parentEpisodeId: '2001' },
      ]);
    });
    it('requires the effective hospital time independently of the classification choice', () => {
      const change = vi.fn();
      render(
        <NeonatalPlacementReview
          reviews={[review]}
          choices={[{ episodeId: '1001', kind: 'independent', bedId: 'H2C1' }]}
          onChange={change}
        />
      );
      fireEvent.change(
        screen.getByLabelText('Hospitalizado en cama independiente desde (Rapa Nui)'),
        { target: { value: '2026-10-10T12:30' } }
      );
      expect(change).toHaveBeenLastCalledWith([
        {
          episodeId: '1001',
          kind: 'independent',
          bedId: 'H2C1',
          effectiveAt: '2026-10-10T12:30:00-05:00',
        },
      ]);
    });
    it('keeps the entered care onset when correcting the selected independent bed', () => {
      const change = vi.fn();
      const choices = [
        {
          episodeId: '1001',
          kind: 'independent' as const,
          bedId: 'H2C1',
          effectiveAt: '2026-10-10T12:30:00-05:00',
        },
      ];
      const extended = { ...review, independentBeds: ['H2C1', 'R1'] };
      const view = render(
        <NeonatalPlacementReview reviews={[extended]} choices={choices} onChange={change} />
      );
      fireEvent.change(screen.getByLabelText('Ubicación de RN ejemplo'), {
        target: { value: 'independent:R1' },
      });
      expect(change).toHaveBeenCalledWith([{ ...choices[0], bedId: 'R1' }]);
      view.rerender(
        <NeonatalPlacementReview
          reviews={[extended]}
          choices={change.mock.calls[0][0]}
          onChange={change}
        />
      );
      expect(
        (
          screen.getByLabelText(
            'Hospitalizado en cama independiente desde (Rapa Nui)'
          ) as HTMLInputElement
        ).value
      ).toBe('2026-10-10T12:30');
    });
    it('requires every review to be answered and accepts explicit deferral', () => {
      const confirm = vi.fn();
      const props = {
        onConfirm: confirm,
        previousDays: false,
        collisions: [],
        hasCollisions: false,
        cma: [],
        needsCma: false,
        neonatalReviews: [review],
        neonatalSourceChanges: [],
        neonatalSourceAcknowledgements: [],
        disabled: false,
        label: 'Confirmar',
      };
      const view = render(<RayenImportConfirmButton {...props} neonatal={[]} />);
      expect(
        (screen.getByRole('button', { name: 'Confirmar' }) as HTMLButtonElement).disabled
      ).toBe(true);
      view.rerender(
        <RayenImportConfirmButton
          {...props}
          neonatal={[{ episodeId: '1001', kind: 'deferred', bedId: '' }]}
        />
      );
      fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
      expect(confirm).toHaveBeenCalledWith(false, undefined, undefined, [
        { episodeId: '1001', kind: 'deferred', bedId: '' },
      ]);
    });
    it('requires explicit acknowledgement for each changed source location', () => {
      const change = {
        episodeId: '1001',
        patientName: 'RN ejemplo',
        sourceMode: 'Cama' as const,
        sourceBedId: 'R1',
        hhrMode: 'Cama' as const,
        hhrBedId: 'NEO1',
      };
      const confirm = vi.fn();
      const onChange = vi.fn();
      const props = {
        onConfirm: confirm,
        previousDays: false,
        collisions: [],
        hasCollisions: false,
        cma: [],
        needsCma: false,
        neonatal: [],
        neonatalReviews: [],
        neonatalSourceChanges: [change],
        disabled: false,
        label: 'Confirmar',
      };
      const view = render(
        <>
          <NeonatalSourceChanges changes={[change]} acceptedEpisodes={[]} onChange={onChange} />
          <RayenImportConfirmButton {...props} neonatalSourceAcknowledgements={[]} />
        </>
      );
      expect(
        (screen.getByRole('button', { name: 'Confirmar' }) as HTMLButtonElement).disabled
      ).toBe(true);
      fireEvent.click(screen.getByRole('checkbox'));
      expect(onChange).toHaveBeenCalledWith(['1001']);
      view.rerender(
        <RayenImportConfirmButton {...props} neonatalSourceAcknowledgements={['1001']} />
      );
      fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
      expect(confirm).toHaveBeenCalledWith(false, undefined, undefined, [], ['1001']);
      view.rerender(
        <RayenImportConfirmButton
          {...props}
          neonatalSourceChanges={[change, { ...change, episodeId: '1002' }]}
          neonatalSourceAcknowledgements={['1001']}
        />
      );
      expect(
        (screen.getByRole('button', { name: 'Confirmar' }) as HTMLButtonElement).disabled
      ).toBe(true);
    });
    it('shows every unit while protecting unavailable independent beds', () => {
      const all = {
        ...review,
        mothers: [
          { bedId: 'R3', episodeId: '2001', name: 'Madre ejemplo', occupiedByEpisodeId: 'OTHER' },
        ],
        independentBeds: ['R3', 'H2C1', 'BOX1'],
        unavailableIndependentBeds: ['R3'],
      };
      render(<NeonatalPlacementReview reviews={[all]} choices={[]} onChange={vi.fn()} />);
      expect(screen.getByRole('option', { name: /C-R3.*Madre ejemplo/ })).toBeDefined();
      expect(
        (screen.getByRole('option', { name: 'R3 · ocupada / no disponible' }) as HTMLOptionElement)
          .disabled
      ).toBe(true);
      expect((screen.getByRole('option', { name: 'BOX1' }) as HTMLOptionElement).disabled).toBe(
        false
      );
    });
    it('lets the operator disambiguate a repeated Rapa Nui wall clock without guessing', () => {
      const change = vi.fn();
      const view = render(
        <NeonatalPlacementReview
          reviews={[review]}
          choices={[{ episodeId: '1001', kind: 'independent', bedId: 'H2C1' }]}
          onChange={change}
        />
      );
      fireEvent.change(
        screen.getByLabelText('Hospitalizado en cama independiente desde (Rapa Nui)'),
        { target: { value: '2026-04-04T21:30' } }
      );
      expect(change).toHaveBeenLastCalledWith([
        { episodeId: '1001', kind: 'independent', bedId: 'H2C1', effectiveAt: undefined },
      ]);
      view.rerender(
        <NeonatalPlacementReview
          reviews={[review]}
          choices={change.mock.lastCall![0]}
          onChange={change}
        />
      );
      fireEvent.change(screen.getByLabelText('Ocurrencia de la hora de hospitalización'), {
        target: { value: '2026-04-04T21:30:00-06:00' },
      });
      expect(change).toHaveBeenLastCalledWith([
        {
          episodeId: '1001',
          kind: 'independent',
          bedId: 'H2C1',
          effectiveAt: '2026-04-04T21:30:00-06:00',
        },
      ]);
    });
    it('does not guess invalid or nonexistent wall clocks', () => {
      expect(neonatalEffectiveInstant('')).toBeUndefined();
      expect(neonatalEffectiveInstant('2026-09-05T22:30')).toBeUndefined();
    });
  });
});

describe('RayenImportFlowStatus.staffing', () => {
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

  const renderStatus = (
    progress: RayenFillProgress,
    persistedSync?: ComponentProps<typeof RayenImportFlowStatus>['persistedSync']
  ) =>
    render(
      <RayenImportFlowStatus
        diff={null}
        fill={progress}
        error={null}
        hasPersistedSync={Boolean(persistedSync)}
        persistedSync={persistedSync}
        executionStage={persistedSync ? null : { type: 'complete' }}
      />
    );

  describe('RayenImportFlowStatus staffing observations', () => {
    it('does not turn an independent staffing ambiguity into a clinical warning', () => {
      renderStatus(
        fill({
          outcome: 'complete',
          attemptId: 1,
          done: 8,
          total: 8,
          lastCompletedAt: '2026-07-21T17:00:00.000Z',
          staffingOutcome: 'ambiguous',
        })
      );

      expect(screen.getByText('Todo al día')).toBeVisible();
      expect(screen.queryByText(/Enfermería\/TENS/)).not.toBeInTheDocument();
      expect(screen.getAllByRole('status')).toHaveLength(1);
    });

    it('keeps persisted staffing observations out of the clinical status', () => {
      renderStatus(fill(), {
        status: 'complete',
        coverage: {
          total: 8,
          completed: 8,
          errors: 0,
          sourceErrors: 0,
          completedAt: '2026-07-21T17:00:00.000Z',
        },
        staffingObservation: {
          ambiguousSections: ['nurse_night'],
          ignoredBoundaryRecords: 2,
        },
      });

      expect(screen.getByText('Todo al día').parentElement).toHaveClass('sr-only');
      expect(screen.getAllByRole('status')).toHaveLength(1);
      expect(screen.getByRole('status')).not.toHaveTextContent('Enfermería/TENS');
      expect(
        screen.queryByText('Revisar datos de la última sincronización')
      ).not.toBeInTheDocument();
    });

    it('keeps a completed sync green when staffing only has handoff-boundary traceability', () => {
      renderStatus(fill(), {
        status: 'complete',
        coverage: {
          total: 12,
          completed: 12,
          errors: 0,
          sourceErrors: 0,
          completedAt: '2026-07-27T18:57:04.000Z',
        },
        staffingObservation: {
          ambiguousSections: [],
          ignoredBoundaryRecords: 8,
        },
      });

      expect(screen.getByText('Todo al día').parentElement).toHaveClass('sr-only');
      expect(screen.getAllByRole('status')).toHaveLength(1);
      expect(
        screen.queryByText('Revisar datos de la última sincronización')
      ).not.toBeInTheDocument();
    });
  });

  describe('compact synchronization presentation', () => {
    it('delays the single slow indicator and clears it immediately on completion', () => {
      vi.useFakeTimers();
      try {
        const base = {
          diff: null,
          error: null,
          hasPersistedSync: false,
          compactFallback: 'Sin sincronizar',
        };
        const view = render(
          <RayenImportFlowStatus {...base} fill={fill({ running: true, done: 1, total: 2 })} />
        );
        expect(screen.getByRole('status')).toHaveTextContent('Lectura clínica · 1/2');
        const arc = view.container.querySelector('svg')!;
        expect(arc).toHaveClass(
          'invisible',
          'motion-reduce:animate-none',
          '[animation-duration:2s]'
        );
        act(() => vi.advanceTimersByTime(300));
        expect(arc).not.toHaveClass('invisible');
        view.rerender(
          <RayenImportFlowStatus
            {...base}
            fill={fill({ lastCompletedAt: '2026-07-21T17:00:00.000Z' })}
            executionStage={{ type: 'complete' }}
          />
        );
        expect(screen.getByRole('status')).toHaveTextContent('Actualizado · 11:00');
        expect(view.container.querySelector('svg')).toBeNull();
        expect(view.container.querySelector('section')).toHaveClass('h-4');
      } finally {
        vi.useRealTimers();
      }
    });
    it('shows measured reading progress, then confirmation without a false 100% claim', () => {
      const base = {
        diff: null,
        error: null,
        hasPersistedSync: false,
        compactFallback: 'Anterior',
        executionStage: { type: 'syncing_clinical' as const },
      };
      const view = render(
        <RayenImportFlowStatus {...base} fill={fill({ running: true, done: 3, total: 12 })} />
      );
      expect(screen.getByRole('progressbar')).toBeVisible();
      expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '3');
      expect(screen.getByRole('progressbar').firstElementChild).toHaveStyle({ width: '25%' });
      view.rerender(
        <RayenImportFlowStatus {...base} fill={fill({ running: true, done: 12, total: 12 })} />
      );
      expect(screen.getByRole('status')).toHaveTextContent('Confirmando datos clínicos');
      expect(screen.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');
      expect(view.container.querySelector('.rayen-sync-scan')).toBeInTheDocument();
      view.rerender(
        <RayenImportFlowStatus {...base} fill={fill()} executionStage={{ type: 'complete' }} />
      );
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    });

    it('shows capture activity without inventing a progress value', () => {
      render(
        <RayenImportFlowStatus
          diff={null}
          error={null}
          hasPersistedSync={false}
          compactFallback="Anterior"
          fill={fill()}
          executionStage={{ type: 'capturing' }}
        />
      );
      expect(screen.getByRole('status')).toHaveTextContent('Leyendo Eloísa');
      expect(screen.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');
    });

    it('does not label a partial result as updated and retains accessible detail', () => {
      render(
        <RayenImportFlowStatus
          diff={null}
          error="Una fuente no respondió"
          fill={fill()}
          hasPersistedSync={false}
          compactFallback="Anterior"
          executionStage={{ type: 'partial', retry: 'clinical_only' }}
        />
      );
      expect(screen.getByRole('status')).toHaveTextContent('Datos clínicos por completar');
      expect(screen.getByText('Ver detalle')).toBeInTheDocument();
      expect(screen.getByText('Una fuente no respondió')).toBeInTheDocument();
    });
  });
});
