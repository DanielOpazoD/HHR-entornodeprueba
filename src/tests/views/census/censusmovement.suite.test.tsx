// @vitest-environment jsdom
import { CensusToolbarMenuTargetContext } from '@/context/CensusToolbarMenuTargetContext';
import type { TableColumnConfig } from '@/context/TableConfigContext';
import { CensusMovementSectionLayout } from '@/features/census/components/CensusMovementSectionLayout';
import { CensusResetDayMenuEntry } from '@/features/census/components/CensusTableHeader';
import { EmptyBedRow } from '@/features/census/components/EmptyBedRow';
import { ClinicalAlertsViewCell } from '@/features/census/components/patient-row/ClinicalAlertsViewCell';
import { DeviceHistoryModal } from '@/features/census/components/patient-row/DeviceHistoryModal';
import { FluidBalanceDetail } from '@/features/census/components/patient-row/FluidBalanceDetail';
import {
  IsolationBadge,
  resolveIsolationDescription,
} from '@/features/census/components/patient-row/IsolationBadge';
import {
  ClinicalActionButton,
  PatientDocumentManagerButton,
} from '@/features/census/components/patient-row/PatientDocumentManagerButton';
import { ScoresCell } from '@/features/census/components/patient-row/ScoresCell';
import { VitalsCell } from '@/features/census/components/patient-row/VitalsCell';
import { resolveResetDayMenuEntryState } from '@/features/census/controllers/censusResetDayController';
import { DataFactory } from '@/tests/factories/DataFactory';
import { BedType } from '@/types/domain/beds';
import type { PatientClinicalAlert } from '@/types/domain/clinicalAlerts';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { CheckCircle } from 'lucide-react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('CensusMovementSectionLayout', () => {
  describe('CensusMovementSectionLayout', () => {
    it('renders empty state with title', () => {
      render(
        <CensusMovementSectionLayout
          title="Altas"
          emptyMessage="No hay altas"
          icon={<CheckCircle size={18} />}
          iconClassName="bg-green-50 text-green-600"
          itemCount={0}
          headers={[]}
        >
          <tr>
            <td>unused</td>
          </tr>
        </CensusMovementSectionLayout>
      );

      expect(screen.getByText('Altas')).toBeInTheDocument();
      expect(screen.getByText('No hay altas')).toBeInTheDocument();
      expect(screen.getByLabelText('0 registros en esta sección')).toBeVisible();
      expect(screen.queryByRole('table')).not.toBeInTheDocument();
    });

    it('renders table and subtitle when content is not empty', () => {
      render(
        <CensusMovementSectionLayout
          title="Traslados"
          subtitle="Cirugía Mayor Ambulatoria (CMA)"
          emptyMessage="No hay traslados"
          icon={<CheckCircle size={18} />}
          iconClassName="bg-blue-50 text-blue-600"
          itemCount={1}
          headers={[{ label: 'Paciente' }]}
        >
          <tr>
            <td>Jane Doe</td>
          </tr>
        </CensusMovementSectionLayout>
      );

      expect(screen.getByText('Cirugía Mayor Ambulatoria (CMA)')).toBeInTheDocument();
      expect(screen.getByText('Paciente')).toBeInTheDocument();
      expect(screen.getByText('Jane Doe')).toBeInTheDocument();
      expect(screen.getByLabelText('1 registro en esta sección')).toBeVisible();
      expect(screen.queryByText('No hay traslados')).not.toBeInTheDocument();
    });

    it('applies optional className overrides for root, table and body', () => {
      const { container } = render(
        <CensusMovementSectionLayout
          title="CMA"
          emptyMessage="Sin datos"
          icon={<CheckCircle size={18} />}
          iconClassName="bg-medical-50 text-medical-600"
          itemCount={1}
          headers={[{ label: 'Paciente' }]}
          rootClassName="print:break-inside-avoid"
          tableClassName="text-left"
          bodyClassName="divide-y divide-slate-100"
        >
          <tr>
            <td>John Doe</td>
          </tr>
        </CensusMovementSectionLayout>
      );

      expect(container.querySelector('.print\\:break-inside-avoid')).toBeTruthy();
      expect(container.querySelector('table.text-left')).toBeTruthy();
      expect(container.querySelector('tbody.divide-y.divide-slate-100')).toBeTruthy();
    });
  });
});

describe('CensusResetDayMenuEntry', () => {
  let menu: HTMLElement | null = null;
  const renderEntry = (props: {
    readOnly: boolean;
    canDeleteRecord: boolean;
    onClearAll?: () => Promise<void>;
  }) => {
    menu = document.createElement('div');
    document.body.appendChild(menu);
    render(
      <CensusToolbarMenuTargetContext.Provider value={menu}>
        <CensusResetDayMenuEntry
          readOnly={props.readOnly}
          canDeleteRecord={props.canDeleteRecord}
          deniedMessage="No autorizado"
          onClearAll={props.onClearAll ?? vi.fn().mockResolvedValue(undefined)}
        />
      </CensusToolbarMenuTargetContext.Provider>
    );
    return within(menu);
  };

  describe('CensusResetDayMenuEntry', () => {
    afterEach(() => {
      menu?.remove();
      menu = null;
    });

    it('clears the day from the «⋯» menu when the role may do it', () => {
      const onClearAll = vi.fn().mockResolvedValue(undefined);
      const entry = renderEntry({ readOnly: false, canDeleteRecord: true, onClearAll }).getByRole(
        'button',
        { name: 'Limpiar datos del día' }
      );
      expect(entry).toHaveAttribute('title', 'Eliminar todos los datos del día');
      fireEvent.click(entry);
      expect(onClearAll).toHaveBeenCalledTimes(1);
    });

    it('shows why it is off for an editor without the permission', () => {
      const entry = renderEntry({ readOnly: false, canDeleteRecord: false }).getByRole('button', {
        name: 'Limpiar datos del día',
      });
      expect(entry).toBeDisabled();
      expect(entry).toHaveAttribute('title', 'No autorizado');
    });

    it('is not offered to a read-only viewer without the permission, nor outside the census', () => {
      expect(
        renderEntry({ readOnly: true, canDeleteRecord: false }).queryByRole('button')
      ).toBeNull();
      render(
        <CensusResetDayMenuEntry
          readOnly={false}
          canDeleteRecord
          deniedMessage=""
          onClearAll={vi.fn()}
        />
      );
      expect(screen.queryByRole('button', { name: 'Limpiar datos del día' })).toBeNull();
    });

    it('keeps the same visibility rule the table corner had', () => {
      expect(
        resolveResetDayMenuEntryState({ readOnly: true, canDeleteRecord: true, deniedMessage: '' })
      ).toEqual({ visible: true, enabled: true, title: 'Eliminar todos los datos del día' });
      expect(
        resolveResetDayMenuEntryState({
          readOnly: true,
          canDeleteRecord: false,
          deniedMessage: 'x',
        }).visible
      ).toBe(false);
    });
  });
});

describe('ClinicalActionButton', () => {
  describe('ClinicalActionButton', () => {
    it.each(['clinical', 'laboratory', 'radiology', 'documents'] as const)(
      'keeps the same target, focus and accessible name for %s',
      tone => {
        const action = vi.fn();
        const row = vi.fn();
        render(
          <div onClick={row}>
            <ClinicalActionButton
              tone={tone}
              label="Abrir paciente"
              title="Descripción"
              onClick={action}
            >
              <svg />
            </ClinicalActionButton>
          </div>
        );
        const button = screen.getByRole('button', { name: 'Abrir paciente' });
        expect(button).toHaveClass('size-7', 'focus-visible:outline-teal-700');
        const color = {
          clinical: 'medical',
          laboratory: 'emerald',
          radiology: 'violet',
          documents: 'indigo',
        }[tone];
        expect(button).toHaveClass('bg-transparent', `text-${color}-700`);
        expect(button).not.toHaveClass('text-slate-600');
        expect(button).toHaveAttribute('title', 'Descripción');
        fireEvent.click(button);
        expect(action).toHaveBeenCalledOnce();
        expect(row).not.toHaveBeenCalled();
      }
    );

    it('blocks activation while loading and restores it when ready', () => {
      const onOpen = vi.fn();
      const { rerender } = render(
        <PatientDocumentManagerButton patientName="Prueba" count={null} loading onOpen={onOpen} />
      );
      const button = screen.getByRole('button', { name: 'Cargando documentos de Prueba' });
      expect(button).toBeDisabled();
      expect(button).toHaveAttribute('aria-busy', 'true');
      fireEvent.click(button);
      expect(onOpen).not.toHaveBeenCalled();
      rerender(<PatientDocumentManagerButton patientName="Prueba" count={120} onOpen={onOpen} />);
      expect(button).toBeEnabled();
      expect(button).not.toHaveAttribute('aria-busy');
      expect(button).toHaveAccessibleName(/120 archivos/);
      expect(button).toHaveTextContent('99+');
      fireEvent.click(button);
      expect(onOpen).toHaveBeenCalledOnce();
    });

    it('exposes the same short action hint to pointer and keyboard users', () => {
      render(
        <ClinicalActionButton
          tone="clinical"
          label="Abrir panel clínico de Ana"
          title="Panel clínico de Eloísa"
          hint="Ficha clínica"
        >
          <svg />
        </ClinicalActionButton>
      );

      const button = screen.getByRole('button', { name: 'Abrir panel clínico de Ana' });
      expect(button).not.toHaveAttribute('title');
      expect(screen.getByText('Ficha clínica')).toHaveClass(
        'group-hover:visible',
        'group-focus:visible'
      );
    });

    it.each([0, null])('keeps documents accessible with count=%s, without a false badge', count => {
      render(<PatientDocumentManagerButton patientName="Prueba" count={count} onOpen={vi.fn()} />);
      const button = screen.getByRole('button');
      expect(button).toBeEnabled();
      expect(button).toHaveAccessibleName(count === 0 ? /sin archivos/ : /cantidad no disponible/);
      expect(button).not.toHaveTextContent(/\d/);
      expect(button).not.toHaveClass('opacity-40');
    });
  });
});

describe('ClinicalAlertsCell', () => {
  const patient = (clinicalAlerts?: PatientClinicalAlert[]) =>
    DataFactory.createMockPatient('R1', { patientName: 'Paciente Sintético', clinicalAlerts });

  const renderRow = (cell: React.ReactNode) =>
    render(
      <table>
        <tbody>
          <tr>{cell}</tr>
        </tbody>
      </table>
    );

  describe('census «Alertas» from the Eloísa chart', () => {
    afterEach(() => vi.useRealTimers());

    it('keeps the Scores column free of alerts: they live in the «Alertas» view', () => {
      renderRow(
        <ScoresCell
          data={patient([{ id: 'a-1', text: 'Nota sintética', recordedAt: '2026-11-03T08:00' }])}
          currentDateString="2026-11-03"
        />
      );
      expect(screen.queryByText(/Alertas/)).toBeNull();
    });

    it('opens the active notes with author, age on the hospital calendar and visitor mark', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      // 2026-11-03 12:00 in Rapa Nui (UTC-5).
      vi.setSystemTime(new Date('2026-11-03T17:00:00.000Z'));
      renderRow(
        <ClinicalAlertsViewCell
          data={patient([
            {
              id: 'a-2',
              text: 'Nota sintética reciente',
              recordedAt: '2026-10-31T08:15',
              author: 'Profesional Sintético',
              role: 'Enfermera(o)',
            },
            {
              id: 'a-1',
              text: 'Nota sintética para visitas',
              recordedAt: '2026-09-25T23:40',
              visitor: true,
            },
          ])}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: 'Ver las 2 alertas de la ficha' }));

      const notes = await screen.findAllByRole('listitem');
      expect(within(screen.getByRole('dialog')).getAllByRole('listitem')).toEqual(notes);
      // Message first, then date, age on the hospital calendar and only the author's name.
      expect(notes[0]).toHaveTextContent(
        'Nota sintética reciente31-10-2026 08:15 · hace 3 días · Profesional Sintético'
      );
      expect(notes[1]).toHaveTextContent(
        'Nota sintética para visitas25-09-2026 23:40 · hace 39 días · Visita'
      );
      expect(screen.getByRole('dialog')).not.toHaveTextContent('Enfermera(o)');
      expect(screen.getByRole('dialog')).not.toHaveTextContent('Copia de la ficha');
    });
  });
});

describe('DeviceHistoryModal', () => {
  describe('DeviceHistoryModal', () => {
    it('backfills missing active device from currentDevices and saves merged history', () => {
      const onSave = vi.fn();
      const onClose = vi.fn();

      render(
        <DeviceHistoryModal
          patientName="Paciente Test"
          history={[]}
          currentDevices={['CVC']}
          deviceDetails={{ CVC: { installationDate: '2026-02-14' } }}
          onSave={onSave}
          onClose={onClose}
        />
      );

      expect(screen.getAllByText('CVC').length).toBeGreaterThan(0);
      expect(screen.getByText('Activo')).toBeInTheDocument();

      fireEvent.click(screen.getByText('Guardar Cambios'));

      expect(onSave).toHaveBeenCalledTimes(1);
      const payload = onSave.mock.calls[0][0];
      expect(
        payload.some(
          (item: { type: string; status: string }) =>
            item.type === 'CVC' && item.status === 'Active'
        )
      ).toBe(true);
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });
});

describe('EmptyBedRow', () => {
  describe('EmptyBedRow', () => {
    const columns: TableColumnConfig = {
      actions: 42,
      bed: 96,
      type: 64,
      name: 190,
      access: 64,
      rut: 128,
      age: 56,
      diagnosis: 220,
      specialty: 112,
      status: 0,
      admission: 128,
      dmi: 0,
      scores: 0,
      cqx: 0,
      upc: 0,
    };

    it('opens only from the add-patient button, not from the row shell', () => {
      const onActivate = vi.fn();

      render(
        <table>
          <tbody>
            <EmptyBedRow
              bed={{ id: 'R4', name: 'R4', type: BedType.MEDIA, isCuna: false }}
              columns={columns}
              visibleColumnCount={9}
              onActivate={onActivate}
            />
          </tbody>
        </table>
      );

      fireEvent.click(screen.getByText('R4'));
      expect(onActivate).not.toHaveBeenCalled();

      const addButton = screen.getByRole('button', { name: /agregar paciente/i });
      expect(addButton).toHaveClass('hhr-reveal');
      fireEvent.click(addButton);
      expect(onActivate).toHaveBeenCalledTimes(1);
      expect(onActivate).toHaveBeenCalledWith('R4');
    });

    it('shows the bed as visually empty while a clear awaits remote confirmation', () => {
      const onActivate = vi.fn();

      render(
        <table>
          <tbody>
            <EmptyBedRow
              bed={{ id: 'R4', name: 'R4', type: BedType.MEDIA, isCuna: false }}
              columns={columns}
              visibleColumnCount={9}
              onActivate={onActivate}
              isPendingClear
            />
          </tbody>
        </table>
      );

      expect(screen.getByRole('status', { name: 'Guardando limpieza de la cama' })).toBeVisible();
      expect(screen.queryByText(/Confirmando limpieza/i)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /agregar paciente/i })).not.toBeInTheDocument();
      expect(screen.getByRole('row')).toHaveAttribute('aria-busy', 'true');
      expect(onActivate).not.toHaveBeenCalled();
    });
  });
});

describe('FluidBalanceDetail', () => {
  const balance = {
    censusDate: '2026-11-04',
    day: { intakeMl: 500, urineOutputMl: 200, records: 2 },
    night: { intakeMl: 100, urineOutputMl: 300, records: 2 },
  };

  describe('minimal balance in clinical detail', () => {
    it('switches between 24 hours, day and night without a new read', () => {
      render(<FluidBalanceDetail balance={balance} censusDate={balance.censusDate} />);
      expect(screen.getByText('600 ml')).toBeInTheDocument();
      expect(screen.getByText('500 ml')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Día' }));
      expect(screen.getByText('200 ml')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Noche' }));
      expect(screen.getByText('100 ml')).toBeInTheDocument();
      expect(screen.getByText('300 ml')).toBeInTheDocument();
    });
    it('does not present yesterday’s carried balance as today’s totals', () => {
      render(<FluidBalanceDetail balance={balance} censusDate="2026-11-05" />);
      expect(screen.queryByRole('region', { name: 'Ingresos y diuresis' })).not.toBeInTheDocument();
      expect(screen.queryByText(/sin datos sincronizados/)).not.toBeInTheDocument();
      expect(screen.queryByText('600 ml')).not.toBeInTheDocument();
    });
    it('stays absent without a balance or when the day has no records', () => {
      const view = render(<FluidBalanceDetail censusDate={balance.censusDate} />);
      expect(view.container).toBeEmptyDOMElement();
      view.rerender(
        <FluidBalanceDetail
          censusDate={balance.censusDate}
          balance={{
            ...balance,
            day: { intakeMl: 0, urineOutputMl: 0, records: 0 },
            night: { intakeMl: 0, urineOutputMl: 0, records: 0 },
          }}
        />
      );
      expect(view.container).toBeEmptyDOMElement();
    });
    it('retains a recorded zero rather than treating it as missing data', () => {
      render(
        <FluidBalanceDetail
          censusDate={balance.censusDate}
          balance={{
            ...balance,
            day: { intakeMl: 0, urineOutputMl: 0, records: 1 },
            night: { intakeMl: 0, urineOutputMl: 0, records: 0 },
          }}
        />
      );
      expect(screen.getAllByText('0 ml')).toHaveLength(2);
      fireEvent.click(screen.getByRole('button', { name: 'Noche' }));
      expect(
        screen.getByText('Sin registros de ingresos o diuresis en este período.')
      ).toBeVisible();
    });
    it('shows diuresis alone when the day has no intakes', () => {
      render(
        <FluidBalanceDetail
          censusDate={balance.censusDate}
          balance={{
            ...balance,
            day: { intakeMl: 0, urineOutputMl: 700, records: 1 },
            night: { intakeMl: 0, urineOutputMl: 0, records: 0 },
          }}
        />
      );
      expect(screen.getByRole('region', { name: 'Diuresis' })).toHaveTextContent('700 ml');
      expect(screen.queryByText(/ngresos/)).toBeNull();
    });
    it('allows opening detail when only balance is available, without adding volumes to census', async () => {
      render(
        <table>
          <tbody>
            <tr>
              <VitalsCell
                date={balance.censusDate}
                data={DataFactory.createMockPatient('R1', {
                  fluidBalance: balance,
                  vitalSigns: undefined,
                })}
              />
            </tr>
          </tbody>
        </table>
      );
      expect(screen.queryByText('600 ml')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /^Signos vitales:/ }));
      expect(await screen.findByText('600 ml')).toBeInTheDocument();
    });
  });
});

describe('IsolationBadge', () => {
  describe('IsolationBadge', () => {
    it('exposes the synchronized isolation type accessibly and on hover', () => {
      render(<IsolationBadge isolationType="Gotas" microorganism="Virus Influenza B" />);

      const badge = screen.getByRole('img', {
        name: 'Aislamiento: Gotas · Virus Influenza B',
      });
      expect(badge).toHaveAttribute('title', 'Aislamiento: Gotas · Virus Influenza B');
      expect(badge).toHaveTextContent('Aisl.');
    });

    it('uses an honest fallback when Eloísa only reports the isolation flag', () => {
      expect(resolveIsolationDescription()).toBe(
        'Aislamiento activo · tipo no informado por Eloísa'
      );
    });

    it('keeps the microorganism visible when the isolation type is absent', () => {
      expect(resolveIsolationDescription(undefined, 'Virus Influenza B')).toBe(
        'Aislamiento activo · Virus Influenza B'
      );
    });
  });
});
