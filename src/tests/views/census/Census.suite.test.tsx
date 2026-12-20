// @vitest-environment jsdom
import { CensusLoadingState } from '@/components/ui/CensusLoadingState';
import { DailyRecordProvider } from '@/context/DailyRecordContext';
import { UIProvider } from '@/context/UIContext';
import { CensusAttentionBar } from '@/features/census/components/CensusAttentionBar';
import { CensusEmailConfigModal } from '@/features/census/components/CensusEmailConfigModal';
import {
  CensusMovementDateActionsCells,
  CensusMovementDateTimeCell,
} from '@/features/census/components/CensusMovementDateActionsCells';
import { CensusMovementPatientIdentity } from '@/features/census/components/CensusMovementPatientIdentity';
import { CensusMovementPrimaryCells } from '@/features/census/components/CensusMovementPrimaryCells';
import { CensusMovementSection } from '@/features/census/components/CensusMovementSection';
import {
  CensusMovementActionsProvider,
  useCensusMovementActions,
} from '@/features/census/context/CensusMovementActionsContext';
import type { CensusAttentionFilter } from '@/features/census/controllers/rowAcuityController';
import { useCensusStaffActions } from '@/features/census/hooks/useShiftStaffManagement';
import { DataFactory } from '@/tests/factories/DataFactory';
import { createMockDailyRecordContext } from '@/tests/integration/setup';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { CheckCircle } from 'lucide-react';
import React, { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

describe('CensusAttentionBar', () => {
  const DAY = '2026-07-13';

  const Harness: React.FC = () => {
    const [filter, setFilter] = useState<CensusAttentionFilter>('all');
    return (
      <>
        <span data-testid="active-filter">{filter}</span>
        <CensusAttentionBar
          beds={{
            R1: DataFactory.createMockPatient('R1', {
              patientName: 'Paciente con escala pendiente',
              evaluationScores: {
                braden: {
                  code: 'BRADEN',
                  name: 'Escala de riesgo UPP (Braden)',
                  encounterEventId: 1,
                  total: 17,
                  severity: 'Riesgo bajo',
                  recordedDate: '2026-07-05',
                  recordedAt: '05-07-2026 08:00',
                },
              },
            }),
          }}
          censusIsoDay={DAY}
          activeFilter={filter}
          onFilterChange={setFilter}
        />
      </>
    );
  };

  describe('CensusAttentionBar', () => {
    it('shows the scale filter as a compact toolbar control and toggles the full census', () => {
      render(<Harness />);

      const scale = screen.getByTestId('census-attention-filter-scale');
      expect(scale).toHaveTextContent('1 escala');
      expect(scale).toHaveAttribute('aria-pressed', 'false');
      expect(scale).toHaveClass('min-h-8', 'px-2', 'text-[11px]');
      expect(scale).toHaveClass('bg-white');
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      expect(screen.queryByText('Vigilancia')).not.toBeInTheDocument();
      expect(screen.queryByText(/requiere atención/)).not.toBeInTheDocument();
      expect(screen.queryByText(/aislamiento/)).not.toBeInTheDocument();

      fireEvent.click(scale);
      expect(screen.getByTestId('active-filter')).toHaveTextContent('scale');
      expect(scale).toHaveAttribute('aria-pressed', 'true');
      expect(scale).toHaveClass('bg-amber-100');
      expect(scale).not.toHaveClass('bg-white');

      fireEvent.click(scale);
      expect(screen.getByTestId('active-filter')).toHaveTextContent('all');
    });

    it('does not surface isolation-only attention in this shortcut', () => {
      render(
        <CensusAttentionBar
          beds={{
            R1: DataFactory.createMockPatient('R1', {
              patientName: 'Paciente aislado',
              isIsolated: true,
            }),
          }}
          censusIsoDay={DAY}
        />
      );

      expect(screen.queryByTestId('census-attention-bar')).not.toBeInTheDocument();
    });

    it('stays hidden when there is nothing to watch and the full census is active', () => {
      render(<CensusAttentionBar beds={{}} censusIsoDay={DAY} />);
      expect(screen.queryByTestId('census-attention-bar')).not.toBeInTheDocument();
    });
  });
});

describe('CensusEmailConfigModal', () => {
  const buildProps = () => ({
    isOpen: true,
    onClose: vi.fn(),
    recipients: ['a@mail.com'],
    setRecipients: vi.fn(),
    recipientLists: [
      {
        id: 'census-default',
        name: 'Lista principal',
        description: null,
        recipients: ['a@mail.com'],
        scope: 'global' as const,
        updatedAt: '2026-03-02T10:00:00.000Z',
        updatedByUid: null,
        updatedByEmail: null,
      },
    ],
    activeRecipientListId: 'census-default',
    setActiveRecipientListId: vi.fn(),
    createRecipientList: vi.fn().mockResolvedValue(undefined),
    renameActiveRecipientList: vi.fn().mockResolvedValue(undefined),
    deleteRecipientList: vi.fn().mockResolvedValue(undefined),
    recipientsSource: 'firebase' as const,
    isRecipientsSyncing: false,
    recipientsSyncError: null,
    message: 'Mensaje inicial',
    onMessageChange: vi.fn(),
    onResetMessage: vi.fn(),
    date: '2026-02-15',
    nursesSignature: 'Firma',
    isAdminUser: true,
    testModeEnabled: false,
    setTestModeEnabled: vi.fn(),
    testRecipient: '',
    setTestRecipient: vi.fn(),
  });

  describe('CensusEmailConfigModal', () => {
    const buildDayAndNightLists = () => {
      const props = buildProps();
      props.activeRecipientListId = 'day';
      props.recipientLists[0].id = 'day';
      const night = {
        ...props.recipientLists[0],
        id: 'night',
        name: 'Noche',
        recipients: ['night@example.invalid'],
      };
      props.recipientLists.push(night);
      return { props, night };
    };

    it('isolates bulk edits and single address drafts when changing lists', () => {
      const { props, night } = buildDayAndNightLists();
      const { rerender } = render(<CensusEmailConfigModal {...props} />);
      fireEvent.change(screen.getByPlaceholderText('Agregar correo…'), {
        target: { value: 'draft@example.invalid' },
      });
      fireEvent.click(screen.getByText('Edición masiva'));
      fireEvent.change(screen.getByPlaceholderText(/ejemplo1@/), {
        target: { value: 'bulk@example.invalid' },
      });
      rerender(
        <CensusEmailConfigModal
          {...props}
          activeRecipientListId={night.id}
          recipients={night.recipients}
        />
      );
      expect(screen.queryByDisplayValue('bulk@example.invalid')).toBeNull();
      expect(screen.getByPlaceholderText('Agregar correo…')).toHaveValue('');
      fireEvent.click(screen.getByText('Edición masiva'));
      expect(screen.getByPlaceholderText(/ejemplo1@/)).toHaveValue(night.recipients[0]);
      expect(props.setRecipients).not.toHaveBeenCalled();
    });

    it('keeps the rename draft bound to the selected list', () => {
      const { props, night } = buildDayAndNightLists();
      const { rerender } = render(<CensusEmailConfigModal {...props} />);
      fireEvent.click(screen.getByText('Renombrar'));
      fireEvent.change(screen.getByPlaceholderText('Nombre de la lista'), {
        target: { value: 'Nueva mañana' },
      });
      rerender(
        <CensusEmailConfigModal
          {...props}
          activeRecipientListId={night.id}
          recipients={night.recipients}
        />
      );
      expect(screen.queryByDisplayValue('Nueva mañana')).toBeNull();
      fireEvent.click(screen.getByText('Renombrar'));
      expect(screen.getByPlaceholderText('Nombre de la lista')).toHaveValue('Noche');
      fireEvent.click(screen.getByText('Crear lista'));
      const name = screen.getByPlaceholderText('Nueva lista de correos');
      expect(name).toHaveValue('');
      fireEvent.change(name, { target: { value: 'Guardia' } });
      fireEvent.click(screen.getByText('Crear'));
      expect(props.createRecipientList).toHaveBeenCalledWith('Guardia');
      expect(props.renameActiveRecipientList).not.toHaveBeenCalled();
    });
    it('keeps the draft on a status refresh and resets it when reopening', () => {
      const props = buildProps();
      const { rerender } = render(<CensusEmailConfigModal {...props} />);
      fireEvent.click(screen.getByText('Edición masiva'));
      fireEvent.change(screen.getByPlaceholderText(/ejemplo1@/), {
        target: { value: 'draft@example.invalid' },
      });
      rerender(<CensusEmailConfigModal {...props} recipientsSyncError="Sin conexión" />);
      expect(screen.getByPlaceholderText(/ejemplo1@/)).toHaveValue('draft@example.invalid');
      rerender(<CensusEmailConfigModal {...props} isOpen={false} />);
      rerender(<CensusEmailConfigModal {...props} />);
      expect(screen.queryByPlaceholderText(/ejemplo1@/)).toBeNull();
      fireEvent.click(screen.getByText('Edición masiva'));
      expect(screen.getByPlaceholderText(/ejemplo1@/)).toHaveValue(props.recipients[0]);
      expect(props.setRecipients).not.toHaveBeenCalled();
    });
    it('does not offer renaming a reserved or missing list', () => {
      const props = buildProps();
      const { rerender } = render(<CensusEmailConfigModal {...props} />);
      expect(screen.getByText('Renombrar')).toBeDisabled();
      rerender(<CensusEmailConfigModal {...props} recipientLists={[]} />);
      expect(screen.getByText('Renombrar')).toBeDisabled();
      expect(screen.getByText('Eliminar')).toBeDisabled();
    });
    it('adds a recipient through the named icon button', () => {
      const props = buildProps();
      render(<CensusEmailConfigModal {...props} />);
      fireEvent.change(screen.getByPlaceholderText('Agregar correo…'), {
        target: { value: 'b@example.test' },
      });
      const button = screen.getByRole('button', { name: 'Agregar correo' });
      expect(button.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
      expect(button.textContent).toBe('');
      fireEvent.click(button);
      expect(props.setRecipients).toHaveBeenCalledWith(['a@mail.com', 'b@example.test']);
    });

    it('adds recipient from single input and normalizes email', () => {
      const props = buildProps();
      render(<CensusEmailConfigModal {...props} />);

      const input = screen.getByPlaceholderText('Agregar correo…');

      fireEvent.change(input, {
        target: { value: ' B@MAIL.COM ' },
      });
      fireEvent.keyDown(input, { key: 'Enter' });

      expect(props.setRecipients).toHaveBeenCalledWith(['a@mail.com', 'b@mail.com']);
    });

    it('validates bulk editor input and shows error for invalid email', () => {
      const props = buildProps();
      render(<CensusEmailConfigModal {...props} />);

      fireEvent.click(screen.getByText(/edición masiva/i));
      fireEvent.change(screen.getByPlaceholderText(/ejemplo1@hospital.cl/i), {
        target: { value: 'ok@mail.com,not-an-email' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

      expect(screen.getByText(/correo inválido/i)).toBeInTheDocument();
      expect(props.setRecipients).not.toHaveBeenCalled();
    });

    it('delegates reset message action', () => {
      const props = buildProps();
      render(<CensusEmailConfigModal {...props} />);

      fireEvent.click(screen.getByText(/restablecer/i));
      expect(props.onResetMessage).toHaveBeenCalled();
    });

    it('falls back to default reset message when callback is missing', () => {
      const props = buildProps();
      render(<CensusEmailConfigModal {...props} onResetMessage={undefined} />);

      fireEvent.click(screen.getByText(/restablecer/i));
      expect(props.onMessageChange).toHaveBeenCalled();
    });

    it('does not show the removed excel configuration box', () => {
      const props = buildProps();
      render(<CensusEmailConfigModal {...props} />);

      expect(
        screen.queryByText(/el excel adjunta siempre el día actual con la hora real del envío/i)
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText(/la variante con corte a las 23:59 fue eliminada/i)
      ).not.toBeInTheDocument();
    });

    it('identifies the shared recipient list', () => {
      const props = buildProps();
      render(<CensusEmailConfigModal {...props} />);

      expect(screen.getByText(/^Lista compartida$/)).toBeInTheDocument();
    });

    it('identifies local recipients and announces the error without claiming a sync', () => {
      render(
        <CensusEmailConfigModal
          {...buildProps()}
          recipientsSource="local"
          recipientLists={[]}
          recipientsSyncError="Sin conexión"
        />
      );
      expect(screen.getByText('Copia local')).toBeVisible();
      expect(screen.getByRole('status')).toHaveTextContent('Sin conexión');
      expect(screen.getByLabelText('Lista activa')).toBeDisabled();
      expect(screen.queryByText(/sincronizada/i)).not.toBeInTheDocument();
    });

    it('offers retry or local close only for an unconfirmed recipient change', () => {
      const props = { ...buildProps(), onKeepLocal: vi.fn(), recipientsSyncError: 'Sin conexión' };
      const { rerender } = render(<CensusEmailConfigModal {...props} />);
      expect(screen.queryByRole('button', { name: 'Cerrar con copia local' })).toBeNull();

      rerender(<CensusEmailConfigModal {...props} recipients={[]} isRecipientsSyncing />);
      expect(screen.getByLabelText('Lista activa')).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Guardando…' })).toBeEnabled();
      expect(screen.queryByRole('button', { name: 'Cerrar con copia local' })).toBeNull();

      rerender(<CensusEmailConfigModal {...props} recipients={[]} />);
      fireEvent.click(screen.getByRole('button', { name: 'Cerrar con copia local' }));
      expect(props.onKeepLocal).toHaveBeenCalledTimes(1);
      expect(props.onClose).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Reintentar y cerrar' }));
      expect(props.onClose).toHaveBeenCalledTimes(1);
    });

    it('allows list selection without exposing admin actions to a non-admin', () => {
      const props = buildProps();
      const second = { ...props.recipientLists[0], id: 'other', name: 'Otra lista' };
      render(
        <CensusEmailConfigModal
          {...props}
          isAdminUser={false}
          recipientLists={[...props.recipientLists, second]}
        />
      );
      fireEvent.change(screen.getByLabelText('Lista activa'), { target: { value: second.id } });
      expect(props.setActiveRecipientListId).toHaveBeenCalledWith(second.id);
      expect(props.setRecipients).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: /crear lista/i })).toBeNull();
      expect(screen.queryByRole('button', { name: /eliminar a@mail.com/i })).toBeNull();
      expect(screen.queryByText('Modo Prueba')).toBeNull();
    });

    it('creates a new named recipient list', async () => {
      const props = buildProps();
      render(<CensusEmailConfigModal {...props} />);

      fireEvent.click(screen.getByRole('button', { name: /^crear lista$/i }));
      fireEvent.change(screen.getByPlaceholderText(/nueva lista de correos/i), {
        target: { value: 'Jefatura' },
      });
      await act(async () => {
        fireEvent.click(screen.getAllByRole('button', { name: /crear/i })[1]);
      });

      expect(props.createRecipientList).toHaveBeenCalledWith('Jefatura');
    });
  });
});

describe('CensusLoadingState', () => {
  describe('CensusLoadingState', () => {
    it('shows four decorative dots with an accessible loading label', () => {
      render(<CensusLoadingState />);
      const status = screen.getByRole('status');
      expect(status).toHaveAttribute('aria-busy', 'true');
      expect(screen.getByText('Cargando')).toHaveClass('sr-only');
      expect(status.querySelectorAll('.census-loading-dots i')).toHaveLength(4);
      expect(status.querySelector('.census-loading-dots')).toHaveAttribute('aria-hidden', 'true');
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
      expect(status.querySelector('img,svg')).not.toBeInTheDocument();
    });
  });
});

describe('CensusMovementActionsContext', () => {
  describe('CensusMovementActionsContext and useCensusStaffActions', () => {
    it('throws when useCensusMovementActions is used outside CensusMovementActionsProvider', () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      expect(() => renderHook(() => useCensusMovementActions())).toThrow(
        'useCensusMovementActions must be used within a CensusMovementActionsProvider'
      );
      consoleSpy.mockRestore();
    });

    it('exposes movement and conversion actions and keeps reference stability across bed edits', () => {
      const refs: ReturnType<typeof useCensusMovementActions>[] = [];
      const Probe = () => {
        const actions = useCensusMovementActions();
        refs.push(actions);
        return (
          <div data-testid="movement-actions-types">
            {typeof actions.addDischarge}:{typeof actions.convertDischargeToCma}:
            {typeof actions.convertCmaToHomeDischarge}
          </div>
        );
      };

      const recordA = DataFactory.createMockDailyRecord('2026-11-26');
      const contextValueA = createMockDailyRecordContext(recordA);
      const { rerender } = render(
        <UIProvider>
          <DailyRecordProvider value={contextValueA}>
            <CensusMovementActionsProvider>
              <Probe />
            </CensusMovementActionsProvider>
          </DailyRecordProvider>
        </UIProvider>
      );

      expect(screen.getByTestId('movement-actions-types')).toHaveTextContent(
        'function:function:function'
      );

      const recordB = DataFactory.createMockDailyRecord('2026-11-26', {
        handoffNovedadesDayShift: 'Updated',
      });
      rerender(
        <UIProvider>
          <DailyRecordProvider value={{ ...contextValueA, record: recordB }}>
            <CensusMovementActionsProvider>
              <Probe />
            </CensusMovementActionsProvider>
          </DailyRecordProvider>
        </UIProvider>
      );

      expect(refs.length).toBeGreaterThanOrEqual(2);
      expect(refs[0]).toBe(refs[refs.length - 1]);
    });

    it('exposes shift staffing actions through useCensusStaffActions', () => {
      const record = DataFactory.createMockDailyRecord('2026-11-26');
      const contextValue = createMockDailyRecordContext(record);
      const wrapper: React.FC<{ children: React.ReactNode }> = ({ children }) => (
        <DailyRecordProvider value={contextValue}>{children}</DailyRecordProvider>
      );

      const { result } = renderHook(() => useCensusStaffActions(), { wrapper });
      expect(typeof result.current.updateShiftStaff).toBe('function');
      expect(typeof result.current.updateDetailedStaffing).toBe('function');
    });
  });
});

describe('CensusMovementDateActionsCells', () => {
  describe('CensusMovementDateActionsCells', () => {
    it('renders date-time and action buttons', () => {
      const undo = vi.fn();
      const edit = vi.fn();

      render(
        <table>
          <tbody>
            <tr>
              <CensusMovementDateActionsCells
                context={{ bedName: 'R6', patientName: 'Paciente Sintético' }}
                recordDate="2026-02-14"
                movementDate="2026-02-14"
                movementTime="06:00"
                actions={[
                  { kind: 'undo', title: 'Deshacer', onClick: undo },
                  { kind: 'edit', title: 'Editar', onClick: edit },
                ]}
              />
            </tr>
          </tbody>
        </table>
      );

      expect(screen.getByText('06:00')).toBeInTheDocument();
      fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Deshacer' }));
      fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Editar' }));
      expect(undo).toHaveBeenCalledTimes(1);
      expect(edit).toHaveBeenCalledTimes(1);
    });
  });
});

describe('CensusMovementDateTimeCell', () => {
  describe('CensusMovementDateTimeCell', () => {
    it('renders time and date label', () => {
      render(<CensusMovementDateTimeCell recordDate="2024-12-11" movementTime="06:00" />);

      expect(screen.getByText('06:00')).toBeInTheDocument();
      expect(screen.getByText('12-12-2024')).toBeInTheDocument();
    });

    it('renders fallback time when movement time is missing', () => {
      render(<CensusMovementDateTimeCell recordDate="2024-12-11" movementTime={undefined} />);

      expect(screen.getByText('--:--')).toBeInTheDocument();
      expect(screen.getByText('11-12-2024')).toBeInTheDocument();
    });
  });
});

describe('CensusMovementPatientIdentity', () => {
  describe('CensusMovementPatientIdentity', () => {
    it('also normalizes the RN label in historical movements', () => {
      render(
        <table>
          <tbody>
            <tr>
              <CensusMovementPatientIdentity name="Rn de Fernanda" identifier="123" />
            </tr>
          </tbody>
        </table>
      );
      expect(screen.getByText('RN de Fernanda')).toBeVisible();
    });
    it('keeps the identifier intact with the historical admission date under the patient name', () => {
      render(
        <table>
          <tbody>
            <tr>
              <CensusMovementPatientIdentity
                name="Paciente Ejemplo"
                identifier="A33206667"
                admissionDate="2026-09-20"
              />
            </tr>
          </tbody>
        </table>
      );

      const name = screen.getByText('Paciente Ejemplo');
      const identifier = screen.getByText('A33206667');
      expect(identifier.closest('td')).toBe(name.closest('td'));
      expect(identifier).toHaveClass('whitespace-nowrap');
      expect(screen.getByText('FI: 20-09-2026')).toBeInTheDocument();
    });

    it('does not invent an admission date when the historical snapshot lacks one', () => {
      render(
        <table>
          <tbody>
            <tr>
              <CensusMovementPatientIdentity name="Paciente" identifier="123" />
            </tr>
          </tbody>
        </table>
      );
      expect(screen.queryByText(/FI:/)).not.toBeInTheDocument();
    });
  });
});

describe('CensusMovementPrimaryCells', () => {
  describe('CensusMovementPrimaryCells', () => {
    it('renders shared movement identity cells', () => {
      render(
        <table>
          <tbody>
            <tr>
              <CensusMovementPrimaryCells
                viewModel={{
                  bedName: 'Cama 1',
                  bedType: 'UTI',
                  patientName: 'Paciente Uno',
                  rut: '12345678-9',
                  diagnosis: 'Dx',
                }}
              />
            </tr>
          </tbody>
        </table>
      );

      expect(screen.getByText('Cama 1')).toBeInTheDocument();
      expect(screen.getByText('(UTI)')).toBeInTheDocument();
      expect(screen.getByText('Paciente Uno')).toBeInTheDocument();
      expect(screen.getByText('12345678-9')).toBeInTheDocument();
      expect(screen.getByText('Dx')).toBeInTheDocument();
    });

    it('can hide the bed type for the discharge origin column', () => {
      render(
        <table>
          <tbody>
            <tr>
              <CensusMovementPrimaryCells
                viewModel={{
                  bedName: 'H5C1',
                  bedType: 'MEDIA',
                  patientName: 'Paciente Dos',
                  rut: '98765432-1',
                  diagnosis: 'Dx',
                }}
                showBedType={false}
              />
            </tr>
          </tbody>
        </table>
      );

      expect(screen.getByText('H5C1')).toBeInTheDocument();
      expect(screen.queryByText('(MEDIA)')).not.toBeInTheDocument();
    });
  });
});

describe('CensusMovementSection', () => {
  describe('CensusMovementSection', () => {
    it('returns null when model is non-renderable', () => {
      const { container } = render(
        <CensusMovementSection
          model={{ isRenderable: false, isEmpty: true, items: [] as Array<{ id: string }> }}
          title="Altas"
          emptyMessage="Sin altas"
          icon={<CheckCircle size={18} />}
          iconClassName="bg-green-50 text-green-600"
          headers={[]}
          getItemKey={item => item.id}
          renderRow={() => null}
        />
      );

      expect(container.firstChild).toBeNull();
    });

    it('renders rows when model is renderable and not empty', () => {
      render(
        <CensusMovementSection
          model={{
            isRenderable: true,
            isEmpty: false,
            items: [{ id: 'a-1', label: 'Fila A' }],
          }}
          title="Altas"
          emptyMessage="Sin altas"
          icon={<CheckCircle size={18} />}
          iconClassName="bg-green-50 text-green-600"
          headers={[{ label: 'Paciente' }]}
          getItemKey={item => item.id}
          renderRow={item => (
            <tr>
              <td>{item.label}</td>
            </tr>
          )}
        />
      );

      expect(screen.getByText('Altas')).toBeInTheDocument();
      expect(screen.getByText('Fila A')).toBeInTheDocument();
    });
  });
});
