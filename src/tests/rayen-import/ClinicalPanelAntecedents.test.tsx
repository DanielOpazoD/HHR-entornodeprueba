// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { requestClinicalAction } = vi.hoisted(() => ({ requestClinicalAction: vi.fn() }));
vi.mock('@/features/rayen-import/clinical-panel', async importOriginal => ({
  ...(await importOriginal<typeof import('@/features/rayen-import/clinical-panel')>()),
  requestClinicalAction,
}));

import { ClinicalPanelAntecedents } from '@/features/census/components/patient-row/ClinicalPanelAntecedents';

describe('ClinicalPanelAntecedents', () => {
  beforeEach(() => {
    requestClinicalAction.mockReset();
    requestClinicalAction.mockImplementation(async (_episode: string, operation: string) =>
      operation === 'list'
        ? {
            ok: true,
            entries: [
              {
                id: '8',
                source: 'Primaria',
                date: '20260926 15:53',
                windowEnd: '20260926',
                diagnosis: 'Diagnóstico sintético',
                facility: 'Hospital de prueba',
                type: 'Consulta ambulatoria',
              },
            ],
            warnings: [],
          }
        : operation === 'detail'
          ? {
              ok: true,
              detail: {
                reason: 'Motivo sintético',
                history: 'Evolución sintética',
                professional: 'Profesional de prueba',
                attachments: [{ id: '0', label: 'Adjunto 1' }],
              },
            }
          : { ok: true, opened: true }
    );
  });

  it('mantiene la evolución visible, no repite el diagnóstico y ofrece el adjunto', async () => {
    const view = render(<ClinicalPanelAntecedents clinicalEpisodeId="12" />);
    expect(await screen.findByText('Evolución sintética')).toBeInTheDocument();
    expect(screen.getByText(/26-09-2026 15:53/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ocultar atención' })).not.toBeInTheDocument();
    expect(screen.getAllByText('Diagnóstico sintético')).toHaveLength(1);
    expect(screen.queryByText('Consultar atenciones de urgencia')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Descargar adjunto' }));
    await waitFor(() =>
      expect(requestClinicalAction).toHaveBeenCalledWith('12', 'attachment', 'Primaria:8:0')
    );
    expect(requestClinicalAction.mock.calls.filter(call => call[1] === 'detail')).toHaveLength(1);
    expect(requestClinicalAction).toHaveBeenCalledWith(
      '12',
      'detail',
      'Primaria:8',
      expect.any(AbortSignal)
    );
    view.rerender(<ClinicalPanelAntecedents clinicalEpisodeId="12" />);
    expect(screen.queryByText('Consultando antecedentes…')).not.toBeInTheDocument();
    expect(screen.getByText('Evolución sintética')).toBeInTheDocument();
    expect(requestClinicalAction.mock.calls.filter(call => call[1] === 'list')).toHaveLength(2);
    expect(requestClinicalAction.mock.calls.filter(call => call[1] === 'detail')).toHaveLength(1);
  });

  it('permite consultar años anteriores y carga sus detalles sólo al solicitarlos', async () => {
    requestClinicalAction.mockImplementation(
      async (
        _episode: string,
        operation: string,
        _entryId?: string,
        _signal?: AbortSignal,
        beforeDate?: string
      ) => {
        if (operation === 'list' && beforeDate === '20231007')
          return {
            ok: true,
            entries: [
              {
                id: '99',
                source: 'Primaria',
                date: '20200115 10:30',
                windowEnd: beforeDate,
                facility: 'Hospital',
                diagnosis: 'Antecedente antiguo',
                type: 'Consulta',
              },
            ],
            warnings: [],
            nextBeforeDate: null,
          };
        if (operation === 'list')
          return { ok: true, entries: [], warnings: [], nextBeforeDate: '20231007' };
        return {
          ok: true,
          detail: { reason: '', history: 'Detalle antiguo', professional: '', attachments: [] },
        };
      }
    );
    render(<ClinicalPanelAntecedents clinicalEpisodeId="12" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Cargar período anterior' }));
    expect(await screen.findByText('Antecedente antiguo')).toBeInTheDocument();
    expect(screen.getByText(/15-01-2020 10:30/)).toBeInTheDocument();
    expect(requestClinicalAction.mock.calls.filter(call => call[1] === 'detail')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Ver detalle de la atención' }));
    expect(await screen.findByText('Detalle antiguo')).toBeInTheDocument();
    expect(requestClinicalAction).toHaveBeenCalledWith(
      '12',
      'detail',
      'Primaria:99',
      expect.any(AbortSignal),
      '20231007'
    );
    expect(
      screen.queryByRole('button', { name: 'Cargar período anterior' })
    ).not.toBeInTheDocument();
  });

  it.each([
    ['Primaria', '8', 'Secundaria', '8'],
    ['Primaria:8', '99', 'Primaria', '8:99'],
  ])(
    'conserva la atención actual (%s/%s) al solaparse con un período anterior y distingue la fuente',
    async (source, id, otherSource, otherId) => {
      const current = {
        id,
        source,
        date: '20260930 10:00',
        diagnosis: 'Atención actual',
        facility: 'Hospital',
        type: 'Consulta',
      };
      requestClinicalAction.mockImplementation(
        async (
          _episode: string,
          operation: string,
          _entryId?: string,
          _signal?: AbortSignal,
          beforeDate?: string
        ) => {
          if (operation === 'list')
            return {
              ok: true,
              warnings: [],
              entries: beforeDate
                ? [
                    { ...current, diagnosis: 'Copia antigua' },
                    {
                      ...current,
                      source: otherSource,
                      id: otherId,
                      diagnosis: 'Atención de otra fuente',
                    },
                  ]
                : [current],
              nextBeforeDate: beforeDate ? null : '20231007',
            };
          return {
            ok: true,
            detail: { reason: '', history: 'Detalle sintético', professional: '', attachments: [] },
          };
        }
      );
      render(<ClinicalPanelAntecedents clinicalEpisodeId="12" />);
      expect(await screen.findByText('Atención actual')).toBeInTheDocument();
      if (source === 'Primaria') await screen.findByText('Detalle sintético');
      fireEvent.click(screen.getByRole('button', { name: 'Cargar período anterior' }));
      expect(await screen.findByText('Atención de otra fuente')).toBeInTheDocument();
      expect(screen.getAllByText('Atención actual')).toHaveLength(1);
      expect(screen.queryByText('Copia antigua')).not.toBeInTheDocument();
      expect(requestClinicalAction.mock.calls.filter(call => call[1] === 'detail')).toHaveLength(
        source === 'Primaria' ? 1 : 0
      );
      if (otherSource === 'Primaria') {
        expect(
          screen.getByRole('button', { name: 'Ver detalle de la atención' })
        ).toBeInTheDocument();
      }
    }
  );

  it('reintenta un período parcial y conserva los datos ya obtenidos de la otra fuente', async () => {
    let olderPrimaryCalls = 0;
    let olderSecondaryCalls = 0;
    requestClinicalAction.mockImplementation(
      async (
        _episode: string,
        operation: string,
        _entryId?: string,
        _signal?: AbortSignal,
        beforeDate?: string,
        source?: string
      ) => {
        if (operation === 'list' && beforeDate === '20231007') {
          if (source === 'Primaria') {
            olderPrimaryCalls += 1;
            return olderPrimaryCalls === 1
              ? {
                  ok: true,
                  source: 'Primaria',
                  entries: [
                    {
                      id: '99',
                      source: 'Primaria',
                      date: '20200115',
                      facility: 'Hospital',
                      diagnosis: 'Primaria antigua',
                      type: '',
                    },
                  ],
                  warnings: [],
                  unavailableSources: [],
                  nextBeforeDate: '20201106',
                }
              : {
                  ok: true,
                  source: 'Primaria',
                  entries: [],
                  warnings: ['Primaria no disponible'],
                  unavailableSources: ['Primaria'],
                  nextBeforeDate: '20201106',
                };
          }
          olderSecondaryCalls += 1;
          return olderSecondaryCalls === 1
            ? {
                ok: true,
                source: 'Secundaria',
                entries: [],
                warnings: ['Secundaria no disponible'],
                unavailableSources: ['Secundaria'],
                nextBeforeDate: '20201106',
              }
            : {
                ok: true,
                source: 'Secundaria',
                entries: [
                  {
                    id: '88',
                    source: 'Secundaria',
                    date: '20200116',
                    facility: 'Hospital',
                    diagnosis: 'Secundaria recuperada',
                    type: '',
                  },
                ],
                warnings: [],
                unavailableSources: [],
                nextBeforeDate: '20201106',
              };
        }
        if (operation === 'list')
          return { ok: true, entries: [], warnings: [], nextBeforeDate: '20231007' };
        return { ok: true, detail: { reason: '', history: '', professional: '', attachments: [] } };
      }
    );
    render(<ClinicalPanelAntecedents clinicalEpisodeId="12" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Cargar período anterior' }));
    expect(await screen.findByText('Primaria antigua')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar período anterior' }));
    expect(await screen.findByText('Secundaria recuperada')).toBeInTheDocument();
    expect(screen.getByText('Primaria antigua')).toBeInTheDocument();
    expect(olderPrimaryCalls).toBe(2);
    expect(olderSecondaryCalls).toBe(2);
  });

  it('descarta períodos del episodio anterior al cambiar de paciente', async () => {
    requestClinicalAction.mockImplementation(
      async (
        episode: string,
        operation: string,
        _entryId?: string,
        _signal?: AbortSignal,
        beforeDate?: string
      ) => {
        if (operation !== 'list') return { ok: true };
        if (episode === '13') return { ok: true, entries: [], warnings: [] };
        if (beforeDate)
          return {
            ok: true,
            entries: [
              {
                id: '99',
                source: 'Secundaria',
                date: '20200115',
                facility: 'Hospital',
                diagnosis: 'Historia del episodio anterior',
                type: '',
              },
            ],
            warnings: [],
            nextBeforeDate: null,
          };
        return { ok: true, entries: [], warnings: [], nextBeforeDate: '20231007' };
      }
    );
    const view = render(<ClinicalPanelAntecedents clinicalEpisodeId="12" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Cargar período anterior' }));
    expect(await screen.findByText('Historia del episodio anterior')).toBeInTheDocument();
    view.rerender(<ClinicalPanelAntecedents clinicalEpisodeId="13" />);
    expect(screen.queryByText('Historia del episodio anterior')).not.toBeInTheDocument();
    await waitFor(() =>
      expect(requestClinicalAction).toHaveBeenCalledWith(
        '13',
        'list',
        undefined,
        expect.any(AbortSignal),
        undefined,
        'Primaria'
      )
    );
  });

  it('permite reintentar el detalle después de un fallo transitorio', async () => {
    let detailCalls = 0;
    requestClinicalAction.mockImplementation(async (_episode: string, operation: string) => {
      if (operation === 'list') {
        return {
          ok: true,
          entries: [{ id: '8', source: 'Primaria', date: '20260908', facility: 'Hospital' }],
          warnings: [],
        };
      }
      if (operation === 'detail' && detailCalls++ === 0)
        return { ok: false, error: 'Fallo transitorio' };
      return {
        ok: true,
        detail: { reason: '', history: 'Detalle recuperado', professional: '', attachments: [] },
      };
    });
    render(<ClinicalPanelAntecedents clinicalEpisodeId="12" />);
    expect(await screen.findByText('Fallo transitorio')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Detalle recuperado')).toBeInTheDocument();
    expect(detailCalls).toBe(2);
  });

  it('conserva atenciones cargadas durante una actualización parcial', async () => {
    vi.useFakeTimers();
    try {
      let primaryCalls = 0;
      let secondaryCalls = 0;
      requestClinicalAction.mockImplementation(
        async (
          _episode: string,
          operation: string,
          _entryId?: string,
          _signal?: AbortSignal,
          _beforeDate?: string,
          source?: string
        ) => {
          if (operation === 'list' && source === 'Primaria') {
            primaryCalls += 1;
            return {
              ok: true,
              source: 'Primaria',
              entries: [
                {
                  id: primaryCalls > 1 ? '9' : '8',
                  source: 'Primaria',
                  date: primaryCalls > 1 ? '20260909' : '20260908',
                  facility: 'Hospital',
                  diagnosis: primaryCalls > 1 ? 'Primaria actual' : 'Primaria antigua',
                  type: '',
                },
              ],
              warnings: [],
              unavailableSources: [],
            };
          }
          if (operation === 'list' && source === 'Secundaria') {
            secondaryCalls += 1;
            if (secondaryCalls > 1) {
              return {
                ok: true,
                source: 'Secundaria',
                entries: [],
                warnings: ['Fuente secundaria pendiente'],
                unavailableSources: ['Secundaria'],
              };
            }
            return {
              ok: true,
              source: 'Secundaria',
              entries: [
                {
                  id: '7',
                  source: 'Secundaria',
                  date: '20260907',
                  facility: 'Hospital',
                  diagnosis: 'Secundaria conservada',
                  type: '',
                },
              ],
              warnings: [],
              unavailableSources: [],
            };
          }
          return {
            ok: true,
            detail: {
              reason: '',
              history: 'Detalle conservado',
              professional: '',
              attachments: [],
            },
          };
        }
      );
      render(<ClinicalPanelAntecedents clinicalEpisodeId="12" />);
      await act(async () => undefined);
      expect(screen.getAllByText('Detalle conservado')).toHaveLength(2);
      await act(async () => vi.advanceTimersByTimeAsync(300000));
      expect(screen.queryByText('Primaria antigua')).not.toBeInTheDocument();
      expect(screen.getByText('Primaria actual')).toBeInTheDocument();
      expect(screen.getByText('Secundaria conservada')).toBeInTheDocument();
      expect(screen.getByText('Fuente secundaria pendiente')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('offers the same retry action after a failed background refresh without losing data', async () => {
    vi.useFakeTimers();
    try {
      const normal = requestClinicalAction.getMockImplementation()!;
      let listCycles = 0;
      let callsInCycle = 0;
      requestClinicalAction.mockImplementation((...args: unknown[]) => {
        if (args[1] === 'list') {
          if (callsInCycle === 0) listCycles += 1;
          callsInCycle = (callsInCycle + 1) % 2;
          if (listCycles === 2) {
            return Promise.resolve({ ok: false, error: 'Actualización interrumpida' });
          }
        }
        return normal(...args);
      });
      render(<ClinicalPanelAntecedents clinicalEpisodeId="12" />);
      await act(async () => undefined);
      expect(screen.getByText('Evolución sintética')).toBeInTheDocument();
      await act(async () => vi.advanceTimersByTimeAsync(300000));
      expect(screen.getByText(/Actualización interrumpida/)).toBeInTheDocument();
      expect(screen.getByText('Evolución sintética')).toBeInTheDocument();
      expect(screen.getAllByRole('button', { name: 'Reintentar antecedentes' })).toHaveLength(1);
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Reintentar antecedentes' }));
      });
      expect(listCycles).toBe(3);
      expect(screen.queryByText(/Actualización interrumpida/)).not.toBeInTheDocument();
      expect(screen.getByText('Evolución sintética')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('presents a failed initial result without a message as retryable, not as empty history', async () => {
    requestClinicalAction.mockResolvedValue({ ok: false });
    render(<ClinicalPanelAntecedents clinicalEpisodeId="12" />);
    expect(
      await screen.findByText('No se pudieron consultar los antecedentes.')
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument();
    expect(screen.queryByText(/No se encontraron atenciones/)).not.toBeInTheDocument();
  });

  it('ignores a pending retry when switching episodes', async () => {
    let finishPrimary!: (value: unknown) => void;
    let finishSecondary!: (value: unknown) => void;
    let firstPrimaryCalls = 0;
    let firstSecondaryCalls = 0;
    requestClinicalAction.mockImplementation(
      (
        episode: string,
        operation: string,
        _entryId?: string,
        _signal?: AbortSignal,
        _beforeDate?: string,
        source?: string
      ) => {
        if (operation !== 'list') return Promise.resolve({ ok: true });
        if (episode === '13') return Promise.resolve({ ok: true, entries: [], warnings: [] });
        if (source === 'Primaria') {
          if (++firstPrimaryCalls === 1)
            return Promise.resolve({ ok: false, error: 'Fallo temporal' });
          return new Promise(resolve => {
            finishPrimary = resolve;
          });
        }
        if (++firstSecondaryCalls === 1)
          return Promise.resolve({ ok: false, error: 'Fallo temporal' });
        return new Promise(resolve => {
          finishSecondary = resolve;
        });
      }
    );
    const view = render(<ClinicalPanelAntecedents clinicalEpisodeId="12" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(firstPrimaryCalls).toBe(2));
    view.rerender(<ClinicalPanelAntecedents clinicalEpisodeId="13" />);
    await screen.findByText(/No se encontraron atenciones/);
    await act(async () => {
      finishPrimary({ ok: false, error: 'Error del episodio anterior' });
      finishSecondary({ ok: false, error: 'Error del episodio anterior' });
    });
    expect(screen.queryByText('Error del episodio anterior')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reintentar' })).not.toBeInTheDocument();
  });

  it('muestra Primaria y su detalle de inmediato mientras Secundaria sigue consultando y fusiona por fecha', async () => {
    let finishSecondary!: (value: unknown) => void;
    requestClinicalAction.mockImplementation(
      (
        _episode: string,
        operation: string,
        entryId?: string,
        _signal?: AbortSignal,
        _beforeDate?: string,
        source?: string
      ) => {
        if (operation === 'list' && source === 'Primaria') {
          return Promise.resolve({
            ok: true,
            source: 'Primaria',
            entries: [
              {
                id: '8',
                source: 'Primaria',
                date: '20261227 18:34',
                windowEnd: '20261228',
                diagnosis: 'Lumbago UEA',
                facility: 'Hospital Hanga Roa',
                type: 'Urgencia',
              },
            ],
            warnings: [],
            unavailableSources: [],
            nextBeforeDate: '20240127',
          });
        }
        if (operation === 'list' && source === 'Secundaria') {
          return new Promise(resolve => {
            finishSecondary = resolve;
          });
        }
        return Promise.resolve({
          ok: true,
          detail: {
            careType: entryId === 'Primaria:8' ? 'emergency' : 'hospitalization',
            reason: 'Dolor lumbar',
            history:
              entryId === 'Primaria:8' ? 'Evolución UEA inmediata' : 'Resumen hospitalización',
            professional: 'Profesional',
            attachments: [],
          },
        });
      }
    );

    render(<ClinicalPanelAntecedents clinicalEpisodeId="12" />);
    expect(await screen.findByText('Evolución UEA inmediata')).toBeInTheDocument();
    expect(screen.getByText('Consultando red secundaria…')).toBeInTheDocument();
    expect(
      screen.queryByText('No se encontraron atenciones en los períodos consultados.')
    ).not.toBeInTheDocument();

    await act(async () => {
      finishSecondary({
        ok: true,
        source: 'Secundaria',
        entries: [
          {
            id: 'UA101~99',
            source: 'Secundaria',
            date: '20261228 08:00',
            windowEnd: '20261228',
            diagnosis: 'Hospitalización reciente',
            facility: 'Hospital Derivación',
            type: 'Hospitalización',
          },
        ],
        warnings: [],
        unavailableSources: [],
        nextBeforeDate: '20240127',
      });
    });

    expect(await screen.findByText('Resumen hospitalización')).toBeInTheDocument();
    expect(screen.queryByText('Consultando red secundaria…')).not.toBeInTheDocument();
    const dates = screen.getAllByText(/2026/).map(node => node.textContent);
    expect(dates[0]).toContain('28-12-2026 08:00');
    expect(dates[1]).toContain('27-12-2026 18:34');
  });

  it('bounds concurrent auto-loaded antecedent detail requests to at most 3 in flight', async () => {
    const entries = Array.from({ length: 8 }, (_, idx) => ({
      id: String(idx + 1),
      source: 'Primaria',
      date: `2026090${idx + 1} 10:00`,
      windowEnd: '20260926',
      diagnosis: `Diagnóstico ${idx + 1}`,
      facility: 'Hospital de prueba',
      type: 'Consulta ambulatoria',
    }));

    let inFlight = 0;
    let peakInFlight = 0;
    const resolvers: Array<() => void> = [];

    requestClinicalAction.mockImplementation(async (_episode: string, operation: string) => {
      if (operation === 'list') {
        return { ok: true, entries, warnings: [] };
      }
      if (operation === 'detail') {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await new Promise<void>(resolve => {
          resolvers.push(resolve);
        });
        inFlight -= 1;
        return {
          ok: true,
          detail: {
            reason: 'Motivo',
            history: 'Evolución cargada',
            professional: 'Prof',
            attachments: [],
          },
        };
      }
      return { ok: true };
    });

    render(<ClinicalPanelAntecedents clinicalEpisodeId="99" />);
    await waitFor(() => expect(resolvers.length).toBe(3));
    expect(peakInFlight).toBe(3);

    // Drain all 8 requests wave by wave, verifying peak never exceeds 3.
    while (resolvers.length > 0) {
      const next = resolvers.shift()!;
      await act(async () => {
        next();
        await Promise.resolve();
      });
    }

    await waitFor(() => expect(screen.getAllByText('Evolución cargada')).toHaveLength(8));
    expect(peakInFlight).toBe(3);
  });

  it('se recupera automáticamente ante error de antecedentes cuando Eloísa reporta ready o vuelve la conexión', async () => {
    let listCalls = 0;
    requestClinicalAction.mockImplementation(async (_episode: string, operation: string) => {
      if (operation === 'list') {
        listCalls += 1;
        if (listCalls <= 2) return { ok: false, error: 'Visor temporalmente ocupado' };
        return {
          ok: true,
          entries: [
            {
              id: '21',
              source: 'Primaria',
              date: '20260926 15:53',
              windowEnd: '20260926',
              diagnosis: 'Antecedente recuperado',
              facility: 'Hospital',
              type: 'Consulta',
            },
          ],
          warnings: [],
        };
      }
      return {
        ok: true,
        detail: {
          reason: '',
          history: 'Detalle recuperado automáticamente',
          professional: '',
          attachments: [],
        },
      };
    });

    render(<ClinicalPanelAntecedents clinicalEpisodeId="77" isActive />);
    expect(await screen.findByText('Visor temporalmente ocupado')).toBeInTheDocument();

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: window,
          origin: window.location.origin,
          data: {
            type: 'HHR_RAYEN_EXTENSION_HEALTH_PUSH',
            report: {
              version: '0.48.926',
              protocolVersion: 5,
              checkedAt: new Date().toISOString(),
              fichaMedico: { status: 'ready', reason: 'connected', message: 'Disponible' },
              gestionCamas: { status: 'ready', reason: 'connected', message: 'Disponible' },
            },
          },
        })
      );
    });

    expect(await screen.findByText('Detalle recuperado automáticamente')).toBeInTheDocument();
    expect(listCalls).toBe(4);
  });
});
