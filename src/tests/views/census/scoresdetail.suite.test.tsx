// @vitest-environment jsdom
import { createRepositoryContainer, RepositoryProvider } from '@/context/RepositoryContext';
import { TransferInlineField } from '@/features/census/components/TransferInlineField';
import { ScoresDetailModal } from '@/features/census/components/patient-row/ScoresDetailModal';
import { ScoresHistoryTable } from '@/features/census/components/patient-row/ScoresHistoryTable';
import { StatusSelect } from '@/features/census/components/patient-row/StatusSelect';
import { UpcChecklistCell } from '@/features/census/components/patient-row/UpcChecklistCell';
import type { EventTextHandler } from '@/features/census/components/patient-row/inputCellTypes';
import { buildScoresCellModel } from '@/features/census/controllers/evaluationScoresCellController';
import { useLatestRef } from '@/hooks/useLatestRef';
import {
  createDailyRecordReadResult,
  createUnavailableDailyRecordReadResult,
} from '@/services/repositories/contracts/dailyRecordQueries';
import { DataFactory } from '@/tests/factories/DataFactory';
import { buildMockDailyRecordRepository } from '@/tests/factories/dailyRecordRepositoryMock';
import type { EvaluationScoreEntry } from '@/types/domain/evaluationScores';
import { PatientStatus } from '@/types/domain/patientClassification';
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React, { useEffect } from 'react';
import type { MutableRefObject } from 'react';
import { describe, expect, it, vi } from 'vitest';

describe('ScoresDetailModal', () => {
  const entry = (code: 'BRADEN' | 'DOWNTON'): EvaluationScoreEntry => ({
    code,
    name: code,
    encounterEventId: code === 'BRADEN' ? 1 : 2,
    total: code === 'BRADEN' ? 22 : 2,
    severity: code === 'BRADEN' ? 'Riesgo bajo' : 'Riesgo medio',
    recordedDate: '2026-09-04',
    recordedAt: '2026-09-04T12:00:00',
    author: code === 'BRADEN' ? 'Profesional Braden' : 'Profesional Downton',
  });
  const model = () =>
    buildScoresCellModel(
      DataFactory.createMockPatient('R1', {
        age: '60',
        evaluationScores: {
          braden: entry('BRADEN'),
          downton: entry('DOWNTON'),
          history: [entry('BRADEN'), entry('DOWNTON')],
        },
      }),
      '2026-09-05'
    );

  describe('ScoresDetailModal', () => {
    it('keeps stored CUDYR history consultable without claiming it is current', async () => {
      const user = userEvent.setup();
      const past = {
        category: 'C2',
        source: 'Gestión de Camas',
        recordedDate: '2026-09-01',
        author: 'Firma anterior',
      };
      render(
        <ScoresDetailModal
          patientName="Paciente de prueba"
          model={{ ...model(), cudyr: null }}
          importedCudyr={past}
          onClose={vi.fn()}
        />
      );
      await user.click(screen.getByRole('tab', { name: 'CUDYR' }));
      expect(screen.getByText('Firma anterior')).toBeInTheDocument();
      expect(screen.getByText('Sin resultado vigente de CUDYR para este día.')).toBeInTheDocument();
    });
    it('shows admission and a separate attributable CUDYR table with keyboard navigation', async () => {
      const user = userEvent.setup();
      const imported = {
        category: 'C2',
        source: 'Gestión de Camas',
        recordedDate: '2026-09-04',
        // Source instants include an offset: census ownership must not depend on the runner TZ.
        recordedAt: '2026-09-04T12:00:00-06:00',
        author: 'Firma Cudyr',
        history: [
          {
            category: 'C2',
            recordedDate: '2026-09-04',
            recordedAt: '2026-09-04T12:00:00',
            author: 'Firma Cudyr',
          },
        ],
      };
      const scoreModel = buildScoresCellModel(
        DataFactory.createMockPatient('R1', { evaluationScores: { cudyr: imported } }),
        '2026-09-04'
      );
      const original = structuredClone(scoreModel);
      render(
        <ScoresDetailModal
          patientName="Paciente de prueba"
          admissionDate="2026-09-01"
          model={scoreModel}
          onClose={vi.fn()}
        />
      );
      expect(screen.getByText('01-09-2026')).toBeInTheDocument();
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Cerrar modal' })).toHaveFocus()
      );
      await user.click(screen.getByRole('tab', { name: 'CUDYR' }));
      const table = within(screen.getByRole('table'));
      expect(table.getByText('Firma Cudyr')).toBeInTheDocument();
      expect(table.getByText('Firma sincronizada')).toBeInTheDocument();
      expect(table.getByText('04-09-2026 · 12:00')).toBeInTheDocument();
      expect(table.getAllByRole('columnheader')).toHaveLength(4);
      await user.keyboard('{ArrowLeft}');
      expect(screen.getByRole('tab', { name: 'Downton' })).toHaveFocus();
      await user.keyboard('{Home}');
      expect(screen.getByRole('tab', { name: 'CUDYR' })).toHaveFocus();
      expect(scoreModel).toEqual(original);
    });

    it.each(['Ficha Médico', 'Respaldo externo'])(
      'preserves fallback %s without inventing signer or complete history',
      async source => {
        const user = userEvent.setup();
        const scoreModel = buildScoresCellModel(
          DataFactory.createMockPatient('R1', {
            evaluationScores: {
              cudyr: { category: 'D3', source, recordedDate: '2026-09-04' },
            },
          }),
          '2026-09-04'
        );
        render(
          <ScoresDetailModal
            patientName="Paciente de prueba"
            model={scoreModel}
            onClose={vi.fn()}
          />
        );
        await user.click(screen.getByRole('tab', { name: 'CUDYR' }));
        expect(screen.getByText(/no historial completo/)).toBeInTheDocument();
        expect(screen.getByText(source)).toBeInTheDocument();
        expect(screen.getByText('Sin firma informada')).toBeInTheDocument();
        expect(screen.queryByText('Firma sincronizada')).not.toBeInTheDocument();
      }
    );
    it('identifies a monthly result as a night attribution without inventing an application time or signer', async () => {
      const user = userEvent.setup();
      const scoreModel = buildScoresCellModel(
        DataFactory.createMockPatient('R1', {
          evaluationScores: {
            cudyr: {
              category: 'C2',
              source: 'Eloísa · informe mensual',
              recordedDate: '2026-10-26',
              documentaryEvidence: {
                reportId: 'synthetic-report',
                sourceRow: 5,
                sourceDate: '2026-10-27',
                clinicalEpisodeId: 'synthetic-episode',
                document: '11.111.111-1',
                patientName: 'Paciente Sintético',
                documentType: 'RUT',
              },
            },
          },
        }),
        '2026-10-26'
      );
      render(
        <ScoresDetailModal patientName="Paciente de prueba" model={scoreModel} onClose={vi.fn()} />
      );
      await user.click(screen.getByRole('tab', { name: 'CUDYR' }));
      expect(
        screen.getByText('Informe sin hora: atribuido a la madrugada del 27-10-2026.')
      ).toBeInTheDocument();
      expect(screen.getByText('Sin firma informada')).toBeInTheDocument();
      expect(screen.queryByText('Firma sincronizada')).not.toBeInTheDocument();
      expect(screen.queryByText(/08:00|00:00/)).not.toBeInTheDocument();
    });

    it('separates results and history while preserving application dates without planned care', async () => {
      const user = userEvent.setup();
      render(
        <ScoresDetailModal patientName="Paciente de prueba" model={model()} onClose={vi.fn()} />
      );
      expect(screen.getAllByRole('tab')).toHaveLength(3);
      expect(screen.getByRole('tab', { name: 'Braden' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByText(/Cada 7 días/)).toBeInTheDocument();
      expect(screen.getByText(/Próxima aplicación: 11-09-2026/)).toBeInTheDocument();
      expect(screen.queryByText(/Cuidados planeados|Cuidados básicos/)).not.toBeInTheDocument();
      expect(within(screen.getByRole('table')).getByText('Profesional Braden')).toBeInTheDocument();
      expect(screen.queryByText('Profesional Downton')).not.toBeInTheDocument();
      // Finish the modal's initial focus before testing user-driven keyboard navigation.
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Cerrar modal' })).toHaveFocus()
      );
      await user.click(screen.getByRole('tab', { name: 'Downton' }));
      expect(screen.getByText(/Próxima aplicación: 07-09-2026/)).toBeInTheDocument();
      expect(
        within(screen.getByRole('table')).getByText('Profesional Downton')
      ).toBeInTheDocument();
      expect(screen.queryByText('Profesional Braden')).not.toBeInTheDocument();
      await user.keyboard('{ArrowLeft}');
      expect(screen.getByRole('tab', { name: 'Braden' })).toHaveFocus();
      expect(screen.getByRole('tab', { name: 'Braden' })).toHaveAttribute('aria-selected', 'true');
    });

    it('shows risk in the same tone as the census Scores chip', async () => {
      const user = userEvent.setup();
      render(
        <ScoresDetailModal patientName="Paciente de prueba" model={model()} onClose={vi.fn()} />
      );
      expect(screen.getByText('22')).toHaveClass('text-emerald-600');
      expect(screen.getAllByText('Riesgo bajo')[0]).toHaveClass('text-emerald-700');
      await user.click(screen.getByRole('tab', { name: 'Downton' }));
      expect(screen.getAllByText('Riesgo medio')[0]).toHaveClass('text-amber-700');
    });

    it('keeps both tabs available when a scale has no result', async () => {
      const user = userEvent.setup();
      const empty = { ...model(), braden: null, downton: null, history: [] };
      render(
        <ScoresDetailModal patientName="Paciente de prueba" model={empty} onClose={vi.fn()} />
      );
      await user.click(screen.getByRole('tab', { name: 'Braden' }));
      expect(
        screen.getByText('Sin resultado vigente de Braden para este día.')
      ).toBeInTheDocument();
      expect(
        screen.getByText('Sin aplicaciones registradas durante la hospitalización.')
      ).toBeInTheDocument();
    });

    it('loads and explains the latest prior-night CUDYR when the selected census day has none yet', async () => {
      const priorRecord = DataFactory.createMockDailyRecord('2026-10-14', {
        beds: {
          H2C1: DataFactory.createMockPatient('H2C1', {
            clinicalEpisodeId: '901001',
            evaluationScores: {
              cudyr: {
                category: 'C2',
                recordedDate: '2026-10-14',
                recordedAt: '2026-10-15T02:15:00-05:00',
                author: 'Profesional sintético',
                source: 'Eloísa · Gestión de Camas',
                history: [
                  {
                    category: 'C2',
                    recordedDate: '2026-10-15',
                    recordedAt: '2026-10-15T02:15:00-05:00',
                    author: 'Profesional sintético',
                  },
                ],
              },
            },
          }),
        },
      });
      const dailyRecord = {
        ...buildMockDailyRecordRepository(),
        getForDateWithMeta: vi.fn(async (date: string) =>
          createDailyRecordReadResult(
            date,
            date === '2026-10-14' ? priorRecord : null,
            date === '2026-10-14' ? 'indexeddb' : 'not_found'
          )
        ),
      };
      const repositories = createRepositoryContainer({ dailyRecord });
      const empty = { ...model(), braden: null, downton: null, cudyr: null, history: [] };

      render(
        <RepositoryProvider value={repositories}>
          <ScoresDetailModal
            patientName="Paciente sintético"
            censusDate="2026-10-15"
            clinicalEpisodeId="901001"
            cudyrPending={{
              phase: 'application_window',
              label: 'Programado · turno noche',
              detail:
                'Turno noche en curso. Se sincronizará cuando el CUDYR sea registrado en Eloísa durante la madrugada del 16-10-2026.',
            }}
            initialTab="CUDYR"
            model={empty}
            onClose={vi.fn()}
          />
        </RepositoryProvider>
      );

      expect(await screen.findByText(/Último CUDYR registrado en Eloísa:/)).toHaveTextContent(
        /C2.*corresponde al turno noche del 14-10-2026/
      );
      expect(screen.getByText('Turno noche 14-10-2026')).toBeInTheDocument();
      expect(screen.getByText('Profesional sintético')).toBeInTheDocument();
    });

    it('reports when prior-day CUDYR history cannot be read instead of claiming absence', async () => {
      const dailyRecord = {
        ...buildMockDailyRecordRepository(),
        getForDateWithMeta: vi.fn(async (date: string) =>
          createUnavailableDailyRecordReadResult(date)
        ),
      };
      const repositories = createRepositoryContainer({ dailyRecord });
      const empty = { ...model(), braden: null, downton: null, cudyr: null, history: [] };

      render(
        <RepositoryProvider value={repositories}>
          <ScoresDetailModal
            patientName="Paciente sintético"
            censusDate="2026-10-15"
            clinicalEpisodeId="901002"
            initialTab="CUDYR"
            model={empty}
            onClose={vi.fn()}
          />
        </RepositoryProvider>
      );

      expect(
        await screen.findByText('No se pudo consultar el historial CUDYR de días anteriores.')
      ).toBeInTheDocument();
    });
  });
});

describe('ScoresHistoryTable', () => {
  const application = (over: Partial<EvaluationScoreEntry> = {}): EvaluationScoreEntry => ({
    code: 'BRADEN',
    name: 'Escala de riesgo UPP (Braden)',
    encounterEventId: 20260726130119,
    total: 11,
    severity: 'Riesgo alto',
    recordedDate: '2026-07-26',
    recordedAt: '2026-07-26T13:01:19',
    author: 'Nicole Palma',
    authorRole: 'Enfermera(o)',
    ...over,
  });

  describe('ScoresHistoryTable', () => {
    it('shows a compact attributable row per application', () => {
      render(<ScoresHistoryTable history={[application()]} />);

      expect(screen.getByText('Aplicaciones durante la hospitalización')).toBeInTheDocument();
      expect(screen.getByRole('columnheader', { name: 'Fecha' })).toBeInTheDocument();
      expect(screen.getByRole('columnheader', { name: 'Profesional' })).toBeInTheDocument();
      expect(screen.getAllByRole('columnheader')).toHaveLength(4);
      expect(screen.getByText('Firma sincronizada')).toBeInTheDocument();
      const rows = screen.getAllByRole('row');
      expect(rows).toHaveLength(2);
      expect(within(rows[1]).getByText('26-07-2026 · 13:01:19')).toBeInTheDocument();
      expect(within(rows[1]).getByText('Nicole Palma')).toBeInTheDocument();
      expect(screen.queryByText('Visible')).not.toBeInTheDocument();
    });

    it('explains archived applications without treating them as invalid', () => {
      render(<ScoresHistoryTable history={[application({ archived: true })]} />);

      expect(
        screen.getByTitle('Oculta del resumen rápido en Eloísa; sigue siendo una aplicación válida')
      ).toHaveTextContent('Nicole Palma');
      expect(screen.getByText('Archivada')).toBeInTheDocument();
    });

    it('keeps second-precise repeats distinguishable and preserves minute-only timestamps', () => {
      render(
        <ScoresHistoryTable
          history={[
            application({ encounterEventId: 1, recordedAt: '26-07-2026 13:01' }),
            application({ encounterEventId: 2, recordedAt: '2026-07-26T13:01:48' }),
          ]}
        />
      );

      expect(screen.getByText('26-07-2026 · 13:01')).toBeInTheDocument();
      expect(screen.getByText('26-07-2026 · 13:01:48')).toBeInTheDocument();
    });
  });
});

describe('StatusSelect', () => {
  const noop: EventTextHandler = () => () => {};

  const renderStatus = (props?: Partial<React.ComponentProps<typeof StatusSelect>>) =>
    render(
      <table>
        <tbody>
          <tr>
            <StatusSelect
              data={DataFactory.createMockPatient('R1', {
                patientName: 'Juana',
                status: PatientStatus.ESTABLE,
              })}
              onChange={noop}
              {...props}
            />
          </tr>
        </tbody>
      </table>
    );

  describe('StatusSelect (colored dot + popover)', () => {
    it('shows a dot labelled by the current status and opens a popover on click', () => {
      renderStatus();
      const dot = screen.getByRole('button', { name: 'Estado: Estable' });
      expect(dot).toBeInTheDocument();

      fireEvent.click(dot);
      const dialog = screen.getByRole('dialog', { name: 'Estado clínico' });
      expect(dialog.parentElement).toBe(document.body);
      expect(dialog).toHaveClass('fixed');
      // The popover names the current status and offers the options to change it.
      expect(within(dialog).getAllByText('Estable').length).toBeGreaterThan(0);
      expect(within(dialog).getByRole('button', { name: 'Grave' })).toBeInTheDocument();
    });

    it('changes the status when an option is picked', () => {
      const inner = vi.fn();
      const onChange = vi.fn(() => inner);
      renderStatus({ onChange });

      fireEvent.click(screen.getByRole('button', { name: 'Estado: Estable' }));
      fireEvent.click(screen.getByRole('button', { name: 'Grave' }));

      expect(onChange).toHaveBeenCalledWith('status');
      expect(inner).toHaveBeenCalledWith(expect.objectContaining({ target: { value: 'Grave' } }));
    });

    it('keeps an empty status identifiable without an alarm marker', () => {
      renderStatus({
        data: DataFactory.createMockPatient('R1', {
          patientName: 'Juana',
          status: PatientStatus.EMPTY,
        }),
      });
      const dot = screen.getByRole('button', { name: 'Sin estado clínico' });
      expect(dot).toHaveAttribute('title', 'Sin estado clínico — asignar');
      expect(screen.queryByTitle('Campo crítico vacío')).toBeNull();
      expect(dot.querySelector('.animate-pulse')).toBeNull();
    });

    it('does not open the popover when read-only', () => {
      renderStatus({ readOnly: true });
      fireEvent.click(screen.getByRole('button', { name: 'Estado: Estable' }));
      expect(screen.queryByRole('dialog', { name: 'Estado clínico' })).not.toBeInTheDocument();
    });

    it('closes the popover on Escape', () => {
      renderStatus();
      fireEvent.click(screen.getByRole('button', { name: 'Estado: Estable' }));
      expect(screen.getByRole('dialog', { name: 'Estado clínico' })).toBeInTheDocument();
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(screen.queryByRole('dialog', { name: 'Estado clínico' })).not.toBeInTheDocument();
    });
  });
});

describe('TransferInlineField', () => {
  describe('inline transfer editing', () => {
    it('waits for persistence, retains failed drafts, and allows retry in the same cell', async () => {
      const pending = Promise.withResolvers<boolean>();
      const save = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValueOnce(true);
      render(
        <TransferInlineField
          label="Centro destino"
          value=""
          options={['Hospital Salvador']}
          onSave={save}
        />
      );
      fireEvent.click(screen.getByRole('button', { name: 'Editar Centro destino' }));
      fireEvent.change(screen.getByLabelText('Centro destino'), {
        target: { value: 'Centro Sintético' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
      expect(screen.getByRole('button', { name: 'Guardando…' })).toBeDisabled();
      expect(screen.getByLabelText('Centro destino')).toHaveValue('Centro Sintético');
      await act(async () => pending.resolve(false));
      expect(screen.getByRole('alert')).toHaveTextContent('No se pudo guardar');
      expect(screen.getByLabelText('Centro destino')).toHaveValue('Centro Sintético');
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Guardar' })));
      expect(save).toHaveBeenLastCalledWith('Centro Sintético');
      expect(screen.queryByLabelText('Centro destino')).not.toBeInTheDocument();
    });

    it('cancel does not write and empty values cannot be saved', () => {
      const save = vi.fn();
      render(<TransferInlineField label="Medio de traslado" value="" options={[]} onSave={save} />);
      fireEvent.click(screen.getByRole('button', { name: 'Editar Medio de traslado' }));
      expect(screen.getByRole('button', { name: 'Guardar' })).toBeDisabled();
      fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
      expect(save).not.toHaveBeenCalled();
    });
  });
});

describe('UpcChecklistCell', () => {
  describe('UpcChecklistCell', () => {
    it('shows only the review icon while keeping the reason available to assistive technology', () => {
      render(
        <table>
          <tbody>
            <tr>
              <UpcChecklistCell
                data={DataFactory.createMockPatient('R1', { patientName: 'Paciente de prueba' })}
                currentDateString="2026-09-25"
                checklist={undefined}
              />
            </tr>
          </tbody>
        </table>
      );

      const button = screen.getByRole('button', { name: 'Evaluación UPC pendiente' });
      expect(button).toHaveAttribute('title', 'Evaluación UPC pendiente');
      expect(button.querySelector('svg')).toBeInTheDocument();
      expect(button).not.toHaveTextContent('Evaluar');
      expect(button).toHaveClass('min-w-8');
    });
  });
});

describe('useLatestRef', () => {
  describe('useLatestRef', () => {
    it('always exposes the latest value after rerender', () => {
      const { result, rerender } = renderHook(({ value }) => useLatestRef(value), {
        initialProps: { value: 'A' },
      });

      expect(result.current.current).toBe('A');

      rerender({ value: 'B' });
      expect(result.current.current).toBe('B');
    });

    it('is already current when the effects of child components run', () => {
      const seen: string[] = [];
      const Child = ({ latest }: { latest: MutableRefObject<string> }) => {
        useEffect(() => {
          seen.push(latest.current);
        });
        return null;
      };
      const Parent = ({ value }: { value: string }) => {
        const latest = useLatestRef(value);
        return <Child latest={latest} />;
      };

      const { rerender } = render(<Parent value="A" />);
      rerender(<Parent value="B" />);

      expect(seen).toEqual(['A', 'B']);
    });
  });
});
